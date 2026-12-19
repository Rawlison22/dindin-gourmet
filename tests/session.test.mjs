// Testes da sessão assinada (api/_session.js) e da validação de endpoint
// push (api/_push.js). Rodar com: node --test tests/session.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Segredo de teste precisa existir antes de importar os módulos.
process.env.DEVICE_SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';

const {
  GUEST_COOKIE_NAME,
  getVerifiedGuestId,
  hasSessionSecret,
  isStrongGuestId,
  newGuestId,
  parseCookies,
  sessionCookieHeader,
  signGuestId,
} = await import('../api/_session.js');
const { isAllowedPushEndpoint } = await import('../api/_push.js');

const reqWithCookie = (value, extraHeaders = {}) => ({
  headers: { cookie: `${GUEST_COOKIE_NAME}=${encodeURIComponent(value)}`, ...extraHeaders },
});

test('newGuestId: formato forte CLI- + 32 hex maiúsculos (128 bits)', () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(newGuestId(), /^CLI-[0-9A-F]{32}$/);
  }
});

test('newGuestId: sem colisões em amostra grande (entropia)', () => {
  const seen = new Set();
  for (let i = 0; i < 5000; i += 1) seen.add(newGuestId());
  assert.equal(seen.size, 5000);
});

test('sign/verify: cookie assinado é aceito e devolve o mesmo id', () => {
  const id = newGuestId();
  const signed = signGuestId(id);
  assert.ok(signed.startsWith(`${id}.`));
  assert.ok(signed.split('.')[1].length >= 32);
  assert.equal(getVerifiedGuestId(reqWithCookie(signed)), id);
});

test('cookie forjado: assinatura alterada é rejeitada', () => {
  const id = newGuestId();
  const signed = signGuestId(id);
  const [rawId, sig] = signed.split('.');
  const flipped = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
  assert.equal(getVerifiedGuestId(reqWithCookie(`${rawId}.${flipped}`)), '');
  // id trocado mantendo a assinatura de outro
  assert.equal(getVerifiedGuestId(reqWithCookie(`${newGuestId()}.${sig}`)), '');
  // assinatura truncada / lixo
  assert.equal(getVerifiedGuestId(reqWithCookie(`${rawId}.${sig.slice(0, 16)}`)), '');
  assert.equal(getVerifiedGuestId(reqWithCookie(`${rawId}.zzzz`)), '');
});

test('cookie legado sem assinatura é rejeitado (formato antigo e forte)', () => {
  assert.equal(getVerifiedGuestId(reqWithCookie('CLI-AB12CD')), ''); // legado 24 bits
  assert.equal(getVerifiedGuestId(reqWithCookie(newGuestId())), ''); // forte, mas sem assinatura
  assert.equal(getVerifiedGuestId(reqWithCookie('')), '');
  assert.equal(getVerifiedGuestId({ headers: {} }), '');
  assert.equal(getVerifiedGuestId(null), '');
  assert.equal(getVerifiedGuestId(undefined), '');
});

test('signGuestId recusa id fraco/legado', () => {
  assert.equal(signGuestId('CLI-AB12CD'), '');
  assert.equal(signGuestId(''), '');
  assert.equal(signGuestId(null), '');
  assert.equal(isStrongGuestId('CLI-AB12CD'), false);
  assert.equal(isStrongGuestId(newGuestId()), true);
});

test('sessionCookieHeader: HttpOnly, SameSite=Lax, Path=/, Max-Age 180 dias', () => {
  const id = newGuestId();
  const header = sessionCookieHeader({ headers: {} }, id);
  assert.ok(header.startsWith(`${GUEST_COOKIE_NAME}=`));
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Path=\//);
  assert.match(header, /Max-Age=15552000/);
  assert.doesNotMatch(header, /Secure/); // http local

  const httpsHeader = sessionCookieHeader(
    { headers: { 'x-forwarded-proto': 'https' } },
    id
  );
  assert.match(httpsHeader, /Secure/);

  // O valor emitido verifica de volta
  const value = decodeURIComponent(header.split(';')[0].split('=').slice(1).join('='));
  assert.equal(getVerifiedGuestId(reqWithCookie(value)), id);
});

test('parseCookies: vários cookies, valor com =, malformado não quebra', () => {
  assert.deepEqual(parseCookies('a=1; b=dois%20tres; c=x=y'), {
    a: '1',
    b: 'dois tres',
    c: 'x=y',
  });
  assert.deepEqual(parseCookies({ headers: { cookie: 'a=%E0%A4%A' } }), { a: '%E0%A4%A' });
  assert.deepEqual(parseCookies(''), {});
  assert.deepEqual(parseCookies(null), {});
  assert.deepEqual(parseCookies({}), {});
});

test('sem segredo: degrada fechado (não assina nem aceita)', async () => {
  const saved = process.env.DEVICE_SECRET;
  const savedVapid = process.env.VAPID_PRIVATE_KEY;
  const savedFirebase = process.env.FIREBASE_SERVICE_ACCOUNT;
  delete process.env.DEVICE_SECRET;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  try {
    const id = newGuestId();
    assert.equal(hasSessionSecret(), false);
    assert.equal(signGuestId(id), '');
    assert.equal(sessionCookieHeader({ headers: {} }, id), '');
    assert.equal(getVerifiedGuestId(reqWithCookie(`${id}.${'a'.repeat(48)}`)), '');
    // segredo curto demais também não vale
    process.env.DEVICE_SECRET = 'curto';
    assert.equal(hasSessionSecret(), false);
    assert.equal(signGuestId(id), '');
  } finally {
    process.env.DEVICE_SECRET = saved;
    if (savedVapid !== undefined) process.env.VAPID_PRIVATE_KEY = savedVapid;
    if (savedFirebase !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT = savedFirebase;
  }
});

test('isAllowedPushEndpoint: aceita serviços de push conhecidos via https', () => {
  assert.equal(
    isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123'),
    true
  );
  assert.equal(
    isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz'),
    true
  );
  assert.equal(isAllowedPushEndpoint('https://web.push.apple.com/QAbc'), true);
  assert.equal(
    isAllowedPushEndpoint('https://wns2-bn3p.notify.windows.com/w/?token=abc'),
    true
  );
});

test('isAllowedPushEndpoint: rejeita http, host arbitrário e truques', () => {
  assert.equal(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), false);
  assert.equal(isAllowedPushEndpoint('https://evil.example.com/push'), false);
  assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.com/x'), false);
  assert.equal(isAllowedPushEndpoint('https://evil-fcm.googleapis.com/x'), false);
  assert.equal(isAllowedPushEndpoint('https://notify.windows.com/x'), false); // sem subdomínio
  assert.equal(isAllowedPushEndpoint('https://user:pass@fcm.googleapis.com/x'), false);
  assert.equal(isAllowedPushEndpoint('javascript:alert(1)'), false);
  assert.equal(isAllowedPushEndpoint('não é url'), false);
  assert.equal(isAllowedPushEndpoint(''), false);
  assert.equal(isAllowedPushEndpoint(null), false);
  assert.equal(isAllowedPushEndpoint(undefined), false);
  assert.equal(isAllowedPushEndpoint(`https://fcm.googleapis.com/${'a'.repeat(3000)}`), false);
});
