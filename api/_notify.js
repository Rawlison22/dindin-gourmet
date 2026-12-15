import { sendOrderStatusPush } from './_push.js';

// Cada aviso sai UMA vez por pedido (claim) e só depois de o pedido estar realmente confirmado:
// dinheiro, ou pagamento online conferido na InfinitePay (payment_check).
export async function processOrder(deps, orderId, { transactionNsu = '', slug = '' } = {}) {
  let order = await deps.getOrder(orderId);
  if (!order) return { ok: false, reason: 'not_found', sent: [], failed: [], skipped: [] };

  const sent = [];
  const failed = [];
  const skipped = [];

  if (order.paymentMethod !== 'cash' && !order.paidVerified) {
    const paid = transactionNsu && slug && (await deps.paymentCheck({ orderId, transactionNsu, slug }));
    if (!paid) return { ok: true, sent, failed, skipped: ['pagamento_nao_confirmado'] };
    const patch = { paidVerified: true, paidAt: new Date().toISOString() };
    if (['Aguardando Pagamento', 'Expirado', 'Cancelado'].includes(order.status)) {
      patch.status = 'Pedido Recebido';
      if (order.status !== 'Aguardando Pagamento') {
        patch.paidAfterExpiry = true;
        const r = await deps.reclaimStock(orderId);
        if (r.shortage) patch.stockShortage = true;
      }
    }
    await deps.updateOrder(orderId, patch);
    order = { ...order, ...patch };
    if (patch.status === 'Pedido Recebido') {
      await sendOrderStatusPush(orderId, 'Pedido Recebido').catch(() => {});
    }
  }

  if (await deps.claim(orderId, 'alert')) {
    if (!(await deps.allowAlert())) {
      await deps.release(orderId, 'alert');
      skipped.push('limite_por_hora');
    } else {
      const r = await deps.send(order);
      if (r.ok) sent.push('loja');
      else {
        await deps.release(orderId, 'alert');
        failed.push(r.error || 'loja');
      }
    }
  }

  return { ok: true, sent, failed, skipped };
}
