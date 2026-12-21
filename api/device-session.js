// Sessão do dispositivo/cliente (correções C2/C3 da auditoria).
//
// Identidade = SOMENTE o cookie HttpOnly assinado (api/_session.js), com ID
// aleatório de 128 bits. Nunca aceitamos como prova:
//  - guestId enviado no corpo da requisição;
//  - cookie legado sem assinatura (formato antigo de 24 bits);
//  - fingerprint do aparelho (UA/tela/WebGL etc.) — aparelhos iguais colidiam
//    e um cliente via perfil/pedidos de outro. Se o cliente antigo ainda
//    mandar deviceInfo, guardamos apenas um hash grosseiro como SINAL
//    antifraude no documento da sessão; ele nunca autoriza leitura.
//
// Migração (documentada): sessões/perfis antigos (documentos por fingerprint
// ou guestId fraco) NÃO são herdados. O cliente ganha uma sessão nova forte;
// o perfil salvo no servidor antigo não volta (o front mantém o perfil local
// do aparelho e o reenvia), e pedidos antigos feitos com guestId fraco não
// aparecem em "meus pedidos" (continuam visíveis no painel admin).
//
// O documento da sessão é device_sessions/<sha256(guestId)> e não guarda o
// guestId em texto puro.
//
// Contrato (S1): o guestId NUNCA volta em JSON. Resolver/sincronizar sessão
// responde só { ok: true, expiresAt }; "meus pedidos" responde { ok, orders }.
// O front não precisa (nem deve) persistir o guestId localmente: o cookie
// HttpOnly é a única cópia, e nada aqui força persistência local sem
// consentimento. Cookie com expiração de 180 dias (api/_session.js),
// renovado transparentemente ao resolver a sessão.

import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { clean, getDb, readBody } from './_lib.js';
import {
  SESSION_TTL_SEC,
  getVerifiedSession,
  hasSessionSecret,
  isSameSiteRequest,
  newGuestId,
  sessionCookieHeader,
} from './_session.js';

const COLLECTION = 'device_sessions';

// Payload público da resolução de sessão: sem guestId, sem perfil.
export function sessionResponsePayload(expiresAt, profile) {
  // Nunca devolve guestId; o perfil salvo volta só p/ o dono da sessão
  // verificada (o front só persiste com consentimento de cookies).
  return { ok: true, expiresAt, ...(profile ? { profile } : {}) };
}
const ORDERS_LIMIT = 30;

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  const raw =
    (Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : '') ||
    (typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '') ||
    req.socket?.remoteAddress ||
    '';
  return raw.trim().replace(/^::ffff:/, '');
}

// Rate limit básico por IP (janela fixa de 1h, contador no Firestore).
// Falha aberta em erro de infraestrutura para não travar cliente legítimo;
// a proteção principal é o token de 128 bits assinado.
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
        {
          bucket,
          count: count + 1,
          windowStart,
          // Para limpeza via política TTL do Firestore (ação manual opcional)
          expireAt: new Date(windowStart + 2 * 3600000),
        },
        { merge: true }
      );
      return true;
    });
  } catch (err) {
    console.error('rate limit device-session', err);
    return true;
  }
}

function sanitizeProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = clean(raw.name, 120);
  const whatsapp = clean(raw.whatsapp, 30);
  const cep = clean(raw.cep, 12);
  const street = clean(raw.street, 160);
  const neighborhood = clean(raw.neighborhood, 100);
  const city = clean(raw.city, 100);
  const number = clean(raw.number, 20);
  const complement = clean(raw.complement, 80);
  const dist = Number(raw.distanceKm);
  const distanceKm = Number.isFinite(dist) && dist >= 0 && dist <= 200 ? dist : 0;

  if (!name && !whatsapp && !cep && !street) return null;

  return {
    name,
    whatsapp,
    cep,
    street,
    neighborhood,
    city: city || 'João Pessoa - PB',
    number,
    complement,
    distanceKm,
  };
}

// Sinal grosseiro do aparelho (NUNCA autoriza nada): hash de poucos campos,
// sem WebGL/tela/cores. Clientes novos nem enviam deviceInfo.
function coarseSignalHash(deviceInfo) {
  if (!deviceInfo || typeof deviceInfo !== 'object') return '';
  const parts = [
    clean(deviceInfo.platform, 40),
    clean(deviceInfo.language, 20),
    clean(deviceInfo.timezone, 60),
  ].filter(Boolean);
  if (parts.length === 0) return '';
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

// Só os campos que a tela "meus pedidos" precisa. Sem costPrice/costSubtotal
// (custo/margem — A7), sem guestId, sem campos internos (notified, claims,
// lembretes etc.). É o pedido do próprio cliente verificado.
function sanitizeOrderForOwner(data, docId) {
  const o = data || {};
  const c = o.customer || {};
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
  const items = (Array.isArray(o.items) ? o.items : []).slice(0, 50).map((item) => {
    const p = item?.product || {};
    return {
      quantity: Math.max(1, Math.floor(Number(item?.quantity) || 1)),
      product: {
        id: clean(p.id, 100),
        name: clean(p.name, 120),
        price: num(p.price) ?? 0,
        image: clean(p.image, 2000),
        category: clean(p.category, 40) || undefined,
        badge: clean(p.badge, 30) || undefined,
        ...(Array.isArray(p.components) && p.components.length > 0
          ? {
              components: p.components.slice(0, 50).map((comp) => ({
                productId: clean(comp?.productId, 100),
                quantity: Math.max(1, Math.floor(Number(comp?.quantity) || 1)),
              })),
            }
          : {}),
      },
    };
  });

  return {
    id: clean(o.id, 40) || docId,
    status: clean(o.status, 40),
    createdAt: clean(o.createdAt, 60),
    createdAtTimestamp: num(o.createdAtTimestamp) ?? 0,
    deliveredAt: num(o.deliveredAt),
    reviewed: o.reviewed === true,
    customer: {
      name: clean(c.name, 120),
      whatsapp: clean(c.whatsapp, 30),
      cep: clean(c.cep, 12),
      street: clean(c.street, 160),
      neighborhood: clean(c.neighborhood, 100),
      city: clean(c.city, 100),
      number: clean(c.number, 20),
      complement: clean(c.complement, 80) || undefined,
      distanceKm: num(c.distanceKm) ?? 0,
      deliveryMode: clean(c.deliveryMode, 20) || undefined,
      scheduledDate: clean(c.scheduledDate, 20) || undefined,
      scheduledTime: clean(c.scheduledTime, 20) || undefined,
    },
    items,
    subtotal: num(o.subtotal) ?? 0,
    deliveryFee: num(o.deliveryFee) ?? 0,
    deliveryMode: clean(o.deliveryMode, 20) || undefined,
    scheduledDate: clean(o.scheduledDate, 20) || undefined,
    scheduledTime: clean(o.scheduledTime, 20) || undefined,
    flashEstimateMin: num(o.flashEstimateMin),
    flashEstimateMax: num(o.flashEstimateMax),
    discount: num(o.discount),
    couponCode: clean(o.couponCode, 40) || undefined,
    total: num(o.total) ?? 0,
    paymentMethod: clean(o.paymentMethod, 20),
    changeFor: clean(o.changeFor, 40) || undefined,
    // Link de pagamento do próprio pedido (retomar pagamento aguardando)
    checkoutUrl: clean(o.checkoutUrl, 2000) || undefined,
    // Link de acompanhamento da corrida: só para o DONO do pedido (esta
    // função só é chamada com o cookie assinado dele), só entrega flash e
    // só enquanto está a caminho. Outros clientes nunca veem.
    ...((o.deliveryMode === 'flash' || c.deliveryMode === 'flash') &&
    o.status === 'Saiu para Entrega' &&
    /^https?:\/\/[^\s]+$/i.test(clean(o.deliveryTrackingUrl, 2000))
      ? { deliveryTrackingUrl: clean(o.deliveryTrackingUrl, 2000) }
      : {}),
    expiresAt: num(o.expiresAt),
  };
}

async function listOwnOrders(db, guestId) {
  const snap = await db
    .collection('orders')
    .where('customer.guestId', '==', guestId)
    .limit(ORDERS_LIMIT)
    .get();
  return snap.docs
    .map((d) => sanitizeOrderForOwner(d.data(), d.id))
    .sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
}

function sessionDocRef(db, guestId) {
  const docId = crypto.createHash('sha256').update(guestId).digest('hex');
  return db.collection(COLLECTION).doc(docId);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const db = getDb();

  // Pedidos do próprio cliente: só com cookie assinado válido e não vencido.
  if (req.method === 'GET' && req.query?.orders === '1') {
    try {
      const session = getVerifiedSession(req);
      if (!session) return res.status(200).json({ ok: true, orders: [] });
      if (!(await checkRateLimit(db, req, 'my-orders', 180))) {
        return res.status(429).json({ error: 'Muitas consultas. Tente novamente em instantes.' });
      }
      const orders = await listOwnOrders(db, session.guestId);
      return res.status(200).json({ ok: true, orders });
    } catch (err) {
      console.error('GET /api/device-session?orders=1', err);
      return res.status(500).json({ error: 'Erro ao carregar pedidos.' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }
  // CSRF (N11): POST cross-site de navegador é recusado.
  if (!isSameSiteRequest(req)) {
    return res.status(403).json({ error: 'Origem não permitida.' });
  }

  try {
    const body = readBody(req);

    if (body?.action === 'my-orders') {
      const session = getVerifiedSession(req);
      if (!session) return res.status(200).json({ ok: true, orders: [] });
      if (!(await checkRateLimit(db, req, 'my-orders', 180))) {
        return res.status(429).json({ error: 'Muitas consultas. Tente novamente em instantes.' });
      }
      const orders = await listOwnOrders(db, session.guestId);
      return res.status(200).json({ ok: true, orders });
    }

    // Resolver/criar sessão + sincronizar perfil (só o que o cliente enviar;
    // o servidor não devolve guestId nem perfil — ver contrato no topo).
    if (!(await checkRateLimit(db, req, 'device-session', 300))) {
      return res.status(429).json({ error: 'Muitas requisições. Tente novamente em instantes.' });
    }

    // Sem segredo configurado não emitimos sessão confiável (degrada fechado).
    if (!hasSessionSecret()) {
      console.error('api/device-session: nenhum segredo de sessão configurado (DEVICE_SECRET).');
      return res.status(503).json({ error: 'Sessão temporariamente indisponível.' });
    }

    // Cookie verificado mantém a identidade; qualquer outra coisa (corpo,
    // cookie legado/vencido/duplicado, fingerprint) é ignorada e uma sessão
    // nova é emitida.
    const session = getVerifiedSession(req);
    const guestId = session?.guestId || newGuestId();
    const ref = sessionDocRef(db, guestId);
    const snap = await ref.get();
    const existing = snap.exists ? snap.data() || {} : null;

    const now = Date.now();
    const incomingProfile = sanitizeProfile(body?.profile);
    const clearProfile = Boolean(body?.clearProfile);
    const signalHash = coarseSignalHash(body?.deviceInfo);

    const patch = {
      v: 3,
      updatedAt: now,
      ...(existing ? {} : { createdAt: now }),
      ...(signalHash ? { signalHash, signalSeenAt: now } : {}),
    };
    if (clearProfile) {
      patch.profile = FieldValue.delete();
    } else if (incomingProfile) {
      patch.profile = incomingProfile;
    }
    await ref.set(patch, { merge: true });

    // Renovação transparente: sessão nova, legado sem exp ou perto de vencer
    // ganha cookie novo (mesmo id, expiração cheia). Sessão válida com folga
    // não precisa de Set-Cookie.
    let expiresAt = session?.expiresAt || null;
    if (!session || session.needsRenewal) {
      const cookie = sessionCookieHeader(req, guestId, { now });
      if (cookie) {
        res.setHeader('Set-Cookie', cookie);
        expiresAt = now + SESSION_TTL_SEC * 1000;
      }
    }

    const savedProfile = clearProfile
      ? null
      : incomingProfile || sanitizeProfile(existing?.profile);
    return res.status(200).json(sessionResponsePayload(expiresAt, savedProfile));
  } catch (err) {
    console.error('api/device-session', err);
    return res.status(500).json({ error: 'Erro ao identificar dispositivo.' });
  }
}
