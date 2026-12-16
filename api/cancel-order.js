import { getDb, readBody, isOrderId, verifyAdmin } from './_lib.js';
import { releaseOrder } from './_stock.js';

const MESSAGES = {
  not_found: 'Pedido não encontrado.',
  not_cancellable: 'Este pedido não pode mais ser cancelado.',
  not_expired: 'O prazo deste pedido ainda não acabou.',
  delivered: 'Pedido já entregue não pode ser cancelado.',
};

// Cancela/expira o pedido e devolve os itens ao estoque.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const body = readBody(req);
    if (!isOrderId(body.orderId)) return res.status(400).json({ error: 'Pedido inválido.' });
    const isAdmin = await verifyAdmin(req.headers.authorization);
    const mode = isAdmin ? 'admin' : body.mode === 'expire' ? 'expire' : 'cancel';
    const result = await releaseOrder(getDb(), body.orderId, mode);
    if (!result.ok) return res.status(409).json({ error: MESSAGES[result.reason] || 'Não foi possível concluir.' });
    return res.status(200).json({ ok: true, status: result.status });
  } catch (err) {
    console.error('cancel-order', err);
    return res.status(500).json({ error: 'Erro ao cancelar o pedido.' });
  }
}
