import {
  checkRateLimit,
  clientIp,
  getDb,
  makeDeps,
  readBody,
  recordRateLimitHit,
  shouldCancelAfterLinkFailure,
  verifyAdmin,
} from './_lib.js';
import { processOrder } from './_notify.js';
import { placeEncomenda } from './_encomenda.js';
import { consumeAlertQuota, sendAdminNewOrderPush, sendLowStockPush } from './_push.js';
import { getVerifiedGuestId, newGuestId, sessionCookieHeader } from './_session.js';
import { calculateShippingOnServer, validateScheduledWindow } from './_shipping.js';
import {
  MAX_CASH_ITEMS,
  MAX_ORDER_LINES,
  MAX_TOTAL_ITEMS,
  OrderError,
  computeCouponDiscountCents,
  couponCustomerUsageKeys,
  deleteCouponGuarded,
  normalizeCouponCode,
  placeOrder,
  releaseOrder,
  renameCouponGuarded,
  sweepExpired,
  validateWhatsapp,
} from './_stock.js';

const HANDLE = (process.env.INFINITEPAY_HANDLE || process.env.VITE_INFINITEPAY_HANDLE || '')
  .replace(/^\$/, '')
  .trim();

const HOUR_MS = 60 * 60 * 1000;
let lastSweepAt = 0;

// Remove campos internos/custo de qualquer resposta ao cliente (A7).
function publicOrder(order) {
  if (!order || typeof order !== 'object') return order;
  const {
    costSubtotal: _cost,
    costComplete: _costComplete,
    idempotencyHash: _hash,
    idempotencyKeyHash: _keyHash,
    couponCustomerKeys: _keys,
    notified: _notified,
    attentionReason: _attention,
    attentionAmountCents: _attentionAmount,
    attentionAt: _attentionAt,
    refundPendingAmountCents: _refundAmount,
    refundPendingAt: _refundAt,
    refundRequestedBy: _refundBy,
    paidAmountCents: _paidAmount,
    paymentAmountCents: _paymentAmount,
    idempotentReplay: _replay,
    ...rest
  } = order;
  return {
    ...rest,
    items: (Array.isArray(order.items) ? order.items : []).map((line) => {
      if (!line?.product) return line;
      const { costPrice: _cp, stock: _stock, ...product } = line.product;
      return { ...line, product };
    }),
  };
}

async function createCheckoutLink(order, origin) {
  // Encomenda: cobra o devido agora (50% sinal ou 100%), não o total.
  const totalCents =
    order.kind === 'encomenda' && Number(order.encomenda?.dueNowCents) > 0
      ? Number(order.encomenda.dueNowCents)
      : Math.round(Number(order.total || 0) * 100);
  if (!(totalCents >= 100)) throw new Error('total_invalido');
  let items;
  if (order.kind === 'encomenda') {
    const half = order.encomenda?.payPlan === 'half';
    items = [
      {
        name: `Encomenda festa ${order.id}${half ? ' (sinal 50%)' : ''}`.slice(0, 80),
        description: `${order.encomenda?.totalUnits || ''} mini dindins para ${String(order.encomenda?.eventDate || '').split('-').reverse().join('/')}`.slice(0, 120),
        price: totalCents,
        quantity: 1,
      },
    ];
  } else if (Number(order.discount) > 0) {
    const summary = (order.items || [])
      .map((i) => `${i.quantity}x ${i.product?.name || 'Dindin'}`)
      .join(', ')
      .slice(0, 120);
    items = [
      {
        name: `Pedido ${order.id} (Cupom ${order.couponCode || 'DESC'})`.slice(0, 80),
        description: summary || 'Dindins Gourmet | Sonho Realizado',
        price: totalCents,
        quantity: 1,
      },
    ];
  } else {
    items = order.items.map((i) => ({
      name: i.product.name.slice(0, 80) || 'Dindin Gourmet',
      description: (i.product.description || i.product.name).slice(0, 120),
      price: Math.round(i.product.price * 100),
      quantity: i.quantity,
    }));
    const feeCents = Math.round(order.deliveryFee * 100);
    if (feeCents > 0) {
      const desc = `Entrega (${order.customer.distanceKm} km)`;
      items.push({ name: desc, description: desc, price: feeCents, quantity: 1 });
    }
    // O link precisa somar exatamente o total do pedido (sem item de 1 centavo).
    const itemsTotal = items.reduce((acc, i) => acc + i.price * i.quantity, 0);
    if (itemsTotal !== totalCents) {
      items = [
        {
          name: `Pedido ${order.id}`.slice(0, 80),
          description: 'Dindins Gourmet | Sonho Realizado',
          price: totalCents,
          quantity: 1,
        },
      ];
    }
  }
  let res;
  try {
    res = await fetch('https://api.checkout.infinitepay.io/links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        handle: HANDLE,
        order_nsu: order.id,
        redirect_url: `${origin}/?order_id=${encodeURIComponent(order.id)}&paid=1`,
        webhook_url: `${origin}/api/infinitepay-webhook`,
        items,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    // Timeout/rede é ambíguo: o link pode ter sido criado (D8).
    const ambiguous = new Error('link_failed_ambiguous');
    ambiguous.definitive = false;
    ambiguous.cause = err;
    throw ambiguous;
  }
  const data = await res.json().catch(() => ({}));
  const url = data?.url || data?.checkout_url || data?.payment_link || data?.link;
  if (!res.ok || typeof url !== 'string') {
    console.error('InfinitePay /links falhou', res.status);
    const definitive = new Error('link_failed');
    // 5xx pode ser ambíguo; 4xx é recusa definitiva sem link criado.
    definitive.definitive = res.status >= 400 && res.status < 500;
    throw definitive;
  }
  return url;
}

// A cada compra: avisa apenas OUTROS clientes que restam poucas unidades dos
// sabores pedidos (exclui o próprio comprador), com cooldown de 30 min por
// conjunto de sabores para não virar spam em pedidos em massa (A2).
async function notifyLowStock(db, order) {
  const productIds = (Array.isArray(order?.items) ? order.items : []).flatMap((line) => {
    const p = line?.product;
    if (!p) return [];
    if (Array.isArray(p.components) && p.components.length > 0) {
      return p.components.map((c) => c?.productId).filter(Boolean);
    }
    return p.id ? [p.id] : [];
  });
  if (productIds.length === 0) return;
  const cooldownKey = `lowstock:${[...new Set(productIds)].sort().join(',')}`;
  const allowed = await checkRateLimit(db, cooldownKey, { limit: 1, windowMs: 30 * 60 * 1000 });
  if (!allowed.ok) return;
  await sendLowStockPush({
    productIds,
    excludeGuestId: order?.customer?.guestId || '',
  }).catch((err) => console.error('place-order poucas unidades', err));
}

const rateLimited = (res) =>
  res.status(429).json({
    error: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.',
    code: 'rate_limited',
  });

// Cria o pedido, debita o estoque e (Pix/cartão) gera o link de pagamento. Tudo no servidor.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const rawBody = readBody(req);
    const ip = clientIp(req);
    // Cálculo de frete oficial no servidor (Google Maps TWO_WHEELER/DRIVE + trânsito + cache)
    if (rawBody?.action === 'calculate-shipping') {
      // Rate limit é best-effort aqui: se o banco não abrir (ex.: preview
      // sem credencial de produção), o cálculo segue sem ele em vez de
      // cair no erro genérico de registrar pedido.
      try {
        const rl = await checkRateLimit(getDb(), `calculate-shipping:ip:${ip}`, { limit: 60, windowMs: HOUR_MS });
        if (!rl.ok) return rateLimited(res);
      } catch { /* segue sem rate limit */ }
      const deliveryMode = rawBody.deliveryMode === 'scheduled' ? 'scheduled' : 'flash';
      let ship;
      try {
        ship = await calculateShippingOnServer({
        cep: rawBody.cep,
        number: rawBody.number,
        deliveryMode,
        street: rawBody.street,
        neighborhood: rawBody.neighborhood,
        city: rawBody.city,
      });
      } catch (err) {
        console.error('place-order calculate-shipping', err);
        return res.status(503).json({
          error: 'Não foi possível calcular o frete agora. Tente novamente em instantes.',
          code: 'shipping_unavailable',
        });
      }
      if (!ship?.ok) {
        const status =
          ship?.error === 'cep_not_found' ||
          ship?.error === 'invalid_cep' ||
          ship?.error === 'missing_number' ||
          ship?.error === 'missing_street' ||
          ship?.error === 'out_of_area'
            ? 400
            : 503;
        return res.status(status).json({
          error: ship?.message || 'Não foi possível calcular o frete agora.',
          code: ship?.error || 'shipping_error',
        });
      }
      return res.status(200).json({
        ok: true,
        cep: ship.cep,
        street: ship.street,
        neighborhood: ship.neighborhood,
        city: ship.city,
        distanceKm: ship.distanceKm,
        fee: ship.fee,
        normalFee: ship.normalFee,
        flashFee: ship.flashFee,
        flashEstimateMin: ship.flashEstimateMin,
        flashEstimateMax: ship.flashEstimateMax,
        durationMin: ship.durationMin,
        trafficRatio: ship.trafficRatio,
        isPeakTraffic: ship.isPeakTraffic,
        travelModeUsed: ship.travelModeUsed,
        mapsUrl: ship.mapsUrl,
      });
    }

    const db = getDb();
    // Identidade só pelo cookie assinado; guestId do corpo nunca é prova.
    const verifiedGuestId = getVerifiedGuestId(req);

    // Validação prévia de cupom de desconto no carrinho
    if (rawBody?.action === 'validate-coupon') {
      const rl = await checkRateLimit(db, `validate-coupon:ip:${ip}`, { limit: 60, windowMs: HOUR_MS });
      if (!rl.ok) return rateLimited(res);
      const code = normalizeCouponCode(rawBody.code);
      if (!code) return res.status(400).json({ error: 'Informe um código de cupom.' });
      const snap = await db.collection('coupons').doc(code).get();
      // Resposta genérica: não vira oráculo de cupom existente/expirado/usado.
      if (!snap.exists) {
        return res.status(400).json({ error: 'Cupom inválido ou indisponível.', code: 'invalid_coupon' });
      }
      const coupon = snap.data() || {};
      const subtotalCents = Math.max(0, Math.round(Number(rawBody.subtotal || 0) * 100));
      const deliveryFeeCents = Math.max(0, Math.round(Number(rawBody.deliveryFee || 0) * 100));
      const online = rawBody.paymentMethod !== 'cash';
      try {
        const discountCents = computeCouponDiscountCents(coupon, {
          subtotalCents,
          deliveryFeeCents,
          online,
        });
        if (coupon.onePerCustomer === true) {
          const usageKeys = couponCustomerUsageKeys({
            guestId: verifiedGuestId,
            whatsapp: rawBody.whatsapp,
          });
          if (usageKeys.length > 0) {
            const checks = await Promise.all(
              usageKeys.map((k) => snap.ref.collection('usages').doc(k).get())
            );
            if (checks.some((c) => c.exists)) {
              return res.status(400).json({
                error: 'Você já utilizou este cupom (limite de 1 uso por cliente).',
                code: 'invalid_coupon',
              });
            }
          }
        }
        return res.status(200).json({
          ok: true,
          coupon: {
            code,
            type: coupon.type,
            value: Number(coupon.value || 0),
            discount: discountCents / 100,
          },
        });
      } catch (err) {
        if (err instanceof OrderError) {
          const generic = /expirou|limite de usos|inválido ou desativado|Tipo de cupom/.test(err.message);
          return res.status(400).json({
            error: generic ? 'Cupom inválido ou indisponível.' : err.message,
            code: err.code,
          });
        }
        throw err;
      }
    }

    // Resolver atenção do admin (D5): marcar reembolsado ou limpar o alerta
    // depois de conferir. Transacional; não apaga o histórico do motivo.
    if (rawBody?.action === 'attention-resolve') {
      if (!(await verifyAdmin(req.headers.authorization))) {
        return res.status(403).json({ error: 'Não autorizado.' });
      }
      const orderId = String(rawBody.orderId || '').trim();
      const resolution = rawBody.resolution === 'refunded' ? 'refunded' : 'cleared';
      if (!orderId) return res.status(400).json({ error: 'Pedido inválido.' });
      const ref = db.collection('orders').doc(orderId);
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { ok: false, code: 'not_found' };
        const data = snap.data() || {};
        if (!data.needsAdminAttention && !data.refundPending && !(Number(data.refundPendingAmountCents) > 0)) {
          return { ok: true, alreadyResolved: true };
        }
        const now = Date.now();
        tx.update(ref, {
          needsAdminAttention: false,
          refundPending: false,
          refundPendingAmountCents: 0,
          attentionResolvedAt: now,
          attentionResolution: resolution,
          ...(resolution === 'refunded' ? { refundedAt: now } : {}),
        });
        return { ok: true };
      });
      if (!result.ok) return res.status(404).json({ error: 'Pedido não encontrado.' });
      return res.status(200).json(result);
    }

    // Renomear/excluir cupom pelo servidor (D7): bloqueia com pedido
    // pendente em vez de orfanar o uso. Exige admin; o painel deve chamar
    // aqui em vez de escrever direto no Firestore.
    if (rawBody?.action === 'coupon-rename' || rawBody?.action === 'coupon-delete') {
      if (!(await verifyAdmin(req.headers.authorization))) {
        return res.status(403).json({ error: 'Não autorizado.' });
      }
      try {
        const result =
          rawBody.action === 'coupon-rename'
            ? await renameCouponGuarded(db, rawBody.from, rawBody.to)
            : await deleteCouponGuarded(db, rawBody.code);
        return res.status(200).json({ ok: true, ...result });
      } catch (err) {
        if (err instanceof OrderError) {
          return res
            .status(err.code === 'coupon_in_use' ? 409 : 400)
            .json({ error: err.message, code: err.code });
        }
        throw err;
      }
    }

    // ---- Encomenda para festa/evento (mini/baby, sem baixa de estoque) ----
    if (rawBody?.action === 'place-encomenda') {
      const whatsappEnc = validateWhatsapp(rawBody?.customer?.whatsapp);
      if (!whatsappEnc.ok) return res.status(400).json({ error: whatsappEnc.error, code: 'invalid' });
      const isCashEnc = rawBody?.paymentMethod === 'cash';
      const attemptLimitsEnc = [
        [`place-encomenda:ip:${ip}`, 10],
        ...(isCashEnc ? [[`place-encomenda-cash:ip:${ip}`, 4]] : []),
      ];
      for (const [key, limit] of attemptLimitsEnc) {
        const rl = await checkRateLimit(db, key, { limit, windowMs: HOUR_MS, failClosed: true });
        if (!rl.ok) return rateLimited(res);
      }
      const guestIdEnc = verifiedGuestId || newGuestId();
      if (!verifiedGuestId) {
        const cookie = sessionCookieHeader(req, guestIdEnc);
        if (cookie) res.setHeader('Set-Cookie', cookie);
      }
      // Entrega da encomenda é só flash, com o mesmo cálculo do dindin
      // normal: o servidor recalcula o frete pelo CEP/número (nunca o valor
      // declarado pelo cliente) e o endereço gravado é o resolvido aqui.
      let encShipping = null;
      const encFulfillment = rawBody?.encomenda?.fulfillment;
      if (encFulfillment === 'flash' || encFulfillment === 'delivery') {
        const enc = rawBody.encomenda || {};
        if (!String(enc.cep || '').replace(/\D/g, '') || !String(enc.number || '').trim()) {
          return res.status(400).json({
            error: 'Preencha CEP e número para calcular a entrega flash da encomenda.',
            code: 'invalid',
          });
        }
        const ship = await calculateShippingOnServer({
          cep: enc.cep,
          number: enc.number,
          deliveryMode: 'flash',
          street: enc.street,
          neighborhood: enc.neighborhood,
          city: enc.city,
        });
        if (!ship?.ok) {
          return res.status(400).json({
            error:
              ship?.message ||
              'Não foi possível conferir o frete desse endereço. Recalcule e tente novamente.',
            code: ship?.error || 'shipping_error',
          });
        }
        encShipping = {
          feeCents: Math.round(Number(ship.fee) * 100),
          distanceKm: ship.distanceKm,
          cep: ship.cep,
          street: ship.street,
          neighborhood: ship.neighborhood,
          city: ship.city,
          flashEstimateMin: ship.flashEstimateMin,
          flashEstimateMax: ship.flashEstimateMax,
          trafficRatio: ship.trafficRatio,
        };
      }
      let encOrder;
      try {
        encOrder = await placeEncomenda(db, rawBody, {
          guestId: guestIdEnc,
          shipping: encShipping,
        });
      } catch (err) {
        if (err instanceof OrderError) {
          const status = err.code === 'id_conflict' ? 409 : 400;
          return res.status(status).json({ error: err.message, code: err.code });
        }
        throw err;
      }
      const encReplay = Boolean(encOrder.idempotentReplay);
      if (encOrder.paymentMethod === 'cash') {
        if (!encReplay) {
          await processOrder(makeDeps(), encOrder.id).catch((err) =>
            console.error('place-encomenda notify cash', err)
          );
        }
        return res.status(200).json({ order: publicOrder(encOrder) });
      }
      if (encReplay && encOrder.checkoutUrl) {
        return res.status(200).json({ order: publicOrder(encOrder) });
      }
      const originEnc = (
        process.env.SITE_URL || `https://${req.headers['x-forwarded-host'] || req.headers.host}`
      ).replace(/\/$/, '');
      let encUrl;
      try {
        if (!HANDLE) {
          const noHandle = new Error('sem_handle');
          noHandle.definitive = true;
          throw noHandle;
        }
        encUrl = await createCheckoutLink(encOrder, originEnc);
      } catch (err) {
        console.error('link de pagamento encomenda', err instanceof Error ? err.message : err);
        if (shouldCancelAfterLinkFailure({ isReplay: encReplay, order: encOrder, error: err })) {
          await releaseOrder(db, encOrder.id, 'link_failed').catch((e) =>
            console.error('cancelar encomenda sem link', e)
          );
          return res.status(502).json({
            error: 'Não foi possível gerar o pagamento. Tente novamente.',
            code: 'payment_link',
          });
        }
        return res.status(502).json({
          error: 'Não foi possível gerar o pagamento agora. Tente de novo com a mesma encomenda; se já pagou, confira em Meus Pedidos.',
          code: 'payment_link_retry',
          order: publicOrder(encOrder),
        });
      }
      encOrder = { ...encOrder, checkoutUrl: encUrl, checkoutLinkState: 'created' };
      await db
        .collection('orders')
        .doc(encOrder.id)
        .update({ checkoutUrl: encUrl, checkoutLinkState: 'created', checkoutLinkUpdatedAt: Date.now() })
        .catch((err) => console.error('place-encomenda salvar checkoutUrl', err?.message || err));
      if (!encReplay) {
        // Mesmo caminho do pedido normal: claim por canal + cota global de
        // alertas para o e-mail (canal 'order'); o push consome a cota
        // dentro de sendAdminNewOrderPush. Sem cota, libera o claim.
        const depsEnc = makeDeps();
        const claimedEnc = [];
        if (await depsEnc.claim(encOrder.id, 'created_email').catch(() => false)) claimedEnc.push('created_email');
        if (await depsEnc.claim(encOrder.id, 'created_admin_push').catch(() => false)) claimedEnc.push('created_admin_push');
        if (claimedEnc.length > 0) {
          const emailWithinQuota = claimedEnc.includes('created_email')
            ? await consumeAlertQuota('order').catch(() => false)
            : true;
          if (!emailWithinQuota) {
            await depsEnc.release(encOrder.id, 'created_email').catch(() => {});
            console.error('place-encomenda aviso criado sem cota global de alertas');
          }
          await Promise.all([
            claimedEnc.includes('created_email') && emailWithinQuota
              ? depsEnc
                  .sendEmail(encOrder)
                  .then(async (mailRes) => {
                    if (!mailRes?.ok) await depsEnc.release(encOrder.id, 'created_email').catch(() => {});
                  })
                  .catch(async (err) => {
                    console.error('place-encomenda email erro:', err);
                    await depsEnc.release(encOrder.id, 'created_email').catch(() => {});
                  })
              : Promise.resolve(),
            claimedEnc.includes('created_admin_push')
              ? sendAdminNewOrderPush(encOrder, { event: 'created' })
                  .then(async (pushRes) => {
                    if (!pushRes?.ok) {
                      await depsEnc.release(encOrder.id, 'created_admin_push').catch(() => {});
                    }
                  })
                  .catch(async (err) => {
                    console.error('place-encomenda push erro:', err);
                    await depsEnc.release(encOrder.id, 'created_admin_push').catch(() => {});
                  })
              : Promise.resolve(),
          ]);
        }
      }
      return res.status(200).json({ order: publicOrder(encOrder) });
    }

    // ---- Criação de pedido ----
    // Validações baratas e rate limit ANTES de gastar Maps/sweep (A2).
    const whatsapp = validateWhatsapp(rawBody?.customer?.whatsapp);
    if (!whatsapp.ok) return res.status(400).json({ error: whatsapp.error, code: 'invalid' });
    const rawItems = Array.isArray(rawBody?.items) ? rawBody.items : [];
    const totalItems = rawItems.reduce((acc, i) => acc + (Number(i?.quantity) || 0), 0);
    const isCash = rawBody?.paymentMethod === 'cash';
    if (rawItems.length === 0 || rawItems.length > MAX_ORDER_LINES || totalItems > MAX_TOTAL_ITEMS) {
      return res.status(400).json({
        error:
          rawItems.length === 0
            ? 'Carrinho vazio.'
            : `Pedido com itens demais (máximo de ${MAX_TOTAL_ITEMS} unidades).`,
        code: 'invalid',
      });
    }
    if (isCash && totalItems > MAX_CASH_ITEMS) {
      return res.status(400).json({
        error: `Pedido em dinheiro com itens demais (máximo de ${MAX_CASH_ITEMS} unidades). Divida em dois pedidos, pague online ou fale com a loja.`,
        code: 'invalid',
      });
    }
    // N2: limite por IP conta tentativas (IP do atacante); limite por
    // WhatsApp só CONSULTA aqui e só é registrado após pedido criado, para
    // ninguém bloquear a vítima declarando o número dela. Criação de pedido
    // é fail-closed em erro do Firestore (a transação falharia junto).
    const attemptLimits = [
      [`place-order:ip:${ip}`, 20],
      ...(isCash ? [[`place-order-cash:ip:${ip}`, 8]] : []),
    ];
    const createdLimits = [
      [`place-order:wa:${whatsapp.digits}`, 8],
      ...(isCash ? [[`place-order-cash:wa:${whatsapp.digits}`, 4]] : []),
    ];
    for (const [key, limit] of attemptLimits) {
      const rl = await checkRateLimit(db, key, { limit, windowMs: HOUR_MS, failClosed: true });
      if (!rl.ok) {
        return rl.degraded
          ? res.status(503).json({
              error: 'Não foi possível registrar agora. Tente novamente em instantes.',
              code: 'temporarily_unavailable',
            })
          : rateLimited(res);
      }
    }
    for (const [key, limit] of createdLimits) {
      const rl = await checkRateLimit(db, key, {
        limit,
        windowMs: HOUR_MS,
        record: false,
        failClosed: true,
      });
      if (!rl.ok) {
        return rl.degraded
          ? res.status(503).json({
              error: 'Não foi possível registrar agora. Tente novamente em instantes.',
              code: 'temporarily_unavailable',
            })
          : rateLimited(res);
      }
    }

    // Libera reservas vencidas antes de conferir o estoque (no máximo 1x/30s
    // por instância; o endpoint sweep-expired cobre o restante). Com teto de
    // tempo para não travar a criação do pedido (D9).
    if (Date.now() - lastSweepAt > 30 * 1000) {
      lastSweepAt = Date.now();
      await Promise.race([
        sweepExpired(db, { limit: 20 }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }

    // Conferência de frete e modalidade no servidor (Flash moto, Agendada noite ou Retirada)
    let orderPayload = rawBody;
    const rawMode = rawBody?.deliveryMode || rawBody?.customer?.deliveryMode;
    const isPickup = Boolean(rawBody?.pickup || rawBody?.customer?.pickup || rawMode === 'pickup');
    const deliveryMode = isPickup ? 'pickup' : rawMode === 'scheduled' ? 'scheduled' : 'flash';

    // guestId do pedido = cookie verificado; sem cookie, emite sessão nova
    // (o guestId declarado no corpo é ignorado como prova de posse).
    const guestId = verifiedGuestId || newGuestId();
    if (!verifiedGuestId) {
      const cookie = sessionCookieHeader(req, guestId);
      if (cookie) res.setHeader('Set-Cookie', cookie);
    }

    if (!isPickup) {
      if (deliveryMode === 'scheduled') {
        const sched = validateScheduledWindow(
          rawBody?.scheduledDate || rawBody?.customer?.scheduledDate,
          rawBody?.scheduledTime || rawBody?.customer?.scheduledTime
        );
        if (!sched.ok) {
          return res.status(400).json({ error: sched.error, code: 'invalid_schedule' });
        }
        orderPayload = {
          ...orderPayload,
          deliveryMode: 'scheduled',
          scheduledDate: sched.scheduledDate,
          scheduledTime: sched.scheduledTime,
        };
      } else {
        orderPayload = { ...orderPayload, deliveryMode: 'flash' };
      }

      if (!rawBody?.customer?.cep) {
        return res.status(400).json({
          error: 'Preencha nome, WhatsApp, CEP e número.',
          code: 'invalid',
        });
      }
      const ship = await calculateShippingOnServer({
        cep: rawBody.customer.cep,
        number: rawBody.customer.number,
        deliveryMode,
        street: rawBody.customer.street,
        neighborhood: rawBody.customer.neighborhood,
        city: rawBody.customer.city,
      });
      if (!ship?.ok) {
        return res.status(400).json({
          error:
            ship?.message ||
            'Não foi possível conferir o frete desse endereço. Recalcule e tente novamente.',
          code: ship?.error || 'shipping_error',
        });
      }
      orderPayload = {
        ...orderPayload,
        deliveryFee: ship.fee,
        ...(deliveryMode === 'flash'
          ? {
              flashEstimateMin: ship.flashEstimateMin,
              flashEstimateMax: ship.flashEstimateMax,
              trafficRatio: ship.trafficRatio,
            }
          : {}),
        customer: {
          ...orderPayload.customer,
          guestId,
          deliveryMode,
          // Endereço gravado = resolvido pelo servidor (sobrescreve o
          // declarado); número e complemento continuam do cliente (A1).
          cep: ship.cep,
          street: ship.street,
          neighborhood: ship.neighborhood,
          city: ship.city,
          distanceKm: ship.distanceKm,
          ...(orderPayload.scheduledDate ? { scheduledDate: orderPayload.scheduledDate } : {}),
          ...(orderPayload.scheduledTime ? { scheduledTime: orderPayload.scheduledTime } : {}),
        },
      };
    } else {
      orderPayload = {
        ...orderPayload,
        deliveryMode: 'pickup',
        deliveryFee: 0,
        customer: {
          ...orderPayload.customer,
          guestId,
          deliveryMode: 'pickup',
        },
      };
    }

    let order;
    try {
      order = await placeOrder(db, orderPayload);
    } catch (err) {
      if (err instanceof OrderError) {
        const status = ['invalid', 'invalid_coupon', 'invalid_schedule', 'out_of_area'].includes(err.code)
          ? 400
          : 409;
        return res.status(status).json({ error: err.message, code: err.code });
      }
      throw err;
    }
    const isReplay = Boolean(order.idempotentReplay);
    if (!isReplay) {
      // Só pedido criado conta no limite por WhatsApp (N2).
      for (const [key] of createdLimits) {
        await recordRateLimitHit(db, key, { windowMs: HOUR_MS }).catch((err) =>
          console.error('place-order registrar limite WhatsApp', err?.message || err)
        );
      }
    }

    if (order.paymentMethod === 'cash') {
      if (!isReplay) {
        // Dispara imediatamente no servidor (não depende de o cliente continuar na página).
        // Pedido em dinheiro nasce aguardando confirmação da loja, com expiração.
        const notifyRes = await processOrder(makeDeps(), order.id).catch((err) => {
          console.error('place-order notify cash', err);
          return null;
        });
        if (notifyRes?.failed?.length) {
          console.error('place-order notify cash falhou:', notifyRes.failed);
        }
        await notifyLowStock(db, order);
      }
      return res.status(200).json({ order: publicOrder(order) });
    }

    // Replay idempotente com link já gerado: devolve o mesmo pedido/link.
    if (isReplay && order.checkoutUrl) {
      return res.status(200).json({ order: publicOrder(order) });
    }

    const origin = (
      process.env.SITE_URL || `https://${req.headers['x-forwarded-host'] || req.headers.host}`
    ).replace(/\/$/, '');

    let url;
    try {
      if (!HANDLE) {
        const noHandle = new Error('sem_handle');
        noHandle.definitive = true;
        throw noHandle;
      }
      url = await createCheckoutLink(order, origin);
    } catch (err) {
      console.error('link de pagamento', err instanceof Error ? err.message : err);
      // D8: replay ou falha ambígua nunca cancela pedido que pode ter link
      // pagável; o pedido expira sozinho se ninguém pagar. Só a primeira
      // criação com recusa definitiva libera estoque/cupom na hora.
      if (shouldCancelAfterLinkFailure({ isReplay, order, error: err })) {
        await releaseOrder(db, order.id, 'link_failed').catch((e) =>
          console.error('devolver estoque', e)
        );
        return res.status(502).json({
          error: 'Não foi possível gerar o pagamento. Tente novamente.',
          code: 'payment_link',
        });
      }
      await db
        .collection('orders')
        .doc(order.id)
        .update({
          checkoutLinkState: order.checkoutUrl ? 'created' : 'pending',
          checkoutLinkUpdatedAt: Date.now(),
        })
        .catch(() => {});
      return res.status(502).json({
        error:
          'Não foi possível gerar o pagamento agora. Tente de novo com o mesmo pedido; se já pagou, confira em Meus Pedidos.',
        code: 'payment_link_retry',
        order: publicOrder(order),
      });
    }

    order = { ...order, checkoutUrl: url, checkoutLinkState: 'created' };
    // Persistir o link é best-effort: se falhar, o link continua pagável e o
    // webhook confirma pelo order_nsu — nunca cancelar por isso (D8).
    await db
      .collection('orders')
      .doc(order.id)
      .update({ checkoutUrl: url, checkoutLinkState: 'created', checkoutLinkUpdatedAt: Date.now() })
      .catch((err) => console.error('place-order salvar checkoutUrl', err?.message || err));

    // Aviso de pedido online criado (e-mail + push admin) com claim por
    // canal e cota global de alertas (S2): o e-mail consome o canal 'order'
    // aqui; o push consome dentro de sendAdminNewOrderPush. Sem cota,
    // libera o claim e o pedido segue normalmente.
    const deps = makeDeps();
    const claimed = [];
    if (await deps.claim(order.id, 'created_email').catch(() => false)) claimed.push('created_email');
    if (await deps.claim(order.id, 'created_admin_push').catch(() => false)) {
      claimed.push('created_admin_push');
    }
    if (claimed.length > 0) {
      const emailWithinQuota = claimed.includes('created_email')
        ? await consumeAlertQuota('order').catch(() => false)
        : true;
      if (!emailWithinQuota) {
        await deps.release(order.id, 'created_email').catch(() => {});
        console.error('place-order aviso criado sem cota global de alertas');
      }
      await Promise.all([
        claimed.includes('created_email') && emailWithinQuota
          ? deps
              .sendEmail(order)
              .then(async (mailRes) => {
                if (!mailRes?.ok) await deps.release(order.id, 'created_email').catch(() => {});
              })
              .catch(async (err) => {
                console.error('place-order email criado erro:', err);
                await deps.release(order.id, 'created_email').catch(() => {});
              })
          : Promise.resolve(),
        claimed.includes('created_admin_push')
          ? sendAdminNewOrderPush(order, { event: 'created' })
              .then(async (pushRes) => {
                if (!pushRes?.ok) {
                  await deps.release(order.id, 'created_admin_push').catch(() => {});
                }
              })
              .catch(async (err) => {
                console.error('place-order admin push criado erro:', err);
                await deps.release(order.id, 'created_admin_push').catch(() => {});
              })
          : Promise.resolve(),
      ]);
    }
    if (!isReplay) await notifyLowStock(db, order);
    return res.status(200).json({ order: publicOrder(order) });
  } catch (err) {
    console.error('place-order', err);
    return res.status(500).json({ error: 'Erro ao registrar o pedido. Tente novamente.' });
  }
}
