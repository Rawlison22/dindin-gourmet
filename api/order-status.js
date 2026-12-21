import { checkRateLimit, clientIp, getDb, isOrderId, readBody, verifyAdmin } from './_lib.js';
import { OrderError, updateOrderStatusAdmin } from './_stock.js';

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
  try {
    if (!(await verifyAdmin(req.headers.authorization))) {
      return res.status(403).json({ error: 'Acesso restrito ao administrador.' });
    }
    const body = readBody(req);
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
