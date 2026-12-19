import { consumeAlertQuota, sendAdminNewOrderPush, sendOrderStatusPush } from './_push.js';

// Cada canal sai UMA vez por pedido (claim) e só depois de o pedido estar
// realmente confirmado: dinheiro (aguardando confirmação da loja ou já
// recebido), ou pagamento online conferido na InfinitePay (payment_check).
//
// Retornos relevantes para quem chama:
// - { ok:false, transient:true, reason:'payment_check_unavailable' }: não deu
//   para conferir o pagamento (rede/timeout/HTTP). Webhook deve responder
//   não-2xx para a InfinitePay reenviar; NUNCA tratar como "não pago".
// - skipped inclui 'pagamento_nao_confirmado' quando a InfinitePay respondeu
//   explicitamente que não está pago (ou faltam os identificadores).
// - outcome: 'confirmed' | 'needs_attention' | 'amount_mismatch' | ...
export async function processOrder(deps, orderId, { transactionNsu = '', slug = '' } = {}) {
  let order = await deps.getOrder(orderId);
  if (!order) return { ok: false, reason: 'not_found', sent: [], failed: [], skipped: [] };

  const sent = [];
  const failed = [];
  const skipped = [];
  let outcome = null;

  const isTerminal = ['Cancelado', 'Expirado'].includes(order.status);
  const hasPaymentIds = Boolean(transactionNsu) && Boolean(slug);

  // Pedido encerrado sem nada para conferir: não avisa ninguém (A19).
  // Com identificadores de pagamento, pode ser pagamento tardio: confere.
  if (isTerminal && !order.needsAdminAttention && (order.paymentMethod === 'cash' || !hasPaymentIds)) {
    return { ok: true, sent, failed, skipped: ['pedido_encerrado'] };
  }

  if (order.paymentMethod !== 'cash' && !order.paidVerified) {
    if (!hasPaymentIds) {
      return { ok: true, sent, failed, skipped: ['pagamento_nao_confirmado'] };
    }
    const check = await deps.paymentCheck({ orderId, transactionNsu, slug });
    // Compatibilidade com deps antigos que retornavam boolean.
    const status =
      typeof check === 'boolean' ? (check ? 'paid' : 'unpaid') : check?.status;
    if (status === 'error' || !status) {
      return {
        ok: false,
        transient: true,
        reason: 'payment_check_unavailable',
        sent,
        failed,
        skipped,
      };
    }
    if (status !== 'paid') {
      return { ok: true, sent, failed, skipped: ['pagamento_nao_confirmado'] };
    }

    // Transição em transação relendo o estado: não ressuscita cancelado,
    // re-debita estoque/reconsome cupom se expirou, ou marca
    // needsAdminAttention se faltar estoque / valor divergir (A5/A6).
    if (typeof deps.confirmPaidOrder === 'function') {
      const result = await deps.confirmPaidOrder(orderId, {
        paidAmountCents: typeof check === 'object' ? check.paidAmountCents ?? null : null,
      });
      outcome = result?.outcome || null;
      if (result?.order) order = result.order;
      if (outcome === 'not_found') {
        return { ok: false, reason: 'not_found', sent, failed, skipped };
      }
    } else {
      // Fallback legado (não usado pelo makeDeps atual).
      const patch = { paidVerified: true, paidAt: new Date().toISOString() };
      if (['Aguardando Pagamento', 'Expirado'].includes(order.status)) {
        patch.status = 'Pedido Recebido';
        if (order.status !== 'Aguardando Pagamento') {
          patch.paidAfterExpiry = true;
          const r = await deps.reclaimStock(orderId);
          if (r?.shortage) patch.stockShortage = true;
        }
      }
      await deps.updateOrder(orderId, patch);
      order = { ...order, ...patch };
      outcome = 'confirmed';
    }
  }

  const needsAttention = Boolean(order.needsAdminAttention);
  const awaitingCashConfirmation =
    order.paymentMethod === 'cash' && order.status === 'Aguardando Pagamento';
  const shouldAlertAdmin =
    [
      'Pedido Recebido',
      'Separado para Entrega',
      'Saiu para Entrega',
      'Pronto para Retirada',
      'Entregue',
    ].includes(order.status) ||
    awaitingCashConfirmation ||
    needsAttention;

  if (!shouldAlertAdmin) {
    return { ok: true, outcome, sent, failed, skipped: [...skipped, 'sem_aviso'] };
  }

  // Push de confirmação inicial para o cliente (1x por pedido)
  if (order.status === 'Pedido Recebido' && (await deps.claim(orderId, 'initial_push'))) {
    await sendOrderStatusPush(orderId, 'Pedido Recebido').catch(() => {});
  }

  // Push exclusivo para o Administrador (1x por pedido): pedido novo em
  // dinheiro aguardando confirmação, pagamento confirmado ou atenção.
  // Em divergência/atenção quem avisa é o alerta específico (notifyAdminAttention,
  // chamado por webhook/notify/cancel) — nada de "Pagamento Confirmado!" aqui.
  const attentionOutcome = ['amount_mismatch', 'needs_attention'].includes(outcome);
  if (!attentionOutcome && (await deps.claim(orderId, 'admin_push'))) {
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
  }

  // Cota global de alertas (S2): consumida quando um e-mail/Telegram vai
  // realmente sair (claim obtido), 1x por chamada. Pagamento confirmado /
  // atenção pós-pagamento usa o canal 'payment' (cota própria, generosa):
  // flood de pedido criado/feedback não bloqueia a confirmação legítima.
  // Pedido em dinheiro aguardando confirmação usa o canal 'order'.
  const isPaymentAlert =
    order.paymentMethod !== 'cash' && (Boolean(order.paidVerified) || needsAttention);
  const quotaChannel = isPaymentAlert ? 'payment' : 'order';
  let quotaChecked = false;
  let withinRateLimit = false;
  const consumeQuotaOnce = async () => {
    if (!quotaChecked) {
      quotaChecked = true;
      if (typeof deps.consumeAlertQuotaChannel === 'function') {
        withinRateLimit = await deps
          .consumeAlertQuotaChannel(quotaChannel)
          .catch(() => quotaChannel === 'payment');
      } else if (quotaChannel === 'payment') {
        // Não usa a cota compartilhada legada (deps.consumeAlertQuota, 60/h
        // para tudo): ela pode estar esgotada por spam de pedidos criados.
        withinRateLimit = await consumeAlertQuota('payment').catch(() => true);
      } else {
        const consume = deps.consumeAlertQuota || deps.allowAlert;
        withinRateLimit =
          typeof consume === 'function'
            ? await consume.call(deps).catch(() => false)
            : await consumeAlertQuota('order').catch(() => false);
      }
    }
    return withinRateLimit;
  };

  // 1) E-mail para a loja
  if (typeof deps.sendEmail === 'function') {
    if (await deps.claim(orderId, 'email')) {
      if (!(await consumeQuotaOnce())) {
        await deps.release(orderId, 'email');
        if (!skipped.includes('limite_por_hora')) skipped.push('limite_por_hora');
      } else {
        try {
          const mailResult = await deps.sendEmail(order);
          if (mailResult?.ok) {
            sent.push('email');
          } else {
            await deps.release(orderId, 'email');
            console.error('processOrder email falhou:', mailResult?.error || 'falhou');
            failed.push('email:falhou'); // sem detalhe SMTP na resposta (A19)
          }
        } catch (err) {
          await deps.release(orderId, 'email');
          console.error('processOrder email erro:', err);
          failed.push('email:falhou');
        }
      }
    }
  }

  // 2) Telegram para a loja (se configurado)
  if (typeof deps.sendTelegram === 'function') {
    if (await deps.claim(orderId, 'telegram')) {
      if (!(await consumeQuotaOnce())) {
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
            console.error('processOrder telegram falhou:', tgResult?.error || 'falhou');
            failed.push('telegram:falhou');
          }
        } catch (err) {
          await deps.release(orderId, 'telegram');
          console.error('processOrder telegram erro:', err);
          failed.push('telegram:falhou');
        }
      }
    }
  }

  return { ok: true, outcome, needsAdminAttention: needsAttention, sent, failed, skipped };
}
