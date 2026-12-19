import { getDb, makeDeps, readBody } from './_lib.js';
import { processOrder } from './_notify.js';
import { sendAdminNewOrderPush, sendLowStockPush } from './_push.js';
import { calculateShippingOnServer, validateScheduledWindow } from './_shipping.js';
import {
  OrderError,
  computeCouponDiscountCents,
  couponCustomerUsageKeys,
  normalizeCouponCode,
  placeOrder,
  releaseOrder,
  sweepExpired,
} from './_stock.js';

const HANDLE = (process.env.INFINITEPAY_HANDLE || process.env.VITE_INFINITEPAY_HANDLE || '')
  .replace(/^\$/, '')
  .trim();

async function createCheckoutLink(order, origin) {
  const totalCents = Math.max(1, Math.round(Number(order.total || 0) * 100));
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
      price: Math.max(1, Math.round(i.product.price * 100)),
      quantity: i.quantity,
    }));
    const feeCents = Math.round(order.deliveryFee * 100);
    if (feeCents > 0) {
      const desc = `Entrega (${order.customer.distanceKm} km)`;
      items.push({ name: desc, description: desc, price: feeCents, quantity: 1 });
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

// A cada compra: avisa apenas OUTROS clientes que restam poucas unidades dos sabores pedidos (exclui o próprio comprador)
async function notifyLowStock(order) {
  const productIds = (Array.isArray(order?.items) ? order.items : []).flatMap((line) => {
    const p = line?.product;
    if (!p) return [];
    if (Array.isArray(p.components) && p.components.length > 0) {
      return p.components.map((c) => c?.productId).filter(Boolean);
    }
    return p.id ? [p.id] : [];
  });
  await sendLowStockPush({
    productIds,
    excludeGuestId: order?.customer?.guestId || '',
  }).catch((err) => console.error('place-order poucas unidades', err));
}

// Cria o pedido, debita o estoque e (Pix/cartão) gera o link de pagamento. Tudo no servidor.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const db = getDb();
    const rawBody = readBody(req);

    // Validação prévia de cupom de desconto no carrinho
    if (rawBody?.action === 'validate-coupon') {
      const code = normalizeCouponCode(rawBody.code);
      if (!code) return res.status(400).json({ error: 'Informe um código de cupom.' });
      const snap = await db.collection('coupons').doc(code).get();
      if (!snap.exists) return res.status(404).json({ error: 'Cupom não encontrado.' });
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
            guestId: rawBody.guestId,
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
          return res.status(400).json({ error: err.message, code: err.code });
        }
        throw err;
      }
    }

    // Cálculo de frete oficial no servidor (Google Maps TWO_WHEELER/DRIVE + trânsito + cache)
    if (rawBody?.action === 'calculate-shipping') {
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
          ship?.error === 'cep_not_found' || ship?.error === 'invalid_cep' || ship?.error === 'missing_number'
            ? 400
            : 503;
        return res.status(status).json({
          error: ship?.message || 'Não foi possível calcular o frete agora.',
          code: ship?.error || 'shipping_error',
        });
      }
      return res.status(200).json({
        ok: true,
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

    await sweepExpired(db).catch(() => {}); // libera reservas vencidas antes de conferir o estoque

    // Conferência de frete e modalidade no servidor (Flash moto, Agendada noite ou Retirada)
    let orderPayload = rawBody;
    const rawMode = rawBody?.deliveryMode || rawBody?.customer?.deliveryMode;
    const isPickup = Boolean(rawBody?.pickup || rawBody?.customer?.pickup || rawMode === 'pickup');
    const deliveryMode = isPickup ? 'pickup' : rawMode === 'scheduled' ? 'scheduled' : 'flash';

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

      if (rawBody?.customer?.cep) {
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
            deliveryMode,
            distanceKm: ship.distanceKm,
            ...(orderPayload.scheduledDate ? { scheduledDate: orderPayload.scheduledDate } : {}),
            ...(orderPayload.scheduledTime ? { scheduledTime: orderPayload.scheduledTime } : {}),
            ...(ship.street && !rawBody.customer.street ? { street: ship.street } : {}),
            ...(ship.neighborhood && !rawBody.customer.neighborhood ? { neighborhood: ship.neighborhood } : {}),
            ...(ship.city && !rawBody.customer.city ? { city: ship.city } : {}),
          },
        };
      }
    } else {
      orderPayload = {
        ...orderPayload,
        deliveryMode: 'pickup',
        customer: {
          ...orderPayload.customer,
          deliveryMode: 'pickup',
        },
      };
    }

    let order;
    try {
      order = await placeOrder(db, orderPayload);
    } catch (err) {
      if (err instanceof OrderError) {
        const status = err.code === 'invalid' ? 400 : 409;
        return res.status(status).json({ error: err.message, code: err.code });
      }
      throw err;
    }

    if (order.paymentMethod === 'cash') {
      // Dispara imediatamente no servidor (não depende de o cliente continuar na página)
      const notifyRes = await processOrder(makeDeps(), order.id).catch((err) => {
        console.error('place-order notify cash', err);
        return null;
      });
      if (notifyRes?.failed?.length) {
        console.error('place-order notify cash falhou:', notifyRes.failed);
      }
      await notifyLowStock(order);
      return res.status(200).json({ order });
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
              console.error('place-order email criado falhou:', mailRes);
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
    await notifyLowStock(order);
    return res.status(200).json({ order });
  } catch (err) {
    console.error('place-order', err);
    return res.status(500).json({ error: 'Erro ao registrar o pedido. Tente novamente.' });
  }
}
