import crypto from 'node:crypto';
import { getDb, readBody, clean, isOrderId, verifyAdmin } from './_lib.js';
import {
  sendOrderStatusPush,
  sendRestockPush,
  sendProductHighlightPush,
  sendLowStockPush,
  sendPromoPush,
  sendReviewReminderPushes,
} from './_push.js';

const ALLOWED_STATUSES = new Set([
  'Pedido Recebido',
  'Separado para Entrega',
  'Saiu para Entrega',
  'Pronto para Retirada',
  'Entregue',
  'Cancelado',
]);

function normalizeSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth) {
    return null;
  }
  return {
    endpoint: sub.endpoint,
    keys: {
      p256dh: String(sub.keys.p256dh),
      auth: String(sub.keys.auth),
    },
  };
}

function subscriptionDocId(endpoint) {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}

// Chamadas automáticas (agendador) usam "Authorization: Bearer <CRON_SECRET>"
function isCronAuthorized(req) {
  const secret = (process.env.CRON_SECRET || '').trim();
  const header = req.headers.authorization;
  if (!secret || typeof header !== 'string') return false;
  const received = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${secret}`);
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });

  try {
    const body = readBody(req);
    const action = clean(body.action, 24);

    // 1. Cliente salva/atualiza a assinatura push do aparelho (merge para não apagar flag isAdmin caso seja o aparelho do admin)
    if (action === 'subscribe') {
      const guestId = clean(body.guestId, 40);
      const subscription = normalizeSubscription(body.subscription);
      if (!guestId || !subscription) {
        return res.status(400).json({ error: 'Assinatura push inválida.' });
      }

      const docId = subscriptionDocId(subscription.endpoint);
      await getDb()
        .collection('push_subscriptions')
        .doc(docId)
        .set(
          {
            guestId,
            subscription,
            updatedAt: Date.now(),
          },
          { merge: true }
        );

      return res.status(200).json({ ok: true });
    }

    // 2. Administrador salva/atualiza sua assinatura push exclusiva para receber novos pedidos e feedbacks
    if (action === 'subscribe-admin') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const subscription = normalizeSubscription(body.subscription);
      if (!subscription) {
        return res.status(400).json({ error: 'Assinatura push inválida.' });
      }

      const guestId = clean(body.guestId, 40);
      const docId = subscriptionDocId(subscription.endpoint);
      const now = Date.now();
      await getDb()
        .collection('push_subscriptions')
        .doc(docId)
        .set(
          {
            ...(guestId ? { guestId } : {}),
            isAdmin: true,
            subscription,
            adminUpdatedAt: now,
            updatedAt: now,
          },
          { merge: true }
        );

      return res.status(200).json({ ok: true });
    }

    // 3. Administrador remove flag de admin push ao sair do painel
    if (action === 'unsubscribe-admin') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
      if (!endpoint) {
        return res.status(400).json({ error: 'Endpoint inválido.' });
      }

      const docId = subscriptionDocId(endpoint);
      await getDb()
        .collection('push_subscriptions')
        .doc(docId)
        .set({ isAdmin: false, updatedAt: Date.now() }, { merge: true });

      return res.status(200).json({ ok: true });
    }

    // 4. Admin dispara notificação push ao atualizar status do pedido do cliente
    if (action === 'notify-status') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const orderId = clean(body.orderId, 40);
      const status = clean(body.status, 40);
      if (!isOrderId(orderId) || !ALLOWED_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Pedido ou status inválido.' });
      }

      const result = await sendOrderStatusPush(orderId, status);
      return res.status(200).json(result);
    }

    // 5. Admin avisa os clientes sobre os sabores que chegaram
    if (action === 'notify-restock') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const flavors = Array.isArray(body.flavors)
        ? body.flavors.map((f) => clean(f, 80)).filter(Boolean).slice(0, 30)
        : [];
      if (flavors.length === 0) return res.status(400).json({ error: 'Nenhum sabor informado.' });

      return res.status(200).json(await sendRestockPush(flavors));
    }

    // 5b. Admin cadastrou sabor novo ou marcou produto existente como disponível para venda
    if (action === 'notify-product') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const name = clean(body.name, 80);
      const kind = body.kind === 'new' ? 'new' : body.kind === 'available' ? 'available' : '';
      if (!name || !kind) {
        return res.status(400).json({ error: 'Dados do produto inválidos.' });
      }

      return res.status(200).json(
        await sendProductHighlightPush({
          name,
          kind,
          isCombo: body.isCombo === true,
        })
      );
    }

    // 6. Avisa os clientes que restam poucas unidades dos sabores que o admin reduziu do estoque
    if (action === 'check-low-stock') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const productIds = Array.isArray(body.productIds)
        ? body.productIds.map((id) => clean(id, 100)).filter(Boolean).slice(0, 30)
        : [];
      return res.status(200).json(await sendLowStockPush({ productIds }));
    }

    // 7. Promoção aleatória ("Venha pedir o seu dindin conosco"), disparada pelo agendador
    if (action === 'promo') {
      if (!(process.env.CRON_SECRET || '').trim()) {
        return res.status(503).json({ error: 'CRON_SECRET não configurado na Vercel.' });
      }
      if (!isCronAuthorized(req)) return res.status(403).json({ error: 'Acesso negado.' });
      return res.status(200).json(await sendPromoPush({ force: body.force === true }));
    }

    // 8. Lembretes aleatórios e insistentes para avaliar pedidos entregues ainda não avaliados
    if (action === 'review-reminders') {
      if (!(process.env.CRON_SECRET || '').trim()) {
        return res.status(503).json({ error: 'CRON_SECRET não configurado na Vercel.' });
      }
      if (!isCronAuthorized(req)) return res.status(403).json({ error: 'Acesso negado.' });
      return res.status(200).json(await sendReviewReminderPushes({ force: body.force === true }));
    }

    return res.status(400).json({ error: 'Ação inválida.' });
  } catch (err) {
    console.error('api/push', err);
    return res.status(500).json({ error: 'Erro interno nas notificações push.' });
  }
}
