import { checkRateLimit, clientIp, getDb, isOrderId, readBody, verifyAdmin } from './_lib.js';
import { getVerifiedGuestId } from './_session.js';
import { adminOrderPushUrl, sendAdminPush, sendOrderStatusPush } from './_push.js';
import { confirmManualPayment, confirmOrderReceivedByCustomer, OrderError, updateOrderStatusAdmin } from './_stock.js';

const STATUSES = [
  'Pedido Recebido',
  'Separado para Entrega',
  'Saiu para Entrega',
  'Pronto para Retirada',
  'Entregue',
];

// Mudança de status pelo painel (só admin autenticado). Passa pelo servidor
// para a regra "flash só sai pra entrega com link de acompanhamento" valer
// de verdade, e não só no pop-up do painel. Cancelamento continua no
// /api/cancel-order (devolve estoque/cupom).
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  const body = readBody(req);
  // Cliente confirma o recebimento ("Recebi meu pedido"): posse pelo cookie
  // assinado, servidor confere dono + estado. Dobrado neste endpoint por
  // causa do limite de funções da Vercel. Não cancela nem muda outro status.
  if (body.action === 'customer-received') {
    try {
      if (!isOrderId(body.orderId)) {
        return res.status(400).json({ error: 'Pedido inválido.' });
      }
      const db = getDb();
      const rl = await checkRateLimit(db, `customer-received:ip:${clientIp(req)}`, {
        limit: 30,
        windowMs: 60 * 60 * 1000,
      });
      if (!rl.ok) {
        return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
      }
      const guestId = getVerifiedGuestId(req);
      if (!guestId) {
        return res.status(403).json({ error: 'Não foi possível confirmar este pedido.' });
      }
      const result = await confirmOrderReceivedByCustomer(db, body.orderId, guestId);
      if (!result.alreadyConfirmed) {
        // Avisa o Luan; clique cai direto naquele pedido na aba Pedidos.
        await sendAdminPush({
          title: `Cliente confirmou a entrega ${body.orderId}`,
          body: `${result.order?.customer?.name || 'Cliente'} tocou em "Recebi meu pedido" — pedido marcado como entregue.`,
          url: adminOrderPushUrl(body.orderId),
          tag: `admin-order-${body.orderId}-customer-received`,
          quotaChannel: 'order',
        }).catch((err) => console.error('customer-received push admin', err?.message || err));
      }
      return res.status(200).json({ ok: true, status: result.status, alreadyConfirmed: result.alreadyConfirmed });
    } catch (err) {
      if (err instanceof OrderError) {
        const status = err.code === 'not_owner' || err.code === 'not_found' ? 403 : 409;
        const error = status === 403 ? 'Não foi possível confirmar este pedido.' : err.message;
        return res.status(status).json({ error, code: err.code });
      }
      console.error('customer-received', err);
      return res.status(500).json({ error: 'Erro ao confirmar o recebimento. Tente novamente.' });
    }
  }
  try {
    if (!(await verifyAdmin(req.headers.authorization))) {
      return res.status(403).json({ error: 'Acesso restrito ao administrador.' });
    }
    // Confirmar recebimento manual (Pix direto na chave da loja): dobrado
    // neste endpoint pelo limite de funções. Vale igual ao webhook do
    // InfinitePay, sem duplicar — quem confirmar primeiro vence.
    if (body.action === 'confirm-manual-payment') {
      if (!isOrderId(body.orderId)) {
        return res.status(400).json({ error: 'Pedido inválido.' });
      }
      const db = getDb();
      const rl = await checkRateLimit(db, `manual-payment:ip:${clientIp(req)}`, {
        limit: 60,
        windowMs: 60 * 60 * 1000,
      });
      if (!rl.ok) return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
      const result = await confirmManualPayment(db, body.orderId, { by: 'admin' });
      if (result.outcome === 'confirmed') {
        // Mesmo aviso ao cliente do caminho do webhook (push de pedido recebido).
        await sendOrderStatusPush(body.orderId, 'Pedido Recebido').catch((err) =>
          console.error('manual-payment push cliente', err?.message || err)
        );
      }
      return res.status(200).json({
        ok: true,
        outcome: result.outcome,
        status: result.order?.status,
        expectedCents: result.expectedCents ?? null,
      });
    }
    if (!isOrderId(body.orderId) || !STATUSES.includes(body.status)) {
      return res.status(400).json({ error: 'Pedido ou status inválido.' });
    }
    const db = getDb();
    const rl = await checkRateLimit(db, `order-status:ip:${clientIp(req)}`, {
      limit: 120,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
    }
    const result = await updateOrderStatusAdmin(db, body.orderId, body.status, {
      trackingUrl: body.trackingUrl,
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof OrderError) {
      return res.status(409).json({ error: err.message, code: err.code });
    }
    console.error('order-status', err);
    return res.status(500).json({ error: 'Erro ao atualizar o pedido.' });
  }
}
