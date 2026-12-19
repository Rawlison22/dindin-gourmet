import {
  checkRateLimit,
  clientIp,
  getDb,
  makeDeps,
  readBody,
  clean,
  isOrderId,
  verifyAdmin,
} from './_lib.js';
import { processOrder } from './_notify.js';
import { getVerifiedGuestId } from './_session.js';

// Chamado pelo site logo após criar um pedido em dinheiro e quando o cliente
// volta do pagamento online. Exige posse (cookie assinado do dono), admin ou
// os identificadores da transação InfinitePay (que são conferidos no
// payment_check). Rate limit antes de qualquer consulta de pagamento, cota de
// alerta só consumida ao enviar (em _notify) e resposta sempre genérica (A19).
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  const genericDenied = () =>
    res.status(403).json({ ok: false, error: 'Não foi possível processar o aviso.' });

  try {
    const body = readBody(req);
    const orderId = clean(body?.orderId, 40);
    if (!isOrderId(orderId)) {
      return res.status(400).json({ error: 'Pedido inválido.' });
    }
    const transactionNsu = clean(body?.transaction_nsu, 80);
    const slug = clean(body?.slug, 80);
    const hasPaymentToken = Boolean(transactionNsu) && Boolean(slug);

    const db = getDb();
    for (const [key, limit] of [
      [`notify-order:ip:${clientIp(req)}`, 30],
      [`notify-order:order:${orderId}`, 10],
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
    const isAdmin = isOwner || hasPaymentToken ? false : await verifyAdmin(req.headers.authorization);
    if (!isOwner && !isAdmin && !hasPaymentToken) return genericDenied();

    // Pedido encerrado só é processado com token de pagamento (pagamento
    // tardio gera alerta de atenção); sem token, nada de avisar cancelado.
    if (['Cancelado', 'Expirado'].includes(order.status) && !hasPaymentToken && !order.needsAdminAttention) {
      return genericDenied();
    }

    const result = await processOrder(makeDeps(), orderId, { transactionNsu, slug });
    if (result.transient) {
      return res.status(503).json({ ok: false, error: 'Não foi possível conferir agora. Tente novamente.' });
    }
    if (!result.ok) return genericDenied();
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('notify-order', err);
    return res.status(500).json({ ok: false, error: 'Erro ao enviar o aviso.' });
  }
}
