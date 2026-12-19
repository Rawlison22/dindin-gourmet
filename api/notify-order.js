import {
  checkRateLimit,
  clientIp,
  getDb,
  makeDeps,
  notifyAdminAttention,
  readBody,
  clean,
  isOrderId,
  verifyAdmin,
} from './_lib.js';
import { processOrder } from './_notify.js';
import { consumeAlertQuota, sendAdminPush } from './_push.js';

const attentionPush = (opts) => sendAdminPush({ ...opts, quotaChannel: 'payment' });
import { getVerifiedGuestId } from './_session.js';

// Chamado pelo site logo após criar um pedido em dinheiro e quando o cliente
// volta do pagamento online. Autorização (A19/S3):
// - dono (cookie assinado) ou admin; ou
// - identificadores InfinitePay SOMENTE depois de o payment_check confirmar
//   pago — duas strings quaisquer não autorizam nada, e pedido em dinheiro
//   nunca é autorizado por "token" de pagamento.
// Rate limit por IP e por IP+pedido (N2): flood de terceiros não bloqueia o
// aviso legítimo. Cota de alerta só consumida ao enviar (em _notify).
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  const genericDenied = () =>
    res.status(403).json({ ok: false, error: 'Não foi possível processar o aviso.' });

  try {
    const body = readBody(req);
    const orderId = clean(body?.orderId, 64);
    if (!isOrderId(orderId)) {
      return res.status(400).json({ error: 'Pedido inválido.' });
    }
    const transactionNsu = clean(body?.transaction_nsu, 80);
    const slug = clean(body?.slug, 80);
    const hasPaymentToken = Boolean(transactionNsu) && Boolean(slug);

    const db = getDb();
    const ip = clientIp(req);
    for (const [key, limit] of [
      [`notify-order:ip:${ip}`, 30],
      [`notify-order:ip-order:${ip}:${orderId}`, 10],
    ]) {
      const rl = await checkRateLimit(db, key, { limit, windowMs: 60 * 60 * 1000 });
      if (!rl.ok) {
        return res.status(429).json({ ok: false, error: 'Muitas tentativas. Aguarde alguns minutos.' });
      }
    }

    const snap = await db.collection('orders').doc(orderId).get();
    if (!snap.exists) return genericDenied();
    const order = snap.data() || {};

    const verifiedGuestId = getVerifiedGuestId(req);
    const isOwner = Boolean(verifiedGuestId) && order.customer?.guestId === verifiedGuestId;
    const isAdmin = isOwner ? false : await verifyAdmin(req.headers.authorization);

    const deps = makeDeps();
    deps.consumeAlertQuotaChannel = consumeAlertQuota;
    if (!isOwner && !isAdmin) {
      // Sem posse: só com pagamento conferido na InfinitePay (S3).
      if (!hasPaymentToken || order.paymentMethod === 'cash') return genericDenied();
      const check = await deps.paymentCheck({ orderId, transactionNsu, slug });
      if (check.status === 'error') {
        return res
          .status(503)
          .json({ ok: false, error: 'Não foi possível conferir agora. Tente novamente.' });
      }
      if (check.status !== 'paid') return genericDenied();
    }

    // Pedido encerrado só é processado com token de pagamento (pagamento
    // tardio gera alerta de atenção); sem token, nada de avisar cancelado.
    if (
      ['Cancelado', 'Expirado'].includes(order.status) &&
      !hasPaymentToken &&
      !order.needsAdminAttention
    ) {
      return genericDenied();
    }

    const result = await processOrder(deps, orderId, { transactionNsu, slug });
    if (result.transient) {
      return res.status(503).json({ ok: false, error: 'Não foi possível conferir agora. Tente novamente.' });
    }
    if (!result.ok) return genericDenied();
    if (['amount_mismatch', 'needs_attention'].includes(result.outcome)) {
      const updated = await deps.getOrder(orderId).catch(() => null);
      if (updated) {
        await notifyAdminAttention(deps, updated, { sendAdminPush: attentionPush }).catch((err) =>
          console.error('notify-order alerta atenção', err?.message || err)
        );
      }
    }
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('notify-order', err);
    return res.status(500).json({ ok: false, error: 'Erro ao enviar o aviso.' });
  }
}
