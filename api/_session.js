// Sessão do cliente (guest) — identidade forte e assinada (correção C2/C3 da auditoria).
//
// A identidade do cliente é SOMENTE um token aleatório de 128 bits
// (`CLI-` + 32 hex maiúsculos) guardado em cookie HttpOnly assinado com HMAC.
// Nada mais prova identidade: guestId enviado no corpo da requisição, cookie
// legado sem assinatura (formato antigo de 24 bits) e fingerprint de aparelho
// são ignorados como prova por todos os endpoints.
//
// Segredo do HMAC: DEVICE_SECRET || VAPID_PRIVATE_KEY || FIREBASE_SERVICE_ACCOUNT.
// NÃO há fallback hardcoded. Se nenhum segredo utilizável existir, o módulo
// degrada com segurança: `signGuestId`/`sessionCookieHeader` retornam '' e
// `getVerifiedGuestId` retorna '' — ou seja, nenhuma sessão confiável é
// emitida nem aceita. Ação manual recomendada: definir DEVICE_SECRET (valor
// aleatório longo, ex.: 32+ bytes) nas variáveis de ambiente da Vercel.
// Trocar o segredo invalida os cookies existentes (clientes ganham sessão nova).

import crypto from 'node:crypto';

export const GUEST_COOKIE_NAME = 'dindin_device_gid';

// Formato forte: 128 bits em hex maiúsculo. O formato legado (CLI- + 6 hex,
// 24 bits) NÃO casa aqui de propósito.
export const STRONG_GUEST_ID_RE = /^CLI-[0-9A-F]{32}$/;

const ONE_YEAR_SEC = 60 * 60 * 24 * 365;
const SIGNATURE_HEX_LEN = 48; // HMAC-SHA256 truncado em 48 hex (192 bits)
const MIN_SECRET_LEN = 16;

function getSecret() {
  const secret = (
    process.env.DEVICE_SECRET ||
    process.env.VAPID_PRIVATE_KEY ||
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    ''
  ).trim();
  // Segredo curto demais não é confiável: trata como ausente (degrada fechado).
  return secret.length >= MIN_SECRET_LEN ? secret : '';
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

function hmacHex(id) {
  return crypto
    .createHmac('sha256', getSecret())
    .update(`dindin-guest-v1:${id}`)
    .digest('hex')
    .slice(0, SIGNATURE_HEX_LEN);
}

// Valor assinado para o cookie: `<id>.<hmac hex>`. Retorna '' se o id não for
// forte ou se não houver segredo configurado (nunca emite sessão não confiável).
export function signGuestId(id) {
  if (!isStrongGuestId(id) || !hasSessionSecret()) return '';
  return `${id}.${hmacHex(id)}`;
}

function verifySignedGuestId(value) {
  if (typeof value !== 'string' || !hasSessionSecret()) return '';
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return ''; // cookie legado sem assinatura
  const id = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  if (!isStrongGuestId(id)) return '';
  if (!/^[0-9a-f]{32,64}$/.test(signature)) return '';
  const expected = Buffer.from(hmacHex(id), 'utf8');
  const received = Buffer.from(signature, 'utf8');
  if (received.length !== expected.length) return '';
  return crypto.timingSafeEqual(received, expected) ? id : '';
}

// Aceita o req (usa req.headers.cookie) ou a string bruta do header Cookie.
// Cookie malformado nunca lança exceção: valor ilegível é mantido como está
// (e depois rejeitado na verificação de assinatura).
export function parseCookies(req) {
  const header =
    typeof req === 'string'
      ? req
      : req && typeof req === 'object' && typeof req.headers?.cookie === 'string'
        ? req.headers.cookie
        : '';
  const out = {};
  if (!header) return out;
  for (const part of header.split(';').slice(0, 64)) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim().slice(0, 512);
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
    }
  }
  return out;
}

// guestId verificado a partir do cookie assinado, ou '' se ausente, forjado,
// legado (sem assinatura/formato fraco) ou sem segredo configurado.
export function getVerifiedGuestId(req) {
  return verifySignedGuestId(parseCookies(req)[GUEST_COOKIE_NAME]);
}

// Header Set-Cookie completo da sessão. Retorna '' quando não é possível
// assinar (sem segredo ou id inválido) — quem chama deve tratar como
// "sessão indisponível" em vez de emitir cookie sem assinatura.
export function sessionCookieHeader(req, id) {
  const signed = signGuestId(id);
  if (!signed) return '';
  const protoHeader = req?.headers?.['x-forwarded-proto'];
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = proto === 'https' || process.env.VERCEL === '1';
  return (
    `${GUEST_COOKIE_NAME}=${encodeURIComponent(signed)}; Path=/; ` +
    `Max-Age=${ONE_YEAR_SEC}; SameSite=Lax; HttpOnly${isHttps ? '; Secure' : ''}`
  );
}
