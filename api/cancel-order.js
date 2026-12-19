import { checkRateLimit, clientIp, getDb, readBody, isOrderId, verifyAdmin } from './_lib.js';
import { getVerifiedGuestId } from './_session.js';
import { releaseOrder } from './_stock.js';

const MESSAGES = {
  not_found: 'Pedido não encontrado.',
  not_cancellable: 'Este pedido não pode mais ser cancelado.',
  not_expired: 'O prazo deste pedido ainda não acabou.',
  delivered: 'Pedido já entregue não pode ser cancelado.',
};

// Cancela/expira o pedido e devolve os itens ao estoque.
// Cancelar exige posse (cookie assinado do dono) ou admin (A3). Expirar só
// funciona se o prazo realmente venceu (releaseOrder confere), então pode
// ser chamado sem posse — é o mesmo efeito do sweep.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const body = readBody(req);
    if (!isOrderId(body.orderId)) return res.status(400).json({ error: 'Pedido inválido.' });
    const db = getDb();
    const rl = await checkRateLimit(db, `cancel-order:ip:${clientIp(req)}`, {
      limit: 30,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
    }

    const isAdmin = await verifyAdmin(req.headers.authorization);
    let mode;
    if (isAdmin) {
      mode = 'admin';
    } else if (body.mode === 'expire') {
      mode = 'expire';
    } else {
      mode = 'cancel';
      const verifiedGuestId = getVerifiedGuestId(req);
      const snap = verifiedGuestId
        ? await db.collection('orders').doc(body.orderId).get()
        : null;
      const ownerGuestId = snap?.exists ? snap.data()?.customer?.guestId : '';
      if (!verifiedGuestId || !ownerGuestId || ownerGuestId !== verifiedGuestId) {
        // Genérico de propósito: não confirma existência nem dono do pedido.
        return res.status(403).json({ error: 'Não foi possível cancelar este pedido.' });
      }
    }

    const result = await releaseOrder(db, body.orderId, mode);
    if (!result.ok) return res.status(409).json({ error: MESSAGES[result.reason] || 'Não foi possível concluir.' });
    return res.status(200).json({ ok: true, status: result.status });
  } catch (err) {
    console.error('cancel-order', err);
    return res.status(500).json({ error: 'Erro ao cancelar o pedido.' });
  }
}
