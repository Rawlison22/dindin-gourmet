import { sendAdminNewOrderPush, sendOrderStatusPush } from './_push.js';

// Cada canal sai UMA vez por pedido (claim) e só depois de o pedido estar realmente confirmado:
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
  }

  // Push de confirmação inicial para o cliente (1x por pedido)
  if (order.status === 'Pedido Recebido' && (await deps.claim(orderId, 'initial_push'))) {
    await sendOrderStatusPush(orderId, 'Pedido Recebido').catch(() => {});
<<<<<<< HEAD
  }

  // Push exclusivo para o Administrador quando o pedido é recebido ou pago (1x por pedido)
  if (order.status === 'Pedido Recebido' && (await deps.claim(orderId, 'admin_push'))) {
    const adminPushRes = await sendAdminNewOrderPush(order, {
      event: order.paymentMethod === 'cash' ? 'created' : 'paid',
    }).catch((err) => {
      console.error('processOrder admin_push erro:', err);
      return { ok: false };
    });
    if (adminPushRes?.ok) {
      sent.push('admin_push');
    } else {
      await deps.release(orderId, 'admin_push').catch(() => {});
    }
=======
>>>>>>> 2967f8630890fd4bff7c44dff3b93d64c4c13861
  }

  const withinRateLimit = await deps.allowAlert();

  // 1) E-mail para a loja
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
            failed.push(`email:${mailResult?.error || 'falhou'}`);
          }
        } catch (err) {
          await deps.release(orderId, 'email');
          failed.push(`email:${err instanceof Error ? err.message : 'erro'}`);
        }
      }
    }
  }

  // 2) Telegram para a loja (se configurado)
  if (typeof deps.sendTelegram === 'function') {
    if (await deps.claim(orderId, 'telegram')) {
      if (!withinRateLimit) {
        await deps.release(orderId, 'telegram');
        if (!skipped.includes('limite_por_hora')) skipped.push('limite_por_hora');
      } else {
        try {
          const tgResult = await deps.sendTelegram(order);
          if (tgResult?.ok) {
            sent.push('telegram');
          } else if (tgResult?.skipped) {
            // Não está configurado: mantém claimed para não tentar de novo
          } else {
            await deps.release(orderId, 'telegram');
            failed.push(`telegram:${tgResult?.error || 'falhou'}`);
          }
        } catch (err) {
          await deps.release(orderId, 'telegram');
          failed.push(`telegram:${err instanceof Error ? err.message : 'erro'}`);
        }
      }
    }
  }

  return { ok: true, sent, failed, skipped };
}
