import {
  checkRateLimit,
  clientIp,
  getDb,
  makeDeps,
  notifyAdminAttention,
  readBody,
  isOrderId,
  verifyAdmin,
} from './_lib.js';
import { getVerifiedGuestId } from './_session.js';
import { consumeAlertQuota, sendAdminPush } from './_push.js';

const attentionPush = (opts) => sendAdminPush({ ...opts, quotaChannel: 'payment' });
import { releaseOrder } from './_stock.js';

const MESSAGES = {
  not_found: 'Pedido não encontrado.',
  not_cancellable: 'Este pedido não pode mais ser cancelado.',
  delivered: 'Pedido já entregue não pode ser cancelado.',
  paid_refund_pending:
    'Este pedido já foi pago. Avisamos a loja para tratar o cancelamento e o reembolso.',
};

// Cancela/expira o pedido e devolve os itens ao estoque.
// Cancelar exige posse (cookie assinado do dono) ou admin (A3). Expirar só
// funciona se o prazo realmente venceu (releaseOrder confere) e responde
// SEMPRE a mesma coisa (S4): nada de oráculo de existência/status.
// Cancelar pedido pago gera atenção refund_pending + alerta ao admin (D4/D5).
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  const body = readBody(req);
  const isExpire = body.mode === 'expire';
  // Resposta única do modo expire, inclusive para ID inválido/rate limit.
  const expireGeneric = () => res.status(200).json({ ok: true });
  try {
    if (!isOrderId(body.orderId)) {
      return isExpire ? expireGeneric() : res.status(400).json({ error: 'Pedido inválido.' });
    }
    const db = getDb();
    const rl = await checkRateLimit(db, `cancel-order:ip:${clientIp(req)}`, {
      limit: 30,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      return isExpire
        ? expireGeneric()
        : res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
    }

    let mode;
    if (isExpire) {
      mode = 'expire';
    } else if (await verifyAdmin(req.headers.authorization)) {
      mode = 'admin';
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
    if (mode === 'expire') return expireGeneric();

    // Atenção nova (reembolso/cupom órfão) avisa o admin com claim por
    // motivo e cota global; falha de alerta não desfaz o cancelamento.
    if (result.needsAdminAttention && result.order && !result.attentionAlreadyFlagged) {
      const deps = makeDeps();
      deps.consumeAlertQuotaChannel = consumeAlertQuota;
      await notifyAdminAttention(deps, result.order, { sendAdminPush: attentionPush }).catch((err) =>
        console.error('cancel-order alerta atenção', err?.message || err)
      );
    }
    if (!result.ok) {
      return res
        .status(409)
        .json({ error: MESSAGES[result.reason] || 'Não foi possível concluir.', code: result.reason });
    }
    return res.status(200).json({ ok: true, status: result.status });
  } catch (err) {
    console.error('cancel-order', err);
    return isExpire
      ? expireGeneric()
      : res.status(500).json({ error: 'Erro ao cancelar o pedido.' });
  }
}
