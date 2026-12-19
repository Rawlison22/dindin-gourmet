// Testes da segunda auditoria (frente segurança): sessão com expiração,
// cota global de alertas, push sem rebind e fallbacks de geocodificação.
// Rodar com: node --test tests/security2.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DEVICE_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

const session = await import('../api/_session.js');
const pushLib = await import('../api/_push.js');
const pushApi = await import('../api/push.js');
const feedback = await import('../api/feedback.js');
const deviceSession = await import('../api/device-session.js');
const shipping = await import('../api/_shipping.js');

const reqWithCookie = (value) => ({
  headers: { cookie: `${session.GUEST_COOKIE_NAME}=${encodeURIComponent(value)}` },
});

// ---------- S1: sessão com expiração ----------

test('sessão: cookie assinado carrega exp de 180 dias e verifica', () => {
  const id = session.newGuestId();
  const now = Date.now();
  const signed = session.signGuestId(id, { now });
  const verified = session.getVerifiedSession(reqWithCookie(signed), { now });
  assert.equal(verified.guestId, id);
  assert.equal(verified.legacy, false);
  assert.equal(verified.needsRenewal, false);
  const ttlMs = verified.expiresAt - now;
  assert.ok(Math.abs(ttlMs - session.SESSION_TTL_SEC * 1000) < 2000);
  assert.equal(session.getVerifiedGuestId(reqWithCookie(signed)), id);
});

test('sessão: exp adulterado, cookie vencido e assinatura trocada são rejeitados', () => {
  const id = session.newGuestId();
  const now = Date.now();
  const signed = session.signGuestId(id, { now });
  const [rawId, sig, exp] = signed.split('.');
  // Estender a expiração sem a chave invalida o HMAC
  assert.equal(
    session.getVerifiedSession(reqWithCookie(`${rawId}.${sig}.${Number(exp) + 999999}`), { now }),
    null
  );
  // Vencido
  const expired = session.signGuestId(id, { now: now - 200 * 24 * 3600 * 1000 });
  assert.equal(session.getVerifiedSession(reqWithCookie(expired), { now }), null);
  // Perto de vencer pede renovação transparente
  const almost = session.signGuestId(id, { expiresAt: now + 10 * 24 * 3600 * 1000 });
  assert.equal(session.getVerifiedSession(reqWithCookie(almost), { now }).needsRenewal, true);
});

test('sessão: formato anterior sem exp só vale na janela de migração', () => {
  const id = session.newGuestId();
  const legacySig = crypto
    .createHmac('sha256', process.env.DEVICE_SECRET)
    .update(`dindin-guest-v1:${id}`)
    .digest('hex')
    .slice(0, 48);
  const legacy = `${id}.${legacySig}`;
  const during = session.getVerifiedSession(reqWithCookie(legacy), { now: Date.now() });
  assert.equal(during.guestId, id);
  assert.equal(during.legacy, true);
  assert.equal(during.needsRenewal, true);
  const after = session.getVerifiedSession(reqWithCookie(legacy), {
    now: session.LEGACY_COOKIE_ACCEPT_UNTIL_MS + 1000,
  });
  assert.equal(after, null);
});

test('sessão: cookie duplicado/ambíguo é rejeitado', () => {
  const id = session.newGuestId();
  const signed = session.signGuestId(id);
  const header = `${session.GUEST_COOKIE_NAME}=${encodeURIComponent(signed)}; ${session.GUEST_COOKIE_NAME}=${encodeURIComponent(signed)}`;
  assert.equal(session.getVerifiedGuestId({ headers: { cookie: header } }), '');
  assert.equal(session.parseCookies('a=1; a=2').a, '');
});

test('sessão: Set-Cookie alinhado ao exp (180 dias, HttpOnly, SameSite=Lax)', () => {
  const header = session.sessionCookieHeader(
    { headers: { 'x-forwarded-proto': 'https' } },
    session.newGuestId()
  );
  assert.match(header, /Max-Age=15552000/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Secure/);
});

test('device-session: resposta não devolve guestId nem perfil', () => {
  assert.deepEqual(deviceSession.sessionResponsePayload(123), { ok: true, expiresAt: 123 });
  const source = readFileSync(new URL('../api/device-session.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /json\(\{\s*guestId/);
  assert.doesNotMatch(source, /\{\s*\.\.\.resolvedProfile,\s*guestId\s*\}/);
});

// ---------- S8: segredo ----------

test('segredo: DEVICE_SECRET curto é ignorado em favor do fallback; longo vence', () => {
  const saved = { ...process.env };
  try {
    process.env.DEVICE_SECRET = 'curto-demais-16c';
    process.env.VAPID_PRIVATE_KEY = 'fallback-longo-o-bastante-para-assinar';
    assert.equal(session.sessionSecretSource(), 'fallback');
    process.env.DEVICE_SECRET = 'x'.repeat(40);
    assert.equal(session.sessionSecretSource(), 'device');
    delete process.env.DEVICE_SECRET;
    assert.equal(session.sessionSecretSource(), 'fallback');
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    assert.equal(session.sessionSecretSource(), 'none');
    assert.equal(session.hasSessionSecret(), false);
  } finally {
    process.env = saved;
  }
});

// ---------- N11: origem ----------

test('origem: POST cross-site recusado, same-origin e sem Origin passam', () => {
  const base = { headers: { host: 'dindin-gourmets.vercel.app' } };
  assert.equal(
    session.isSameSiteRequest({
      headers: { ...base.headers, origin: 'https://evil.example.com' },
    }),
    false
  );
  assert.equal(
    session.isSameSiteRequest({
      headers: { ...base.headers, 'sec-fetch-site': 'cross-site' },
    }),
    false
  );
  assert.equal(
    session.isSameSiteRequest({
      headers: { ...base.headers, origin: 'https://dindin-gourmets.vercel.app' },
    }),
    true
  );
  assert.equal(session.isSameSiteRequest(base), true); // cron/curl com token
  assert.equal(
    session.isSameSiteRequest({ headers: { ...base.headers, origin: 'null' } }),
    false
  );
});

// ---------- S2: cota global ----------

test('cota: canal de pagamento não é consumido por spam de feedback/pedido', () => {
  const now = Date.now();
  const feedbackHits = Array.from({ length: pushLib.ALERT_QUOTA_LIMITS.feedback }, () => now);
  assert.equal(pushLib.evaluateAlertQuota(feedbackHits, 'feedback', now).ok, false);
  assert.equal(pushLib.evaluateAlertQuota([], 'payment', now).ok, true);
  const old = [now - 2 * 3600 * 1000];
  assert.equal(pushLib.evaluateAlertQuota(old, 'feedback', now).ok, true);
});

test('cota: consumeAlertQuota grava por canal e barra no limite', async () => {
  const store = {};
  const fakeDb = {
    collection: () => ({ doc: () => ({}) }),
    runTransaction: async (fn) =>
      fn({
        get: async () => ({ exists: true, data: () => store }),
        set: (_ref, data) => Object.assign(store, data),
      }),
  };
  const limit = pushLib.ALERT_QUOTA_LIMITS.feedback;
  for (let i = 0; i < limit; i += 1) {
    assert.equal(await pushLib.consumeAlertQuota('feedback', fakeDb), true);
  }
  assert.equal(await pushLib.consumeAlertQuota('feedback', fakeDb), false);
  // Pagamento continua liberado mesmo com feedback esgotado
  assert.equal(await pushLib.consumeAlertQuota('payment', fakeDb), true);
});

// ---------- S7: push ----------

test('push: endpoint alheio não é rebindado; comum não mantém isAdmin', () => {
  const mine = 'CLI-' + 'A'.repeat(32);
  const other = 'CLI-' + 'B'.repeat(32);
  assert.equal(pushApi.decideSubscriptionSave(null, { guestId: mine }).ok, true);
  assert.equal(
    pushApi.decideSubscriptionSave({ guestId: other }, { guestId: mine }).ok,
    false
  );
  assert.equal(
    pushApi.decideSubscriptionSave({ guestId: mine, isAdmin: true }, { guestId: mine }).ok,
    true // mesmo dono: subscribe comum limpa isAdmin na gravação
  );
  assert.equal(
    pushApi.decideSubscriptionSave({ guestId: other, isAdmin: true }, { guestId: mine }).ok,
    false
  );
  assert.equal(
    pushApi.decideSubscriptionSave({ guestId: other }, { guestId: mine, isAdmin: true }).ok,
    true // admin verificado assume o próprio aparelho
  );
});

test('push: endpoint exige https, host conhecido e porta 443', () => {
  assert.equal(pushLib.isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/x'), true);
  assert.equal(
    pushLib.isAllowedPushEndpoint('https://fcm.googleapis.com:443/fcm/send/x'),
    true
  );
  assert.equal(
    pushLib.isAllowedPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/x'),
    false
  );
});

test('push: erro permanente de chave apaga; transitório não', () => {
  assert.equal(pushLib.isPermanentPushError({ statusCode: 410 }), true);
  assert.equal(pushLib.isPermanentPushError({ statusCode: 404 }), true);
  assert.equal(
    pushLib.isPermanentPushError({ statusCode: 400, body: 'invalid subscription' }),
    true
  );
  assert.equal(
    pushLib.isPermanentPushError({ statusCode: 403, body: 'VAPID key mismatch' }),
    true
  );
  assert.equal(pushLib.isPermanentPushError({ statusCode: 413 }), false);
  assert.equal(pushLib.isPermanentPushError({ statusCode: 429 }), false);
  assert.equal(pushLib.isPermanentPushError({ statusCode: 503 }), false);
});

// ---------- S6: moderação ----------

test('moderação: legado sem status não é público', () => {
  assert.equal(feedback.isPubliclyVisible({}), false);
  assert.equal(feedback.isPubliclyVisible({ status: 'pending' }), false);
  assert.equal(feedback.isPubliclyVisible({ status: 'hidden' }), false);
  assert.equal(feedback.isPubliclyVisible({ status: 'approved' }), true);
});

// ---------- N6: frete/geocodificação ----------

const expected = {
  street: 'Rua Rosa Mística',
  city: 'João Pessoa',
  uf: 'PB',
  cep: '58066126',
};
const nearStore = { lat: -7.215, lng: -34.837 };

test('frete: Google aceita rua na cidade certa e recusa homônima/genérico', () => {
  const ok = {
    types: ['street_address'],
    geometry: { location: nearStore, location_type: 'ROOFTOP' },
    formatted_address: 'Rua Rosa Mística, 33 - Muçumagro, João Pessoa - PB, 58066-126',
    address_components: [
      { long_name: 'Rua Rosa Mística', types: ['route'] },
      { long_name: 'João Pessoa', types: ['locality'] },
      { long_name: 'Paraíba', short_name: 'PB', types: ['administrative_area_level_1'] },
      { long_name: '58066-126', types: ['postal_code'] },
    ],
  };
  assert.ok(shipping.validateGoogleGeocodeResult(ok, expected));

  const otherCity = structuredClone(ok);
  otherCity.address_components[1].long_name = 'Campina Grande';
  assert.equal(shipping.validateGoogleGeocodeResult(otherCity, expected), null);

  const neighborhood = structuredClone(ok);
  neighborhood.types = ['neighborhood'];
  neighborhood.geometry.location_type = 'APPROXIMATE';
  assert.equal(shipping.validateGoogleGeocodeResult(neighborhood, expected), null);

  const otherStreet = structuredClone(ok);
  otherStreet.address_components[0].long_name = 'Rua das Flores';
  assert.equal(shipping.validateGoogleGeocodeResult(otherStreet, expected), null);
});

test('frete: Photon/Nominatim exigem rua + mesma cidade', () => {
  const photonOk = {
    geometry: { coordinates: [-34.837, -7.215] },
    properties: {
      type: 'street',
      street: 'Rua Rosa Mística',
      city: 'João Pessoa',
      state: 'Paraíba',
      postcode: '58066-126',
      countrycode: 'BR',
    },
  };
  assert.ok(shipping.validatePhotonFeature(photonOk, expected));
  const photonCity = structuredClone(photonOk);
  photonCity.properties.type = 'city';
  assert.equal(shipping.validatePhotonFeature(photonCity, expected), null);
  const photonOther = structuredClone(photonOk);
  photonOther.properties.city = 'Bayeux';
  assert.equal(shipping.validatePhotonFeature(photonOther, expected), null);

  const nominatimOk = {
    lat: '-7.215',
    lon: '-34.837',
    type: 'house',
    address: {
      road: 'Rua Rosa Mística',
      city: 'João Pessoa',
      state: 'Paraíba',
      postcode: '58066-126',
    },
  };
  assert.ok(shipping.validateNominatimItem(nominatimOk, expected));
  const nominatimBairro = structuredClone(nominatimOk);
  delete nominatimBairro.address.road;
  nominatimBairro.type = 'suburb';
  assert.equal(shipping.validateNominatimItem(nominatimBairro, expected), null);
});

test('frete: orçamento de chamadas externas é duro', () => {
  const budget = shipping.createExternalBudget(3);
  assert.equal(budget.consume(), true);
  assert.equal(budget.consume(), true);
  assert.equal(budget.consume(), true);
  assert.equal(budget.consume(), false);
  assert.equal(budget.remaining, 0);
  assert.ok(shipping.MAX_EXTERNAL_CALLS_PER_QUOTE <= 8);
});

test('frete: grátis até 1 km só agendada; Flash mínimo R$ 5; 1,04 km cobra', () => {
  assert.equal(shipping.shippingPricing(0.5, 'scheduled').fee, 0);
  assert.equal(shipping.shippingPricing(1, 'scheduled').fee, 0);
  assert.ok(shipping.shippingPricing(1.04, 'scheduled').fee > 0);
  assert.equal(shipping.shippingPricing(0.5, 'flash').fee, 5);
  assert.equal(shipping.shippingPricing(0, 'flash').fee, 5);
});
