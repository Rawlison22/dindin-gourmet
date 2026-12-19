import { checkRateLimit, clientIp, getDb, makeDeps, readBody } from './_lib.js';
import { processOrder } from './_notify.js';
import { sendAdminNewOrderPush, sendLowStockPush } from './_push.js';
import { getVerifiedGuestId, newGuestId, sessionCookieHeader } from './_session.js';
import { calculateShippingOnServer, validateScheduledWindow } from './_shipping.js';
import {
  MAX_ORDER_LINES,
  MAX_TOTAL_ITEMS,
  OrderError,
  computeCouponDiscountCents,
  couponCustomerUsageKeys,
  normalizeCouponCode,
  placeOrder,
  releaseOrder,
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
    idempotencyHash: _hash,
    couponCustomerKeys: _keys,
    notified: _notified,
    attentionReason: _attention,
    paidAmountCents: _paidAmount,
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
  const totalCents = Math.round(Number(order.total || 0) * 100);
  if (!(totalCents >= 100)) throw new Error('total_invalido');
  let items;
  if (Number(order.discount) > 0) {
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
  const res = await fetch('https://api.checkout.infinitepay.io/links', {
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
  const data = await res.json().catch(() => ({}));
  const url = data?.url || data?.checkout_url || data?.payment_link || data?.link;
  if (!res.ok || typeof url !== 'string') {
    console.error('InfinitePay /links falhou', res.status, JSON.stringify(data));
    throw new Error('link_failed');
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
    const db = getDb();
    const rawBody = readBody(req);
    const ip = clientIp(req);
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

    // Cálculo de frete oficial no servidor (Google Maps TWO_WHEELER/DRIVE + trânsito + cache)
    if (rawBody?.action === 'calculate-shipping') {
      const rl = await checkRateLimit(db, `calculate-shipping:ip:${ip}`, { limit: 60, windowMs: HOUR_MS });
      if (!rl.ok) return rateLimited(res);
      const deliveryMode = rawBody.deliveryMode === 'scheduled' ? 'scheduled' : 'flash';
      const ship = await calculateShippingOnServer({
        cep: rawBody.cep,
        number: rawBody.number,
        deliveryMode,
        street: rawBody.street,
        neighborhood: rawBody.neighborhood,
        city: rawBody.city,
      });
      if (!ship?.ok) {
        const status =
          ship?.error === 'cep_not_found' ||
          ship?.error === 'invalid_cep' ||
          ship?.error === 'missing_number' ||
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

    // ---- Criação de pedido ----
    // Validações baratas e rate limit ANTES de gastar Maps/sweep (A2).
    const whatsapp = validateWhatsapp(rawBody?.customer?.whatsapp);
    if (!whatsapp.ok) return res.status(400).json({ error: whatsapp.error, code: 'invalid' });
    const rawItems = Array.isArray(rawBody?.items) ? rawBody.items : [];
    const totalItems = rawItems.reduce((acc, i) => acc + (Number(i?.quantity) || 0), 0);
    if (rawItems.length === 0 || rawItems.length > MAX_ORDER_LINES || totalItems > MAX_TOTAL_ITEMS) {
      return res.status(400).json({
        error:
          rawItems.length === 0
            ? 'Carrinho vazio.'
            : `Pedido com itens demais (máximo de ${MAX_TOTAL_ITEMS} unidades).`,
        code: 'invalid',
      });
    }
    const isCash = rawBody?.paymentMethod === 'cash';
    const limits = [
      [`place-order:ip:${ip}`, 20],
      [`place-order:wa:${whatsapp.digits}`, 8],
      ...(isCash
        ? [
            [`place-order-cash:ip:${ip}`, 8],
            [`place-order-cash:wa:${whatsapp.digits}`, 4],
          ]
        : []),
    ];
    for (const [key, limit] of limits) {
      const rl = await checkRateLimit(db, key, { limit, windowMs: HOUR_MS });
      if (!rl.ok) return rateLimited(res);
    }

    // Libera reservas vencidas antes de conferir o estoque (no máximo 1x/30s
    // por instância; o endpoint sweep-expired cobre o restante).
    if (Date.now() - lastSweepAt > 30 * 1000) {
      lastSweepAt = Date.now();
      await sweepExpired(db).catch(() => {});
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

    try {
      if (!HANDLE) throw new Error('sem_handle');
      const url = await createCheckoutLink(order, origin);
      await db.collection('orders').doc(order.id).update({ checkoutUrl: url });
      order = { ...order, checkoutUrl: url };

      // Notifica imediatamente que um novo pedido Pix/Cartão foi gerado (e-mail + push exclusivo do admin)
      const deps = makeDeps();
      await Promise.all([
        (async () => {
          if (await deps.claim(order.id, 'created_email').catch(() => false)) {
            const mailRes = await deps.sendEmail(order).catch((err) => {
              console.error('place-order email criado erro:', err);
              return { ok: false };
            });
            if (!mailRes?.ok) {
              await deps.release(order.id, 'created_email').catch(() => {});
              console.error('place-order email criado falhou');
            }
          }
        })(),
        (async () => {
          if (await deps.claim(order.id, 'created_admin_push').catch(() => false)) {
            const pushRes = await sendAdminNewOrderPush(order, { event: 'created' }).catch((err) => {
              console.error('place-order admin push criado erro:', err);
              return { ok: false };
            });
            if (!pushRes?.ok) {
              await deps.release(order.id, 'created_admin_push').catch(() => {});
            }
          }
        })(),
      ]);
    } catch (err) {
      console.error('link de pagamento', err instanceof Error ? err.message : err);
      await releaseOrder(db, order.id, 'link_failed').catch((e) =>
        console.error('devolver estoque', e)
      );
      return res.status(502).json({
        error: 'Não foi possível gerar o pagamento. Tente novamente.',
        code: 'payment_link',
      });
    }
    if (!isReplay) await notifyLowStock(db, order);
    return res.status(200).json({ order: publicOrder(order) });
  } catch (err) {
    console.error('place-order', err);
    return res.status(500).json({ error: 'Erro ao registrar o pedido. Tente novamente.' });
  }
}
