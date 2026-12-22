import crypto from 'node:crypto';
import { getDb, readBody, clean, isOrderId, verifyAdmin } from './_lib.js';
import { getVerifiedGuestId, isSameSiteRequest } from './_session.js';
import {
  isAllowedPushEndpoint,
  sendOrderStatusPush,
  sendRestockPush,
  sendProductHighlightPush,
  sendLowStockPush,
  sendPromoPush,
  sendReviewReminderPushes,
} from './_push.js';

// Correção A9: assinatura push só é vinculada ao guestId VERIFICADO do cookie
// assinado (guestId do corpo é ignorado), o endpoint precisa ser https de um
// serviço de push conhecido e há limite de assinaturas por sessão.

const ALLOWED_STATUSES = new Set([
  'Pedido Recebido',
  'Separado para Entrega',
  'Saiu para Entrega',
  'Pronto para Retirada',
  'Entregue',
  'Cancelado',
]);

const MAX_SUBSCRIPTIONS_PER_GUEST = 5;
// Teto global de assinaturas: sessões descartáveis × 5 endpoints não podem
// expulsar clientes reais do broadcast nem virar custo sem fim (S7).
const MAX_TOTAL_SUBSCRIPTIONS = 10000;

function normalizeSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth) {
    return null;
  }
  const endpoint = sub.endpoint.trim();
  if (!isAllowedPushEndpoint(endpoint)) return null;
  const p256dh = String(sub.keys.p256dh);
  const auth = String(sub.keys.auth);
  // Chaves Web Push são base64url curtas; qualquer coisa fora disso é lixo/abuso.
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{10,100}$/.test(auth)) {
    return null;
  }
  return { endpoint, keys: { p256dh, auth } };
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  const raw =
    (Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : '') ||
    (typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '') ||
    req.socket?.remoteAddress ||
    '';
  return raw.trim().replace(/^::ffff:/, '');
}

// Rate limit básico por IP (janela fixa de 1h). Falha aberta em erro interno.
async function checkRateLimit(db, req, bucket, limitPerHour) {
  const ip = getClientIp(req) || 'sem-ip';
  const windowStart = Math.floor(Date.now() / 3600000) * 3600000;
  const docId = crypto
    .createHash('sha256')
    .update(`${bucket}:${ip}:${windowStart}`)
    .digest('hex');
  const ref = db.collection('rate_limits').doc(docId);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const count = Number(snap.data()?.count || 0);
      if (count >= limitPerHour) return false;
      tx.set(
        ref,
        { bucket, count: count + 1, windowStart, expireAt: new Date(windowStart + 2 * 3600000) },
        { merge: true }
      );
      return true;
    });
  } catch (err) {
    console.error('rate limit push', err);
    return true;
  }
}

// Decisão pura/testável sobre gravar uma assinatura num endpoint que pode
// já ter dono (S7): endpoint alheio NÃO é rebindado nem tem chaves
// sobrescritas; subscribe comum nunca mantém isAdmin anterior; subscribe
// admin (token Firebase verificado) pode assumir o próprio aparelho mesmo
// após rotação de sessão.
export function decideSubscriptionSave(existing, { guestId = '', isAdmin = false } = {}) {
  if (!existing) return { ok: true };
  const owner = typeof existing.guestId === 'string' ? existing.guestId : '';
  if (isAdmin) return { ok: true };
  if (existing.isAdmin === true && owner !== guestId) {
    return { ok: false, reason: 'endpoint_owned' };
  }
  if (owner && guestId && owner !== guestId) {
    return { ok: false, reason: 'endpoint_owned' };
  }
  return { ok: true };
}

// Salva a assinatura respeitando teto por sessão, teto global e dono do
// endpoint (transação: leitura e escrita do mesmo doc são atômicas).
async function saveSubscription(db, { guestId, subscription, isAdmin = false }) {
  const col = db.collection('push_subscriptions');
  const docId = subscriptionDocId(subscription.endpoint);
  const ref = col.doc(docId);
  const now = Date.now();

  const existingSnap = await ref.get();
  const existing = existingSnap.exists ? existingSnap.data() || {} : null;
  const decision = decideSubscriptionSave(existing, { guestId, isAdmin });
  if (!decision.ok) return decision;

  if (!existing) {
    // Só assinatura nova conta para o teto global (atualização sempre passa).
    try {
      const countSnap = await col.count().get();
      if (Number(countSnap.data()?.count || 0) >= MAX_TOTAL_SUBSCRIPTIONS) {
        return { ok: false, reason: 'global_cap' };
      }
    } catch {
      // Sem contagem, não bloqueia cliente legítimo; os demais tetos valem.
    }
  }

  if (guestId) {
    const own = await col.where('guestId', '==', guestId).get();
    const others = own.docs
      .filter((d) => d.id !== docId)
      .sort((a, b) => Number(a.data()?.updatedAt || 0) - Number(b.data()?.updatedAt || 0));
    const excess = others.length - (MAX_SUBSCRIPTIONS_PER_GUEST - 1);
    if (excess > 0) {
      await Promise.all(others.slice(0, excess).map((d) => d.ref.delete().catch(() => {})));
    }
  }

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? snap.data() || {} : null;
    const recheck = decideSubscriptionSave(current, { guestId, isAdmin });
    if (!recheck.ok) return recheck;
    tx.set(
      ref,
      {
        ...(guestId ? { guestId } : current?.guestId ? { guestId: current.guestId } : {}),
        // Subscribe comum limpa isAdmin; só subscribe-admin marca.
        isAdmin: isAdmin === true,
        ...(isAdmin ? { adminUpdatedAt: now } : {}),
        subscription,
        updatedAt: now,
        ...(current ? {} : { createdAt: now }),
      },
      { merge: true }
    );
    return { ok: true };
  });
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
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  // CSRF (N11): POST de navegador cross-site é recusado; cron/admin usam
  // Authorization e não mandam Origin cross-site.
  if (!isSameSiteRequest(req)) {
    return res.status(403).json({ error: 'Origem não permitida.' });
  }

  try {
    const body = readBody(req);
    const action = clean(body.action, 24);

    // 1. Cliente salva/atualiza a assinatura push do aparelho. O vínculo é com
    // a sessão verificada do cookie — guestId do corpo é ignorado (A9).
    if (action === 'subscribe') {
      const guestId = getVerifiedGuestId(req);
      if (!guestId) {
        return res
          .status(401)
          .json({ error: 'Sessão não identificada. Recarregue a página e tente novamente.' });
      }
      const subscription = normalizeSubscription(body.subscription);
      if (!subscription) {
        return res.status(400).json({ error: 'Assinatura push inválida.' });
      }
      const db = getDb();
      if (!(await checkRateLimit(db, req, 'push-subscribe', 30))) {
        return res.status(429).json({ error: 'Muitas requisições. Tente novamente em instantes.' });
      }
      const saved = await saveSubscription(db, { guestId, subscription });
      if (!saved.ok) {
        // Genérico de propósito: não revela se o endpoint tem dono.
        return res.status(409).json({ error: 'Não foi possível salvar a assinatura.' });
      }
      return res.status(200).json({ ok: true });
    }

    // 1b. Cliente desligou as notificações no menu: apaga a própria
    // assinatura (sessão verificada; só apaga se for dela).
    if (action === 'unsubscribe') {
      const guestId = getVerifiedGuestId(req);
      if (!guestId) {
        return res
          .status(401)
          .json({ error: 'Sessão não identificada. Recarregue a página e tente novamente.' });
      }
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
      if (!isAllowedPushEndpoint(endpoint)) {
        return res.status(400).json({ error: 'Endpoint inválido.' });
      }
      const ref = getDb().collection('push_subscriptions').doc(subscriptionDocId(endpoint));
      const snap = await ref.get();
      if (snap.exists && (snap.data() || {}).guestId === guestId) {
        await ref.delete();
      }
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

      const db = getDb();
      if (!(await checkRateLimit(db, req, 'push-subscribe-admin', 30))) {
        return res.status(429).json({ error: 'Muitas requisições. Tente novamente em instantes.' });
      }
      // guestId só do cookie verificado (corpo é ignorado também aqui)
      const guestId = getVerifiedGuestId(req);
      const saved = await saveSubscription(db, { guestId, subscription, isAdmin: true });
      if (!saved.ok) {
        return res.status(409).json({ error: 'Não foi possível salvar a assinatura.' });
      }
      return res.status(200).json({ ok: true });
    }

    // 3. Administrador remove flag de admin push ao sair do painel
    if (action === 'unsubscribe-admin') {
      const isAdmin = await verifyAdmin(req.headers.authorization);
      if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
      if (!isAllowedPushEndpoint(endpoint)) {
        return res.status(400).json({ error: 'Endpoint inválido.' });
      }

      const docId = subscriptionDocId(endpoint);
      const ref = getDb().collection('push_subscriptions').doc(docId);
      const snap = await ref.get();
      if (snap.exists) {
        await ref.set({ isAdmin: false, updatedAt: Date.now() }, { merge: true });
      }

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
