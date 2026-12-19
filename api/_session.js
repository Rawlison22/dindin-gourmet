// Sessão do cliente (guest) — identidade forte, assinada e COM EXPIRAÇÃO
// (correções C2/C3 + S1/S8 da auditoria).
//
// A identidade do cliente é SOMENTE um token aleatório de 128 bits
// (`CLI-` + 32 hex maiúsculos) guardado em cookie HttpOnly assinado com HMAC.
// Nada mais prova identidade: guestId enviado no corpo da requisição, cookie
// legado sem assinatura (formato antigo de 24 bits) e fingerprint de aparelho
// são ignorados como prova por todos os endpoints. O guestId NÃO é devolvido
// em JSON por nenhum endpoint desta frente: quem prova posse é o cookie.
//
// Formato atual do cookie: `<id>.<hmac hex>.<exp>` — `exp` é o instante de
// expiração em segundos Unix (180 dias) e entra no HMAC, então adulterar a
// expiração invalida a assinatura. A renovação é transparente: ao resolver a
// sessão (api/device-session.js) um cookie válido perto de expirar (ou no
// formato anterior) é reemitido com nova expiração, mantendo o mesmo id
// (pedidos/perfil continuam ligados à mesma sessão).
//
// Formato anterior (`<id>.<hmac>`, sem exp): aceito só durante a janela de
// migração abaixo, para não derrubar as sessões de quem já comprava; depois
// dela é rejeitado como qualquer cookie vencido. Cookie duplicado no header
// (dois valores para o mesmo nome) é ambíguo e sempre rejeitado.
//
// Segredo do HMAC (S8): DEVICE_SECRET com 32+ caracteres é o caminho certo.
// Enquanto o dono não o define, o fallback legado (VAPID_PRIVATE_KEY /
// FIREBASE_SERVICE_ACCOUNT) continua funcionando para NÃO derrubar produção,
// com aviso em log (sem vazar valor). DEVICE_SECRET curto (16–31) não é
// aceito como segredo novo: se houver fallback ele é usado e o log avisa;
// sem fallback, o curto ainda assina (degradar fechado derrubaria a loja) com
// aviso forte. Ação manual: definir DEVICE_SECRET aleatório de 32+ bytes na
// Vercel (invalida as sessões atuais uma única vez) e depois remover o
// fallback deste arquivo.

import crypto from 'node:crypto';

export const GUEST_COOKIE_NAME = 'dindin_device_gid';

// Formato forte: 128 bits em hex maiúsculo. O formato legado (CLI- + 6 hex,
// 24 bits) NÃO casa aqui de propósito.
export const STRONG_GUEST_ID_RE = /^CLI-[0-9A-F]{32}$/;

export const SESSION_TTL_SEC = 60 * 60 * 24 * 180; // 180 dias
const RENEW_WINDOW_SEC = 60 * 60 * 24 * 30; // renova quando faltam < 30 dias
const SIGNATURE_HEX_LEN = 48; // HMAC-SHA256 truncado em 48 hex (192 bits)
const MIN_DEVICE_SECRET_LEN = 32;
const MIN_ANY_SECRET_LEN = 16;
// Janela de migração do cookie sem expiração (formato anterior a S1).
// Depois desta data ele deixa de ser aceito em qualquer endpoint.
export const LEGACY_COOKIE_ACCEPT_UNTIL_MS = Date.UTC(2027, 1, 2); // 2027-02-02

const warned = new Set();
function warnOnce(key, message) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

function secretInfo() {
  const device = (process.env.DEVICE_SECRET || '').trim();
  const fallback = (
    process.env.VAPID_PRIVATE_KEY ||
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    ''
  ).trim();

  if (device.length >= MIN_DEVICE_SECRET_LEN) {
    if (new Set(device).size < 10) {
      warnOnce(
        'device-secret-low-entropy',
        '[session] DEVICE_SECRET tem pouca variedade de caracteres; gere um valor aleatório de 32+ bytes.'
      );
    }
    return { secret: device, source: 'device' };
  }
  if (fallback.length >= MIN_ANY_SECRET_LEN) {
    if (device) {
      warnOnce(
        'device-secret-short',
        `[session] DEVICE_SECRET curto demais (mínimo ${MIN_DEVICE_SECRET_LEN} caracteres) foi ignorado; ` +
          'usando o fallback legado. Defina um DEVICE_SECRET aleatório de 32+ bytes na Vercel.'
      );
    } else {
      warnOnce(
        'device-secret-missing',
        '[session] DEVICE_SECRET não definido; sessões assinadas com fallback legado. ' +
          'Defina DEVICE_SECRET aleatório de 32+ bytes na Vercel (invalida sessões atuais uma vez).'
      );
    }
    return { secret: fallback, source: 'fallback' };
  }
  if (device.length >= MIN_ANY_SECRET_LEN) {
    warnOnce(
      'device-secret-weak-only',
      `[session] DEVICE_SECRET curto demais (mínimo ${MIN_DEVICE_SECRET_LEN} caracteres) e sem fallback; ` +
        'assinando com ele para não derrubar a loja. Troque por um valor aleatório de 32+ bytes.'
    );
    return { secret: device, source: 'weak-device' };
  }
  return { secret: '', source: 'none' };
}

function getSecret() {
  return secretInfo().secret;
}

// Só a origem do segredo (nunca o valor) — para diagnóstico/testes.
export function sessionSecretSource() {
  return secretInfo().source;
}

export function hasSessionSecret() {
  return getSecret() !== '';
}

export function isStrongGuestId(value) {
  return typeof value === 'string' && STRONG_GUEST_ID_RE.test(value);
}

// Novo ID de cliente: 'CLI-' + 32 hex maiúsculos (128 bits de entropia).
export function newGuestId() {
  return `CLI-${crypto.randomBytes(16).toString('hex').toUpperCase()}`;
}

function hmacHex(message) {
  return crypto
    .createHmac('sha256', getSecret())
    .update(message)
    .digest('hex')
    .slice(0, SIGNATURE_HEX_LEN);
}

function timingSafeEqualHex(a, b) {
  const expected = Buffer.from(a, 'utf8');
  const received = Buffer.from(b, 'utf8');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

// Valor assinado para o cookie: `<id>.<hmac>.<expSegundos>`. Retorna '' se o
// id não for forte ou se não houver segredo (nunca emite sessão não confiável).
export function signGuestId(id, { now = Date.now(), expiresAt = null } = {}) {
  if (!isStrongGuestId(id) || !hasSessionSecret()) return '';
  const expSec = Math.floor((expiresAt ?? now + SESSION_TTL_SEC * 1000) / 1000);
  const signature = hmacHex(`dindin-guest-v2:${id}:${expSec}`);
  return `${id}.${signature}.${expSec}`;
}

// Verifica o cookie e devolve { guestId, expiresAt, legacy, needsRenewal }
// ou null. Cookie vencido, adulterado, duplicado ou legado fora da janela de
// migração retorna null.
export function getVerifiedSession(req, { now = Date.now() } = {}) {
  if (!hasSessionSecret()) return null;
  const value = parseCookies(req)[GUEST_COOKIE_NAME];
  if (typeof value !== 'string' || !value) return null;

  const parts = value.split('.');
  const [id, signature] = parts;
  if (!isStrongGuestId(id)) return null;
  if (!/^[0-9a-f]{48}$/.test(signature || '')) return null;

  if (parts.length === 3) {
    const expSec = Number(parts[2]);
    if (!Number.isInteger(expSec) || expSec <= 0) return null;
    if (expSec * 1000 > now + (SESSION_TTL_SEC + 24 * 60 * 60) * 1000) return null;
    if (!timingSafeEqualHex(signature, hmacHex(`dindin-guest-v2:${id}:${expSec}`))) return null;
    if (expSec * 1000 <= now) return null; // vencido
    return {
      guestId: id,
      expiresAt: expSec * 1000,
      legacy: false,
      needsRenewal: expSec - Math.floor(now / 1000) < RENEW_WINDOW_SEC,
    };
  }

  if (parts.length === 2) {
    // Formato anterior (sem exp): só na janela de migração, e sempre pede
    // renovação para o formato com expiração na próxima resolução de sessão.
    if (now > LEGACY_COOKIE_ACCEPT_UNTIL_MS) return null;
    if (!timingSafeEqualHex(signature, hmacHex(`dindin-guest-v1:${id}`))) return null;
    return { guestId: id, expiresAt: null, legacy: true, needsRenewal: true };
  }

  return null;
}

// Aceita o req (usa req.headers.cookie) ou a string bruta do header Cookie.
// Cookie malformado nunca lança exceção. Nome duplicado é ambíguo: o valor
// vira '' (rejeitado na verificação) em vez de "o último vence".
export function parseCookies(req) {
  const rawHeader =
    typeof req === 'string' ? req : req && typeof req === 'object' ? req.headers?.cookie : '';
  const header = Array.isArray(rawHeader)
    ? rawHeader.join('; ')
    : typeof rawHeader === 'string'
      ? rawHeader
      : '';
  const out = {};
  const duplicated = new Set();
  if (!header) return out;
  for (const part of header.split(';').slice(0, 64)) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim().slice(0, 512);
    if (!key) continue;
    if (key in out || duplicated.has(key)) {
      duplicated.add(key);
      out[key] = '';
      continue;
    }
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
    }
  }
  return out;
}

// guestId verificado a partir do cookie assinado e não vencido, ou ''.
export function getVerifiedGuestId(req) {
  return getVerifiedSession(req)?.guestId || '';
}

// Header Set-Cookie completo da sessão (180 dias, alinhado ao exp assinado).
// Retorna '' quando não é possível assinar — quem chama deve tratar como
// "sessão indisponível" em vez de emitir cookie sem assinatura.
export function sessionCookieHeader(req, id, { now = Date.now() } = {}) {
  const expiresAt = now + SESSION_TTL_SEC * 1000;
  const signed = signGuestId(id, { now, expiresAt });
  if (!signed) return '';
  const protoHeader = req?.headers?.['x-forwarded-proto'];
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = proto === 'https' || process.env.VERCEL === '1';
  return (
    `${GUEST_COOKIE_NAME}=${encodeURIComponent(signed)}; Path=/; ` +
    `Max-Age=${SESSION_TTL_SEC}; Expires=${new Date(expiresAt).toUTCString()}; ` +
    `SameSite=Lax; HttpOnly${isHttps ? '; Secure' : ''}`
  );
}

// Checagem de origem para POSTs do site (N11/CSRF): navegador cross-site
// sempre manda Origin em POST e/ou Sec-Fetch-Site: cross-site — esses são
// recusados. Sem nenhum dos headers (curl, cron com segredo, admin com
// token) não é requisição de navegador cross-site e passa; a autenticação
// de cada endpoint continua valendo.
export function isSameSiteRequest(req) {
  const headers = req?.headers || {};
  const fetchSite = String(headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') return false;

  const origin = String(headers.origin || '').trim();
  if (!origin) return true;
  let originHost;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false; // Origin: null / malformado em POST do site
  }
  const hostHeader = String(headers['x-forwarded-host'] || headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (hostHeader && originHost === hostHeader) return true;

  const siteUrl = (process.env.SITE_URL || '').trim();
  if (siteUrl) {
    try {
      if (originHost === new URL(siteUrl).host.toLowerCase()) return true;
    } catch {
      // SITE_URL inválida não libera nada
    }
  }
  return false;
}
