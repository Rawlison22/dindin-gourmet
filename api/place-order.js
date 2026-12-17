import { getDb, makeDeps, readBody } from './_lib.js';
import { processOrder } from './_notify.js';
<<<<<<< HEAD
import { sendAdminNewOrderPush } from './_push.js';
=======
>>>>>>> 2967f8630890fd4bff7c44dff3b93d64c4c13861
import { OrderError, placeOrder, releaseOrder, sweepExpired } from './_stock.js';

const HANDLE = (process.env.INFINITEPAY_HANDLE || process.env.VITE_INFINITEPAY_HANDLE || '')
  .replace(/^\$/, '')
  .trim();

async function createCheckoutLink(order, origin) {
  const items = order.items.map((i) => ({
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

// Cria o pedido, debita o estoque e (Pix/cartão) gera o link de pagamento. Tudo no servidor.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const db = getDb();
    await sweepExpired(db).catch(() => {}); // libera reservas vencidas antes de conferir o estoque

    let order;
    try {
      order = await placeOrder(db, readBody(req));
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

<<<<<<< HEAD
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
=======
      // Notifica imediatamente que um novo pedido Pix/Cartão foi gerado (aguardando pagamento)
      const deps = makeDeps();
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
>>>>>>> 2967f8630890fd4bff7c44dff3b93d64c4c13861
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
    return res.status(200).json({ order });
  } catch (err) {
    console.error('place-order', err);
    return res.status(500).json({ error: 'Erro ao registrar o pedido. Tente novamente.' });
  }
}
