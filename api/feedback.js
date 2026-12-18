import { FieldValue } from 'firebase-admin/firestore';
import { clean, getDb, readBody } from './_lib.js';
import { sendFeedbackEmail } from './_messages.js';
import { sendAdminFeedbackPush } from './_push.js';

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
