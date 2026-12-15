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
    const paid =
      Boolean(transactionNsu) &&
      Boolean(slug) &&
      (await deps.paymentCheck({ orderId, transactionNsu, slug }));

    if (!paid) {
      return { ok: true, sent, failed, skipped: ['pagamento_nao_confirmado'] };
    }

    const patch = { paidVerified: true, paidAt: new Date().toISOString() };
    if (['Aguardando Pagamento', 'Expirado', 'Cancelado'].includes(order.status)) {
      patch.status = 'Pedido Recebido';
      if (order.status !== 'Aguardando Pagamento') {
        patch.paidAfterExpiry = true;
        const r = await deps.reclaimStock(orderId);
        if (r?.shortage) patch.stockShortage = true;
      }
    }

    await deps.updateOrder(orderId, patch);
    order = { ...order, ...patch };

    if (patch.status === 'Pedido Recebido') {
      await sendOrderStatusPush(orderId, 'Pedido Recebido').catch(() => {});
    }
  }

  const withinRateLimit = await deps.allowAlert();

  // 1) Aviso principal da loja (push / canal configurado em deps.send)
  if (typeof deps.send === 'function') {
    if (await deps.claim(orderId, 'alert')) {
      if (!withinRateLimit) {
        await deps.release(orderId, 'alert');
        skipped.push('limite_por_hora');
      } else {
        try {
          const r = await deps.send(order);
          if (r?.ok) {
            sent.push('loja');
          } else {
            await deps.release(orderId, 'alert');
            failed.push(r?.error || 'loja');
          }
        } catch (err) {
          await deps.release(orderId, 'alert');
          failed.push(err instanceof Error ? err.message : 'erro_envio_loja');
        }
      }
    }
  }

  // 2) Envio de e-mail dedicado (se deps.sendEmail estiver configurado em _lib.js)
  if (typeof deps.sendEmail === 'function') {
    if (await deps.claim(orderId, 'email')) {
      if (!withinRateLimit) {
        await deps.release(orderId, 'email');
        if (!skipped.includes('limite_por_hora')) skipped.push('limite_por_hora');
      } else {
        try {
          const mailResult = await deps.sendEmail(order);
          if (mailResult?.ok) {
            sent.push('email');
          } else {
            await deps.release(orderId, 'email');
            failed.push(mailResult?.error || 'email');
          }
        } catch (err) {
          await deps.release(orderId, 'email');
          failed.push(err instanceof Error ? err.message : 'erro_envio_email');
        }
      }
    }
  }

  return { ok: true, sent, failed, skipped };
}
