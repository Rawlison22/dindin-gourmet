import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { clean, getDb, readBody } from './_lib.js';

const COLLECTION = 'device_sessions';
const COOKIE_NAME = 'dindin_device_gid';
const GUEST_ID_RE = /^CLI-[A-Z0-9]{4,16}$/;
const ONE_YEAR_SEC = 60 * 60 * 24 * 365;

function getHmacSecret() {
  return (
    process.env.DEVICE_SECRET ||
    process.env.VAPID_PRIVATE_KEY ||
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    'dindin-gourmet-device-secret'
  );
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

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function hmacKey(input) {
  return crypto.createHmac('sha256', getHmacSecret()).update(input).digest('hex');
}

function computeDeviceKeys(req, deviceInfo) {
  const ip = getClientIp(req);
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].trim() : '';
  const platform = clean(deviceInfo?.platform, 40);
  const screen = clean(deviceInfo?.screen, 30);
  const pixelRatio = clean(String(deviceInfo?.pixelRatio ?? ''), 12);
  const colorDepth = clean(String(deviceInfo?.colorDepth ?? ''), 12);
  const timezone = clean(deviceInfo?.timezone, 60);
  const language = clean(deviceInfo?.language, 20);
  const cores = clean(String(deviceInfo?.cores ?? ''), 12);
  const touchPoints = clean(String(deviceInfo?.touchPoints ?? ''), 12);
  const webgl = clean(deviceInfo?.webgl, 160);

  const deviceBase = [
    ua,
    platform,
    screen,
    pixelRatio,
    colorDepth,
    timezone,
    language,
    cores,
    touchPoints,
    webgl,
  ].join('|');

  // Prioriza o dispositivo em si (independente de Wi-Fi ou Dados Móveis)
  const deviceOnlyKey = hmacKey(`dev:${deviceBase}`);
  const deviceIpKey = ip ? hmacKey(`ip:${ip}|${deviceBase}`) : null;
  return { deviceOnlyKey, deviceIpKey };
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

function generateGuestId() {
  return `CLI-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export default async function handler(req, res) {
  const db = getDb();

  if (req.method === 'GET' && req.query?.orders === '1') {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const cookieGuestId = clean(cookies[COOKIE_NAME], 40);
      if (!GUEST_ID_RE.test(cookieGuestId)) {
        return res.status(200).json({ orders: [] });
      }
      const snap = await db
        .collection('orders')
        .where('customer.guestId', '==', cookieGuestId)
        .limit(60)
        .get();
      const orders = snap.docs
        .map((d) => ({ ...d.data(), id: d.data()?.id || d.id }))
        .sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
      return res.status(200).json({ guestId: cookieGuestId, orders });
    } catch (err) {
      console.error('GET /api/device-session?orders=1', err);
      return res.status(500).json({ error: 'Erro ao carregar pedidos.' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const body = readBody(req);

    // Consulta segura dos pedidos do próprio dispositivo (via cookie HttpOnly ou assinatura do dispositivo)
    if (body?.action === 'my-orders') {
      const cookies = parseCookies(req.headers.cookie);
      const cookieGuestId = clean(cookies[COOKIE_NAME], 40);
      let verifiedGuestId = GUEST_ID_RE.test(cookieGuestId) ? cookieGuestId : '';

      if (!verifiedGuestId) {
        const { deviceOnlyKey } = computeDeviceKeys(req, body?.deviceInfo);
        const deviceSnap = await db.collection(COLLECTION).doc(deviceOnlyKey).get();
        const serverGuestId = clean(deviceSnap.data()?.guestId, 40);
        if (GUEST_ID_RE.test(serverGuestId)) {
          verifiedGuestId = serverGuestId;
        }
      }

      if (!verifiedGuestId) {
        return res.status(200).json({ orders: [] });
      }

      const snap = await db
        .collection('orders')
        .where('customer.guestId', '==', verifiedGuestId)
        .limit(60)
        .get();
      const orders = snap.docs
        .map((d) => ({ ...d.data(), id: d.data()?.id || d.id }))
        .sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
      return res.status(200).json({ guestId: verifiedGuestId, orders });
    }

    const { deviceOnlyKey, deviceIpKey } = computeDeviceKeys(req, body?.deviceInfo);
    const deviceRef = db.collection(COLLECTION).doc(deviceOnlyKey);
    const ipRef = deviceIpKey ? db.collection(COLLECTION).doc(deviceIpKey) : null;

    const cookies = parseCookies(req.headers.cookie);
    const bodyGuestId = clean(body?.guestId, 40);
    const cookieGuestId = clean(cookies[COOKIE_NAME], 40);

    const [deviceSnap, ipSnap] = await Promise.all([
      deviceRef.get(),
      ipRef ? ipRef.get() : Promise.resolve(null),
    ]);

    const deviceData = deviceSnap.exists ? deviceSnap.data() || {} : null;
    const ipData = ipSnap?.exists ? ipSnap.data() || {} : null;

    const deviceGuestId = clean(deviceData?.guestId, 40);
    const ipGuestId = clean(ipData?.guestId, 40);

    // Ordem de prioridade focada no dispositivo:
    // 1) ID salvo no aparelho (localStorage / cookie / IndexedDB / CacheStorage)
    // 2) Cookie HttpOnly do navegador
    // 3) Assinatura do dispositivo no servidor (mantém mesmo trocando Wi-Fi <-> Dados Móveis)
    // 4) Fallback por dispositivo + IP
    let resolvedGuestId = '';
    if (GUEST_ID_RE.test(bodyGuestId)) {
      resolvedGuestId = bodyGuestId;
    } else if (GUEST_ID_RE.test(cookieGuestId)) {
      resolvedGuestId = cookieGuestId;
    } else if (GUEST_ID_RE.test(deviceGuestId)) {
      resolvedGuestId = deviceGuestId;
    } else if (GUEST_ID_RE.test(ipGuestId)) {
      resolvedGuestId = ipGuestId;
    } else {
      resolvedGuestId = generateGuestId();
    }

    const now = Date.now();
    const incomingProfile = sanitizeProfile(body?.profile);
    const clearProfile = Boolean(body?.clearProfile);

    const basePatch = {
      guestId: resolvedGuestId,
      updatedAt: now,
    };

    if (clearProfile) {
      basePatch.profile = FieldValue.delete();
    } else if (incomingProfile) {
      basePatch.profile = incomingProfile;
    }

    const writes = [
      deviceRef.set(
        {
          ...basePatch,
          ...(deviceSnap.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      ),
    ];

    if (ipRef) {
      writes.push(
        ipRef.set(
          {
            ...basePatch,
            ...(ipSnap?.exists ? {} : { createdAt: now }),
          },
          { merge: true }
        )
      );
    }

    await Promise.all(writes);

    const proto = req.headers['x-forwarded-proto'];
    const isHttps = proto === 'https' || process.env.VERCEL === '1';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(resolvedGuestId)}; Path=/; Max-Age=${ONE_YEAR_SEC}; SameSite=Lax; HttpOnly${
        isHttps ? '; Secure' : ''
      }`
    );

    const existingProfile = deviceData?.profile || ipData?.profile || null;
    const resolvedProfile = clearProfile
      ? null
      : incomingProfile || (existingProfile ? sanitizeProfile(existingProfile) : null);

    return res.status(200).json({
      guestId: resolvedGuestId,
      profile: resolvedProfile ? { ...resolvedProfile, guestId: resolvedGuestId } : null,
    });
  } catch (err) {
    console.error('api/device-session', err);
    return res.status(500).json({ error: 'Erro ao identificar dispositivo.' });
  }
}
