import { FieldValue } from 'firebase-admin/firestore';
import { clean, getDb, isOrderId, readBody } from './_lib.js';
import { sendFeedbackEmail } from './_messages.js';
import { sendAdminFeedbackPush, sendAdminReviewPush } from './_push.js';

const VOTE_PUSH_COOLDOWN_MS = 60 * 1000; // no máximo 1 notificação por minuto por feedback
const MAX_ATTACHMENT_BYTES = 3.5 * 1024 * 1024; // ~3.5MB para caber no payload serverless

function parseDataUrl(dataUrl, fileName = 'anexo') {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const match = dataUrl.match(/^data:([a-zA-Z0-9/+.-]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1];
  if (!mime.startsWith('image/') && !mime.startsWith('video/')) return null;
  const base64 = match[2];
  const approxBytes = Math.floor((base64.length * 3) / 4);
  if (approxBytes > MAX_ATTACHMENT_BYTES) return { tooLarge: true };
  const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
  const safeName = clean(fileName, 80) || `anexo.${ext}`;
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

  if (req.method === 'GET' && kind === 'reviews') {
    try {
      const snap = await db.collection('reviews').orderBy('createdAtTimestamp', 'desc').limit(100).get();
      const latestTs = Number(snap.docs[0]?.data()?.createdAtTimestamp || 0);
      const afterParam = Number(req.query?.after);
      const countParam = Number(req.query?.count);
      if (
        Number.isFinite(afterParam) &&
        Number.isFinite(countParam) &&
        afterParam === latestTs &&
        countParam === snap.size
      ) {
        return res.status(200).json({ unchanged: true, totalReviews: snap.size });
      }

      const reviews = snap.docs.map((doc) => {
        const d = doc.data() || {};
        return {
          id: doc.id,
          orderId: d.orderId || doc.id,
          name: d.name || 'Cliente',
          rating: typeof d.rating === 'number' ? d.rating : 5,
          comment: d.comment || '',
          items: Array.isArray(d.items) ? d.items : [],
          createdAt: d.createdAt || '',
          createdAtTimestamp: Number(d.createdAtTimestamp || 0),
        };
      });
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

  if (req.method === 'GET') {
    try {
      const snap = await col.orderBy('createdAtTimestamp', 'desc').limit(50).get();
      const items = snap.docs.map((doc) => {
        const d = doc.data() || {};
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
          emailSentOnConfirm: Boolean(d.emailSentOnConfirm),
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

  if (action === 'create-review') {
    const orderId = clean(body.orderId, 40);
    const guestId = clean(body.guestId, 40);
    const name = clean(body.name, 80);
    const comment = clean(body.comment, 1500);
    const rawRating = Number(body.rating);
    const rating = Number.isFinite(rawRating) ? Math.min(5, Math.max(1, Math.round(rawRating))) : 0;

    if (!isOrderId(orderId) || !guestId) {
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

    try {
      const orderRef = db.collection('orders').doc(orderId);
      const reviewRef = db.collection('reviews').doc(orderId);

      // Pré-carrega nomes dos produtos caso haja combos no pedido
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

        // Vincula exclusivamente os sabores/combos presentes no pedido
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
          subject: `[Nova Avaliação ${rating}/5] ${name} - Pedido ${orderId}`,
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
        review: {
          id: txRes.review.id,
          orderId: txRes.review.orderId,
          name: txRes.review.name,
          rating: txRes.review.rating,
          comment: txRes.review.comment,
          items: txRes.review.items,
          createdAt: txRes.review.createdAt,
          createdAtTimestamp: txRes.review.createdAtTimestamp,
        },
      });
    } catch (err) {
      console.error('POST /api/feedback create-review', err);
      return res.status(500).json({ error: 'Erro ao salvar sua avaliação.' });
    }
  }

  if (action === 'create') {
    const name = clean(body.name, 80);
    const description = clean(body.description, 2000);
    const issues = Array.isArray(body.issues)
      ? body.issues.map((item) => clean(item, 80)).filter(Boolean).slice(0, 15)
      : [];
    const rawRating = Number(body.rating);
    const rating = Number.isFinite(rawRating) ? Math.min(10, Math.max(0, Math.round(rawRating))) : 10;

    if (!name) {
      return res.status(400).json({ error: 'Por favor, informe seu nome.' });
    }
    if (!description && issues.length === 0) {
      return res.status(400).json({ error: 'Marque um problema ou descreva o erro encontrado.' });
    }

    const parsedAttachment = body.attachmentDataUrl
      ? parseDataUrl(body.attachmentDataUrl, body.attachmentName)
      : null;

    if (parsedAttachment?.tooLarge) {
      return res.status(400).json({ error: 'O anexo deve ter no máximo 3,5 MB.' });
    }

    const now = Date.now();
    const createdAt = new Date(now).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

    // Guarda preview no Firestore apenas se for imagem pequena (< 650 KB) para não estourar limite do documento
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
          subject: `[Feedback Site] ${name} - Nota ${rating}/10`,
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

      if (!mailRes?.ok) {
        console.error('POST /api/feedback email falhou:', mailRes);
      }

      return res.status(200).json({
        ok: true,
        emailSent: Boolean(mailRes?.ok),
        ...(mailRes?.ok ? {} : { emailError: mailRes?.error || 'falha_envio_email' }),
        feedback: {
          id: ref.id,
          name: docData.name,
          issues: docData.issues,
          description: docData.description,
          rating: docData.rating,
          attachmentPreview: docData.attachmentPreview,
          attachmentName: docData.attachmentName,
          attachmentType: docData.attachmentType,
          stillHappeningCount: 0,
          resolvedCount: 0,
          emailSentOnConfirm: false,
          createdAt: docData.createdAt,
        },
      });
    } catch (err) {
      console.error('POST /api/feedback create', err);
      return res.status(500).json({ error: 'Erro ao salvar feedback.' });
    }
  }

  if (action === 'vote') {
    const feedbackId = clean(body.feedbackId, 80);
    const vote = clean(body.vote, 10); // 'yes' | 'no'
    if (!feedbackId || !['yes', 'no'].includes(vote)) {
      return res.status(400).json({ error: 'Voto inválido.' });
    }

    const ref = col.doc(feedbackId);
    try {
      const txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { notFound: true };
        const data = snap.data() || {};
        const now = Date.now();
        const shouldSendPush = now - Number(data.lastVotePushAt || 0) >= VOTE_PUSH_COOLDOWN_MS;
        const pushPatch = shouldSendPush ? { lastVotePushAt: now } : {};

        if (vote === 'yes') {
          const alreadySent = Boolean(data.emailSentOnConfirm);
          const patch = {
            stillHappeningCount: FieldValue.increment(1),
            ...pushPatch,
          };
          if (!alreadySent) {
            patch.emailSentOnConfirm = true;
          }
          tx.update(ref, patch);
          return {
            shouldSendEmail: !alreadySent,
            shouldSendPush,
            feedback: data,
          };
        } else {
          tx.update(ref, {
            resolvedCount: FieldValue.increment(1),
            ...pushPatch,
          });
          return {
            shouldSendEmail: false,
            shouldSendPush,
            feedback: data,
          };
        }
      });

      if (txResult.notFound) {
        return res.status(404).json({ error: 'Feedback não encontrado.' });
      }

      // Notificação ao administrador a cada clique em "Sim" ou "Não", respeitando o intervalo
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
