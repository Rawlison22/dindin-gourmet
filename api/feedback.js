// Feedbacks e avaliações (correções A8/A10 da auditoria).
//
// - GET público: só itens aprovados (legado sem campo `status` conta como
//   aprovado, para não esvaziar a Central de Avaliações), nome abreviado,
//   sem orderId, sem preview/base64 de anexo, sem campos internos.
// - POST create/create-review: rate limit por IP, validação de tamanho e
//   bloqueio de links/dados pessoais no texto; o item nasce `pending` e só
//   aparece publicamente depois da aprovação do admin (moderação abaixo).
//   Avaliação exige o cookie de sessão verificado dono do pedido entregue
//   (guestId do corpo é ignorado).
// - Moderação (admin, token Firebase): action 'admin-list' lista itens com
//   status (inclui pendentes/ocultos e anexo) e action 'moderate' aprova ou
//   oculta. Usado pela aba "Moderação" do AdminPanel.
// - Voto: um voto por sessão verificada (ou por IP, sem sessão), trocável.

import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { clean, getDb, isOrderId, readBody, verifyAdmin } from './_lib.js';
import { getVerifiedGuestId } from './_session.js';
import { sendFeedbackEmail } from './_messages.js';
import { sendAdminFeedbackPush, sendAdminReviewPush } from './_push.js';

const VOTE_PUSH_COOLDOWN_MS = 60 * 1000; // no máximo 1 notificação por minuto por feedback
const MAX_ATTACHMENT_BYTES = 3.5 * 1024 * 1024; // ~3.5MB para caber no payload serverless

// ---------- utilidades ----------

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  const raw =
    (Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : '') ||
    (typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '') ||
    req.socket?.remoteAddress ||
    '';
  return raw.trim().replace(/^::ffff:/, '');
}

// Rate limit básico por IP (janela fixa de 1h). Falha aberta em erro interno.
async function checkRateLimit(db, req, bucket, limitPerHour) {
  const ip = getClientIp(req) || 'sem-ip';
  const windowStart = Math.floor(Date.now() / 3600000) * 3600000;
  const docId = crypto
    .createHash('sha256')
    .update(`${bucket}:${ip}:${windowStart}`)
    .digest('hex');
  const ref = db.collection('rate_limits').doc(docId);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const count = Number(snap.data()?.count || 0);
      if (count >= limitPerHour) return false;
      tx.set(
        ref,
        { bucket, count: count + 1, windowStart, expireAt: new Date(windowStart + 2 * 3600000) },
        { merge: true }
      );
      return true;
    });
  } catch (err) {
    console.error('rate limit feedback', err);
    return true;
  }
}

// "Maria Clara Silva" -> "Maria S." (não expõe nome completo publicamente)
function abbreviateName(raw) {
  const parts = clean(raw, 80).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Cliente';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

// Links, e-mail, telefone/WhatsApp e CPF não podem ir para texto público.
const BLOCKED_PATTERNS = [
  /https?:\/\//i,
  /\bwww\./i,
  /\b[a-z0-9-]+\.(com|com\.br|net|org|io|me|link|site|online|xyz|top|click)\b/i,
  /[^\s@]+@[^\s@]+\.[^\s@]+/,
  /\d{3}[.\s]?\d{3}[.\s]?\d{3}-?\d{2}/, // CPF
  /(\+?55[\s-]?)?\(?\d{2}\)?[\s-]?9?\d{4}[\s-]?\d{4}/, // telefone/WhatsApp
];

function containsBlockedContent(text) {
  const value = String(text || '');
  return BLOCKED_PATTERNS.some((re) => re.test(value));
}

// Para itens legados já publicados: mascara links/dados pessoais na saída.
function redactBlockedContent(text) {
  let value = String(text || '');
  for (const re of BLOCKED_PATTERNS) {
    value = value.replace(new RegExp(re.source, 'gi'), '[removido]');
  }
  return value;
}

function isPubliclyVisible(data) {
  // Legado sem status = aprovado (não quebra avaliações/feedbacks existentes)
  return !data?.status || data.status === 'approved';
}

// ID público opaco da avaliação (o doc id é o orderId — nunca expor)
function publicReviewId(docId) {
  return crypto.createHash('sha256').update(`review:${docId}`).digest('hex').slice(0, 16);
}

function sanitizeReviewItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 20).map((it) => ({
    productId: clean(it?.productId, 100),
    productName: clean(it?.productName, 100),
    quantity: Math.max(1, Math.floor(Number(it?.quantity) || 1)),
    ...(it?.isCombo ? { isCombo: true } : {}),
    ...(clean(it?.componentsSummary, 300)
      ? { componentsSummary: clean(it.componentsSummary, 300) }
      : {}),
  }));
}

// Anexo: valida MIME declarado E magic bytes; SVG é recusado (conteúdo ativo).
const MAGIC_CHECKS = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/png',
    test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  { mime: 'image/gif', test: (b) => b.toString('ascii', 0, 4) === 'GIF8' },
  {
    mime: 'image/webp',
    test: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  },
  { mime: 'video/mp4', test: (b) => b.toString('ascii', 4, 8) === 'ftyp' },
  { mime: 'video/webm', test: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  {
    mime: 'video/quicktime',
    test: (b) => b.toString('ascii', 4, 8) === 'ftyp' && b.toString('ascii', 8, 12).startsWith('qt'),
  },
];

function parseDataUrl(dataUrl, fileName = 'anexo') {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const match = dataUrl.match(/^data:([a-zA-Z0-9/+.-]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const check = MAGIC_CHECKS.find((c) => c.mime === mime);
  if (!check) return { invalidType: true };
  const base64 = match[2];
  const approxBytes = Math.floor((base64.length * 3) / 4);
  if (approxBytes > MAX_ATTACHMENT_BYTES) return { tooLarge: true };
  const head = Buffer.from(base64.slice(0, 64), 'base64');
  if (head.length < 12 || !check.test(head)) return { invalidType: true };
  const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
  const safeName = (clean(fileName, 80) || `anexo.${ext}`).replace(/[^\w.\- ]+/g, '_');
  return {
    mime,
    base64,
    fileName: safeName,
    isImage: mime.startsWith('image/'),
    dataUrl,
  };
}

export default async function handler(req, res) {
  const db = getDb();
  const col = db.collection('feedbacks');
  const kind = clean(req.query?.kind, 20);

  // ---------- GET público: avaliações aprovadas ----------
  if (req.method === 'GET' && kind === 'reviews') {
    try {
      const snap = await db.collection('reviews').orderBy('createdAtTimestamp', 'desc').limit(100).get();
      const reviews = snap.docs
        .filter((doc) => isPubliclyVisible(doc.data()))
        .map((doc) => {
          const d = doc.data() || {};
          return {
            id: publicReviewId(doc.id),
            name: abbreviateName(d.name),
            rating: typeof d.rating === 'number' ? d.rating : 5,
            comment: redactBlockedContent(clean(d.comment, 1500)),
            items: sanitizeReviewItems(d.items),
            createdAt: d.createdAt || '',
            createdAtTimestamp: Number(d.createdAtTimestamp || 0),
          };
        });
      const latestTs = Number(reviews[0]?.createdAtTimestamp || 0);
      const afterParam = Number(req.query?.after);
      const countParam = Number(req.query?.count);
      if (
        Number.isFinite(afterParam) &&
        Number.isFinite(countParam) &&
        afterParam === latestTs &&
        countParam === reviews.length &&
        reviews.length > 0
      ) {
        return res.status(200).json({ unchanged: true, totalReviews: reviews.length });
      }
      const totalReviews = reviews.length;
      const averageRating =
        totalReviews > 0
          ? Number((reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / totalReviews).toFixed(1))
          : 0;
      return res.status(200).json({ reviews, totalReviews, averageRating });
    } catch (err) {
      console.error('GET /api/feedback?kind=reviews', err);
      return res.status(500).json({ error: 'Erro ao carregar avaliações.' });
    }
  }

  // ---------- GET público: feedbacks aprovados (sem anexo/preview) ----------
  if (req.method === 'GET') {
    try {
      const snap = await col.orderBy('createdAtTimestamp', 'desc').limit(50).get();
      const items = snap.docs
        .filter((doc) => isPubliclyVisible(doc.data()))
        .slice(0, 30)
        .map((doc) => {
          const d = doc.data() || {};
          return {
            id: doc.id,
            name: abbreviateName(d.name),
            issues: (Array.isArray(d.issues) ? d.issues : [])
              .map((i) => clean(i, 80))
              .filter(Boolean)
              .slice(0, 15),
            description: redactBlockedContent(clean(d.description, 2000)),
            rating: typeof d.rating === 'number' ? d.rating : 10,
            // Anexo nunca vai no GET público (antes: preview base64 de MBs)
            attachmentPreview: '',
            attachmentName: '',
            attachmentType: '',
            hasAttachment: Boolean(d.attachmentName || d.attachmentPreview),
            stillHappeningCount: Number(d.stillHappeningCount || 0),
            resolvedCount: Number(d.resolvedCount || 0),
            emailSentOnConfirm: false,
            createdAt: d.createdAt || '',
          };
        });
      return res.status(200).json({ feedbacks: items });
    } catch (err) {
      console.error('GET /api/feedback', err);
      return res.status(500).json({ error: 'Erro ao carregar feedbacks.' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  const body = readBody(req);
  const action = clean(body.action, 20) || 'create';

  // ---------- Moderação (admin) ----------
  if (action === 'admin-list' || action === 'moderate') {
    const isAdmin = await verifyAdmin(req.headers.authorization);
    if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

    const targetKind = clean(body.kind, 20) === 'reviews' ? 'reviews' : 'feedbacks';
    const targetCol = db.collection(targetKind);

    if (action === 'admin-list') {
      try {
        const snap = await targetCol.orderBy('createdAtTimestamp', 'desc').limit(50).get();
        const items = snap.docs.map((doc) => {
          const d = doc.data() || {};
          const status = d.status || 'approved'; // legado
          if (targetKind === 'reviews') {
            return {
              id: doc.id, // admin pode ver o orderId
              orderId: d.orderId || doc.id,
              name: d.name || 'Cliente',
              rating: typeof d.rating === 'number' ? d.rating : 5,
              comment: d.comment || '',
              items: sanitizeReviewItems(d.items),
              status,
              createdAt: d.createdAt || '',
              createdAtTimestamp: Number(d.createdAtTimestamp || 0),
            };
          }
          return {
            id: doc.id,
            name: d.name || 'Cliente',
            issues: Array.isArray(d.issues) ? d.issues : [],
            description: d.description || '',
            rating: typeof d.rating === 'number' ? d.rating : 10,
            attachmentPreview: d.attachmentPreview || '',
            attachmentName: d.attachmentName || '',
            attachmentType: d.attachmentType || '',
            stillHappeningCount: Number(d.stillHappeningCount || 0),
            resolvedCount: Number(d.resolvedCount || 0),
            status,
            createdAt: d.createdAt || '',
            createdAtTimestamp: Number(d.createdAtTimestamp || 0),
          };
        });
        return res.status(200).json({ items });
      } catch (err) {
        console.error('POST /api/feedback admin-list', err);
        return res.status(500).json({ error: 'Erro ao carregar itens para moderação.' });
      }
    }

    // moderate: aprovar (publicar) ou ocultar
    const id = clean(body.id, 80);
    const decision = clean(body.decision, 20);
    if (!id || !['approve', 'hide'].includes(decision)) {
      return res.status(400).json({ error: 'Item ou decisão inválidos.' });
    }
    try {
      const ref = targetCol.doc(id);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Item não encontrado.' });
      const status = decision === 'approve' ? 'approved' : 'hidden';
      await ref.set({ status, moderatedAt: Date.now() }, { merge: true });
      return res.status(200).json({ ok: true, id, status });
    } catch (err) {
      console.error('POST /api/feedback moderate', err);
      return res.status(500).json({ error: 'Erro ao moderar item.' });
    }
  }

  // ---------- Nova avaliação (pedido entregue do próprio cliente) ----------
  if (action === 'create-review') {
    const orderId = clean(body.orderId, 40);
    // Identidade só pelo cookie assinado; guestId do corpo é ignorado.
    const guestId = getVerifiedGuestId(req);
    const name = clean(body.name, 80);
    const comment = clean(body.comment, 1500);
    const rawRating = Number(body.rating);
    const rating = Number.isFinite(rawRating) ? Math.min(5, Math.max(1, Math.round(rawRating))) : 0;

    if (!guestId) {
      return res
        .status(401)
        .json({ error: 'Sessão não identificada. Recarregue a página e tente novamente.' });
    }
    if (!isOrderId(orderId)) {
      return res.status(400).json({ error: 'Pedido inválido para avaliação.' });
    }
    if (!name) {
      return res.status(400).json({ error: 'Informe seu nome para publicar a avaliação.' });
    }
    if (rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Escolha uma nota de 1 a 5 estrelas.' });
    }
    if (!comment) {
      return res.status(400).json({ error: 'Escreva um comentário sobre o seu pedido.' });
    }
    if (containsBlockedContent(name) || containsBlockedContent(comment)) {
      return res.status(400).json({
        error: 'Remova links, e-mail ou telefone do texto para publicar a avaliação.',
      });
    }
    if (!(await checkRateLimit(db, req, 'feedback-review', 20))) {
      return res.status(429).json({ error: 'Muitas tentativas. Tente novamente em instantes.' });
    }

    try {
      const orderRef = db.collection('orders').doc(orderId);
      const reviewRef = db.collection('reviews').doc(orderId);

      const orderPreSnap = await orderRef.get();
      if (!orderPreSnap.exists) {
        return res.status(404).json({ error: 'Pedido não encontrado.' });
      }
      const preOrder = orderPreSnap.data() || {};
      const componentIds = Array.from(
        new Set(
          (Array.isArray(preOrder.items) ? preOrder.items : [])
            .flatMap((it) => (Array.isArray(it?.product?.components) ? it.product.components : []))
            .map((c) => clean(c?.productId, 100))
            .filter(Boolean)
        )
      );
      const productNameMap = new Map();
      if (componentIds.length > 0) {
        const compRefs = componentIds.map((cid) => db.collection('products').doc(cid));
        const compDocs = await db.getAll(...compRefs);
        for (const docSnap of compDocs) {
          if (docSnap.exists) {
            productNameMap.set(docSnap.id, clean(docSnap.data()?.name, 80) || 'Sabor');
          }
        }
      }

      const now = Date.now();
      const createdAt = new Date(now).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

      const txRes = await db.runTransaction(async (tx) => {
        const [orderSnap, existingReviewSnap] = await Promise.all([
          tx.get(orderRef),
          tx.get(reviewRef),
        ]);

        if (!orderSnap.exists) return { status: 404, error: 'Pedido não encontrado.' };
        const orderData = orderSnap.data() || {};

        if (orderData.customer?.guestId !== guestId) {
          return { status: 403, error: 'Você só pode avaliar pedidos feitos neste dispositivo.' };
        }
        if (orderData.status !== 'Entregue') {
          return {
            status: 400,
            error: 'A avaliação só fica disponível após o pedido ser entregue e finalizado.',
          };
        }
        if (orderData.reviewed === true || existingReviewSnap.exists) {
          return { status: 409, error: 'Este pedido já foi avaliado.' };
        }

        const rawItems = Array.isArray(orderData.items) ? orderData.items : [];
        const items = rawItems
          .map((item) => {
            const p = item?.product || {};
            const qty = Math.max(1, Math.floor(Number(item?.quantity) || 1));
            const comps = Array.isArray(p.components) ? p.components : [];
            const isCombo = comps.length > 0;
            const componentsSummary = isCombo
              ? comps
                  .map((c) => {
                    const cQty = Math.max(1, Math.floor(Number(c?.quantity) || 1));
                    const cName = productNameMap.get(clean(c?.productId, 100)) || 'Sabor';
                    return `${cQty}x ${cName}`;
                  })
                  .join(', ')
              : '';
            return {
              productId: clean(p.id, 100) || 'item',
              productName: clean(p.name, 100) || 'Dindin Gourmet',
              quantity: qty,
              ...(isCombo ? { isCombo: true, componentsSummary } : {}),
            };
          })
          .filter((it) => it.productName);

        const reviewDoc = {
          orderId,
          guestId,
          name,
          rating,
          comment,
          items,
          // Nasce pendente: só aparece publicamente após aprovação do admin
          status: 'pending',
          createdAt,
          createdAtTimestamp: now,
        };

        tx.set(reviewRef, reviewDoc);
        tx.update(orderRef, {
          reviewed: true,
          reviewedAt: now,
          reviewReminderNextAt: FieldValue.delete(),
        });

        return { status: 200, review: { id: reviewRef.id, ...reviewDoc } };
      });

      if (txRes.status !== 200) {
        return res.status(txRes.status).json({ error: txRes.error });
      }

      const itemsSummary = txRes.review.items
        .map((it) =>
          it.componentsSummary
            ? `${it.quantity}x ${it.productName} (${it.componentsSummary})`
            : `${it.quantity}x ${it.productName}`
        )
        .join('\n- ');

      const starsText = `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)} (${rating}/5)`;
      await Promise.all([
        sendFeedbackEmail({
          subject: `[Nova Avaliação ${rating}/5 - aguardando moderação] ${name} - Pedido ${orderId}`,
          text: [
            `NOVA AVALIAÇÃO DE CLIENTE - SONHO REALIZADO`,
            ``,
            `Pedido: ${orderId}`,
            `Data: ${createdAt}`,
            `Cliente: ${name}`,
            `Nota: ${starsText}`,
            ``,
            `Itens avaliados:`,
            `- ${itemsSummary || 'Sem itens'}`,
            ``,
            `Comentário:`,
            comment,
            ``,
            `A avaliação está pendente de moderação no painel (aba Moderação).`,
          ].join('\n'),
        }).catch((err) => console.error('POST /api/feedback review email erro:', err)),
        sendAdminReviewPush({
          orderId,
          name,
          rating,
          comment,
          items: txRes.review.items,
        }).catch((err) => console.error('POST /api/feedback review push erro:', err)),
      ]);

      return res.status(200).json({
        ok: true,
        pending: true,
        review: {
          id: publicReviewId(txRes.review.id),
          name: abbreviateName(txRes.review.name),
          rating: txRes.review.rating,
          comment: txRes.review.comment,
          items: sanitizeReviewItems(txRes.review.items),
          createdAt: txRes.review.createdAt,
          createdAtTimestamp: txRes.review.createdAtTimestamp,
        },
      });
    } catch (err) {
      console.error('POST /api/feedback create-review', err);
      return res.status(500).json({ error: 'Erro ao salvar sua avaliação.' });
    }
  }

  // ---------- Novo feedback/relato ----------
  if (action === 'create') {
    const name = clean(body.name, 80);
    const description = clean(body.description, 2000);
    const issues = Array.isArray(body.issues)
      ? body.issues.map((item) => clean(item, 80)).filter(Boolean).slice(0, 6)
      : [];
    const rawRating = Number(body.rating);
    const rating = Number.isFinite(rawRating) ? Math.min(10, Math.max(0, Math.round(rawRating))) : 10;

    if (!name) {
      return res.status(400).json({ error: 'Por favor, informe seu nome.' });
    }
    if (!description && issues.length === 0) {
      return res.status(400).json({ error: 'Marque um problema ou descreva o erro encontrado.' });
    }
    if (
      containsBlockedContent(name) ||
      containsBlockedContent(description) ||
      issues.some((i) => containsBlockedContent(i))
    ) {
      return res.status(400).json({
        error: 'Remova links, e-mail ou telefone do texto para enviar o relatório.',
      });
    }
    if (!(await checkRateLimit(db, req, 'feedback-create', 10))) {
      return res.status(429).json({
        error: 'Você já enviou vários relatórios. Tente novamente mais tarde.',
      });
    }

    const parsedAttachment = body.attachmentDataUrl
      ? parseDataUrl(body.attachmentDataUrl, body.attachmentName)
      : null;

    if (parsedAttachment?.tooLarge) {
      return res.status(400).json({ error: 'O anexo deve ter no máximo 3,5 MB.' });
    }
    if (parsedAttachment?.invalidType) {
      return res.status(400).json({
        error: 'Anexo inválido. Envie uma imagem (JPG, PNG, GIF ou WebP) ou vídeo (MP4/WebM).',
      });
    }

    const now = Date.now();
    const createdAt = new Date(now).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

    // Preview fica no Firestore só para a moderação do admin (nunca no GET
    // público) e apenas se for imagem pequena (< 650 KB).
    const storePreview =
      parsedAttachment && parsedAttachment.isImage && parsedAttachment.dataUrl.length <= 650000
        ? parsedAttachment.dataUrl
        : '';

    const docData = {
      name,
      issues,
      description,
      rating,
      attachmentPreview: storePreview,
      attachmentName: parsedAttachment ? parsedAttachment.fileName : '',
      attachmentType: parsedAttachment ? parsedAttachment.mime : '',
      stillHappeningCount: 0,
      resolvedCount: 0,
      emailSentOnConfirm: false,
      // Nasce pendente: só aparece publicamente após aprovação do admin
      status: 'pending',
      createdAt,
      createdAtTimestamp: now,
    };

    try {
      const ref = await col.add(docData);

      const ratingLabel = rating >= 8 ? 'Está Ótimo' : rating >= 4 ? 'Pode Melhorar' : 'Está Péssimo';
      const emailText = [
        `NOVO RELATÓRIO DE ERRO / FEEDBACK - SONHO REALIZADO`,
        ``,
        `ID: ${ref.id}`,
        `Data: ${createdAt}`,
        `Cliente: ${name}`,
        `Nota do site: ${rating}/10 (${ratingLabel})`,
        ``,
        `Problemas selecionados:`,
        issues.length > 0 ? issues.map((i) => `- ${i}`).join('\n') : '- Nenhum item da lista marcado',
        ``,
        `Descrição detalhada:`,
        description || '(Sem descrição adicional)',
        ``,
        parsedAttachment ? `Anexo enviado: ${parsedAttachment.fileName} (${parsedAttachment.mime})` : 'Sem anexo.',
        ``,
        `O relatório está pendente de moderação no painel (aba Moderação).`,
      ].join('\n');

      const attachments = parsedAttachment
        ? [
            {
              filename: parsedAttachment.fileName,
              content: Buffer.from(parsedAttachment.base64, 'base64'),
              contentType: parsedAttachment.mime,
            },
          ]
        : [];

      const [mailRes] = await Promise.all([
        sendFeedbackEmail({
          subject: `[Feedback Site - aguardando moderação] ${name} - Nota ${rating}/10`,
          text: emailText,
          attachments,
        }).catch((err) => {
          console.error('POST /api/feedback email erro:', err);
          return { ok: false, error: err instanceof Error ? err.message : 'erro_email' };
        }),
        sendAdminFeedbackPush({
          id: ref.id,
          name,
          rating,
          issues,
        }).catch((err) => {
          console.error('POST /api/feedback admin push erro:', err);
          return { ok: false };
        }),
      ]);

      if (!mailRes?.ok) {
        console.error('POST /api/feedback email falhou:', mailRes);
      }

      return res.status(200).json({
        ok: true,
        pending: true,
        emailSent: Boolean(mailRes?.ok),
        // Não ecoa o item (nem preview) para a lista pública: está pendente.
        feedback: null,
      });
    } catch (err) {
      console.error('POST /api/feedback create', err);
      return res.status(500).json({ error: 'Erro ao salvar feedback.' });
    }
  }

  // ---------- Voto "ainda acontece?" (um por sessão/IP, trocável) ----------
  if (action === 'vote') {
    const feedbackId = clean(body.feedbackId, 80);
    const vote = clean(body.vote, 10); // 'yes' | 'no'
    if (!feedbackId || !['yes', 'no'].includes(vote)) {
      return res.status(400).json({ error: 'Voto inválido.' });
    }
    if (!(await checkRateLimit(db, req, 'feedback-vote', 60))) {
      return res.status(429).json({ error: 'Muitas requisições. Tente novamente em instantes.' });
    }

    const guestId = getVerifiedGuestId(req);
    const voterKey = crypto
      .createHash('sha256')
      .update(guestId ? `guest:${guestId}` : `ip:${getClientIp(req) || 'sem-ip'}`)
      .digest('hex')
      .slice(0, 32);
    const ref = col.doc(feedbackId);
    const voteRef = ref.collection('votes').doc(voterKey);
    try {
      const txResult = await db.runTransaction(async (tx) => {
        const [snap, voteSnap] = await Promise.all([tx.get(ref), tx.get(voteRef)]);
        if (!snap.exists) return { notFound: true };
        const data = snap.data() || {};
        if (!isPubliclyVisible(data)) return { notFound: true };
        const previousVote = voteSnap.exists ? clean(voteSnap.data()?.vote, 10) : '';
        if (previousVote === vote) return { alreadyVoted: true, feedback: data };

        const now = Date.now();
        const shouldSendPush = now - Number(data.lastVotePushAt || 0) >= VOTE_PUSH_COOLDOWN_MS;
        const patch = { ...(shouldSendPush ? { lastVotePushAt: now } : {}) };
        if (vote === 'yes') {
          patch.stillHappeningCount = FieldValue.increment(1);
          if (previousVote === 'no') patch.resolvedCount = FieldValue.increment(-1);
        } else {
          patch.resolvedCount = FieldValue.increment(1);
          if (previousVote === 'yes') patch.stillHappeningCount = FieldValue.increment(-1);
        }
        let shouldSendEmail = false;
        if (vote === 'yes' && !data.emailSentOnConfirm) {
          patch.emailSentOnConfirm = true;
          shouldSendEmail = true;
        }
        tx.update(ref, patch);
        tx.set(voteRef, { vote, updatedAt: now });
        return { shouldSendEmail, shouldSendPush, feedback: data };
      });

      if (txResult.notFound) {
        return res.status(404).json({ error: 'Feedback não encontrado.' });
      }
      if (txResult.alreadyVoted) {
        return res.status(200).json({ ok: true, alreadyVoted: true, emailDispatched: false });
      }

      if (txResult.shouldSendPush) {
        await sendAdminFeedbackPush({
          id: feedbackId,
          name: txResult.feedback.name || 'Cliente',
          vote,
        }).catch((err) => {
          console.error('POST /api/feedback vote admin push erro:', err);
        });
      }

      let emailDispatched = false;
      if (txResult.shouldSendEmail) {
        const fb = txResult.feedback;
        const emailText = [
          `ALERTA: UM CLIENTE CONFIRMOU QUE O PROBLEMA AINDA ESTÁ ACONTECENDO`,
          ``,
          `Feedback ID: ${feedbackId}`,
          `Relatado originalmente por: ${fb.name || 'Cliente'}`,
          `Problemas marcados: ${Array.isArray(fb.issues) && fb.issues.length ? fb.issues.join(', ') : 'Nenhum'}`,
          `Descrição original: ${fb.description || '(Sem descrição)'}`,
          ``,
          `Obs.: Este aviso é enviado apenas uma única vez por feedback para evitar mensagens repetidas.`,
        ].join('\n');

        const mailRes = await sendFeedbackEmail({
          subject: `[Problema Persistente] ${fb.name || 'Cliente'} - Confirmação no site`,
          text: emailText,
        }).catch((err) => {
          console.error('POST /api/feedback vote email erro:', err);
          return { ok: false, error: err instanceof Error ? err.message : 'erro_email' };
        });

        emailDispatched = Boolean(mailRes?.ok);
        if (!emailDispatched) {
          console.error('POST /api/feedback vote email falhou:', mailRes);
          await ref.update({ emailSentOnConfirm: false }).catch(() => {});
        }
      }

      return res.status(200).json({
        ok: true,
        emailDispatched,
      });
    } catch (err) {
      console.error('POST /api/feedback vote', err);
      return res.status(500).json({ error: 'Erro ao registrar resposta.' });
    }
  }

  return res.status(400).json({ error: 'Ação inválida.' });
}
