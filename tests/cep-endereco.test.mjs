// Testes do QA desktop (Chrome do dono): autopreenchimento do CEP limpando
// erros, CEP inexistente com aviso e geocodificação aceitando número fora do
// trecho do CEP em avenida longa (Av. Presidente Epitácio Pessoa, Tambaú).
// Rode com: node --test tests/cep-endereco.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearedAddressErrors,
  lookupAddressByCepDetailed,
  mergeLookedUpAddress,
  isShippingApiUnavailable,
  buildMapsRouteUrl,
  pickFallbackGeocode,
  pickAwesomeCepCoords,
  reconcileAddressFieldErrors,
} from '../src/services/shippingService.ts';
import { readFileSync } from 'node:fs';
import * as shipping from '../api/_shipping.js';

const noManual = { street: false, neighborhood: false, city: false };

test('autopreenchimento preenche rua/bairro/cidade e limpa os erros deles', () => {
  const prev = { street: '', neighborhood: '', city: '' };
  const addr = {
    street: 'Avenida Presidente Epitácio Pessoa',
    neighborhood: 'Tambaú',
    city: 'João Pessoa - PB',
  };
  const { next, differs } = mergeLookedUpAddress(prev, addr, noManual);
  assert.equal(differs, false);
  assert.deepEqual(next, addr);

  const errors = {
    street: 'Informe a rua.',
    neighborhood: 'Informe o bairro.',
    city: 'Informe a cidade.',
    number: 'Informe o número da casa ou apartamento.',
    name: 'Informe seu nome.',
  };
  assert.deepEqual(clearedAddressErrors(errors, next), {
    number: 'Informe o número da casa ou apartamento.',
    name: 'Informe seu nome.',
  });
});

test('regressão QA ao vivo: erro primeiro, CEP depois — erros somem e não voltam', () => {
  // 1) "Calcular Frete" com campos vazios gera os erros (handleCalculateCep).
  let profile = { cep: '', number: '', street: '', neighborhood: '', city: '' };
  let errors = {
    cep: 'CEP inválido. Digite os 8 números.',
    number: 'Informe o número da casa ou apartamento.',
    street: 'Informe a rua (confira o CEP ou digite).',
    neighborhood: 'Informe o bairro.',
  };
  // Campo vazio mantém o erro.
  assert.deepEqual(reconcileAddressFieldErrors(errors, profile), errors);

  // 2) Digitar o CEP 58039-000 autopreenche rua/bairro/cidade.
  profile = { ...profile, cep: '58039-000' };
  const { next } = mergeLookedUpAddress(profile, {
    street: 'Avenida Presidente Epitácio Pessoa',
    neighborhood: 'Tambaú',
    city: 'João Pessoa - PB',
  }, noManual);
  profile = { ...profile, ...next };

  // 3) Erros de rua/bairro/CEP somem imediatamente; o do número (ainda
  // vazio) permanece. É exatamente o que falhou em produção pós-PR #4.
  errors = reconcileAddressFieldErrors(errors, profile);
  assert.deepEqual(errors, {
    number: 'Informe o número da casa ou apartamento.',
  });

  // 4) Preencher o número e calcular o frete não ressuscita erro algum.
  profile = { ...profile, number: '1000' };
  assert.deepEqual(reconcileAddressFieldErrors(errors, profile), {});

  // 5) CEP genérico sem rua: erro da rua continua, bairro limpa.
  const generic = { cep: '58000-000', number: '', street: '', neighborhood: 'Centro', city: 'João Pessoa - PB' };
  assert.deepEqual(
    reconcileAddressFieldErrors(
      { street: 'Informe a rua (confira o CEP ou digite).', neighborhood: 'Informe o bairro.' },
      generic
    ),
    { street: 'Informe a rua (confira o CEP ou digite).' }
  );

  // 6) Sem mudança, devolve a mesma referência (efeito não entra em loop).
  const stable = { name: 'Informe seu nome.' };
  assert.equal(reconcileAddressFieldErrors(stable, profile), stable);
});

test('App reconcilia erros exibidos contra o perfil atual', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(source, /const visibleFieldErrors = reconcileAddressFieldErrors\(fieldErrors, profile\)/);
  assert.match(source, /visibleFieldErrors\.street/);
  assert.match(source, /visibleFieldErrors\.neighborhood/);
  assert.doesNotMatch(source, /\{fieldErrors\.(street|neighborhood) &&/);
});

test('autopreenchimento não sobrescreve edição manual e sinaliza divergência', () => {
  const prev = { street: 'Rua Digitada à Mão', neighborhood: '', city: '' };
  const addr = { street: 'Rua do CEP', neighborhood: 'Tambaú', city: 'João Pessoa - PB' };
  const { next, differs } = mergeLookedUpAddress(prev, addr, { ...noManual, street: true });
  assert.equal(differs, true);
  assert.equal(next.street, 'Rua Digitada à Mão');
  assert.equal(next.neighborhood, 'Tambaú');
  // Rua manual preenchida também limpa o erro dela.
  assert.deepEqual(clearedAddressErrors({ street: 'Informe a rua.' }, next), {});
});

test('erro de campo continua quando o CEP não traz rua (CEP genérico)', () => {
  const { next } = mergeLookedUpAddress(
    { street: '', neighborhood: '', city: '' },
    { street: '', neighborhood: 'Centro', city: 'João Pessoa - PB' },
    noManual
  );
  assert.deepEqual(clearedAddressErrors({ street: 'Informe a rua.' }, next), {
    street: 'Informe a rua.',
  });
});

test('CEP inexistente é distinguido de falha de consulta', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ erro: true }),
    });
    assert.deepEqual(await lookupAddressByCepDetailed('99999999'), { status: 'not_found' });

    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    assert.deepEqual(await lookupAddressByCepDetailed('58039000'), { status: 'unavailable' });

    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        logradouro: 'Avenida Presidente Epitácio Pessoa',
        bairro: 'Tambaú',
        localidade: 'João Pessoa',
        uf: 'PB',
      }),
    });
    const ok = await lookupAddressByCepDetailed('58039-000');
    assert.equal(ok.status, 'ok');
    assert.equal(ok.address.neighborhood, 'Tambaú');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------- Geocodificação: CEP por trecho em avenida longa ----------

// 58039-000 cobre "de 4183 ao fim, lado ímpar" da Av. Presidente Epitácio
// Pessoa. Nº 1000 e nº 5000 (par) pertencem a outro trecho/CEP da mesma
// avenida — o geocodificador devolve o CEP real do número.
const epitacio = {
  street: 'Avenida Presidente Epitácio Pessoa',
  city: 'João Pessoa',
  uf: 'PB',
  cep: '58039000',
};
const tambauCoords = { lat: -7.1194, lng: -34.8273 };

function googleResult(postalCode, types = ['street_address'], locType = 'ROOFTOP') {
  return {
    types,
    geometry: { location: tambauCoords, location_type: locType },
    formatted_address: `Av. Pres. Epitácio Pessoa, 1000 - Tambaú, João Pessoa - PB, ${postalCode}`,
    address_components: [
      { long_name: 'Avenida Presidente Epitácio Pessoa', types: ['route'] },
      { long_name: 'João Pessoa', types: ['locality'] },
      { long_name: 'Paraíba', short_name: 'PB', types: ['administrative_area_level_1'] },
      { long_name: postalCode, types: ['postal_code'] },
    ],
  };
}

test('frete: Google aceita número fora do trecho do CEP na mesma avenida/cidade', () => {
  // CEP real do nº 1000 é de outro trecho (área 580), não 58039-000.
  assert.ok(shipping.validateGoogleGeocodeResult(googleResult('58030-001'), epitacio));
  // Lado par do trecho final também tem CEP próprio.
  assert.ok(shipping.validateGoogleGeocodeResult(googleResult('58039-001'), epitacio));
  // CEP idêntico continua aceito.
  assert.ok(shipping.validateGoogleGeocodeResult(googleResult('58039-000'), epitacio));
});

test('frete: Google continua recusando outra área de CEP, cidade ou rua', () => {
  // 584xx é Campina Grande: mesmo com rua/cidade forjadas, recusa.
  assert.equal(shipping.validateGoogleGeocodeResult(googleResult('58400-000'), epitacio), null);

  const otherCity = googleResult('58030-001');
  otherCity.address_components[1].long_name = 'Campina Grande';
  assert.equal(shipping.validateGoogleGeocodeResult(otherCity, epitacio), null);

  const otherStreet = googleResult('58030-001');
  otherStreet.address_components[0].long_name = 'Avenida Cabo Branco';
  assert.equal(shipping.validateGoogleGeocodeResult(otherStreet, epitacio), null);

  const approx = googleResult('58030-001', ['route'], 'APPROXIMATE');
  assert.equal(shipping.validateGoogleGeocodeResult(approx, epitacio), null);
});

test('frete: Photon/Nominatim aceitam CEP de outro trecho da mesma área', () => {
  const photon = {
    geometry: { coordinates: [tambauCoords.lng, tambauCoords.lat] },
    properties: {
      type: 'house',
      street: 'Avenida Presidente Epitácio Pessoa',
      city: 'João Pessoa',
      state: 'Paraíba',
      postcode: '58039-001',
      countrycode: 'BR',
    },
  };
  assert.ok(shipping.validatePhotonFeature(photon, epitacio));

  const photonFar = structuredClone(photon);
  photonFar.properties.postcode = '58400-000';
  assert.equal(shipping.validatePhotonFeature(photonFar, epitacio), null);

  const nominatim = {
    lat: String(tambauCoords.lat),
    lon: String(tambauCoords.lng),
    type: 'house',
    address: {
      road: 'Avenida Presidente Epitácio Pessoa',
      city: 'João Pessoa',
      state: 'Paraíba',
      postcode: '58030-001',
    },
  };
  assert.ok(shipping.validateNominatimItem(nominatim, epitacio));

  const nominatimFar = structuredClone(nominatim);
  nominatimFar.address.postcode = '58400-000';
  assert.equal(shipping.validateNominatimItem(nominatimFar, epitacio), null);
});

test('frete: cepMatches aceita mesma área e recusa área distante', () => {
  assert.equal(shipping.cepMatches('58039000', '58039-000'), true);
  assert.equal(shipping.cepMatches('58039000', '58030-001'), true);
  assert.equal(shipping.cepMatches('58039000', ''), true);
  assert.equal(shipping.cepMatches('58039000', '58400-000'), false);
  assert.equal(shipping.cepMatches('58039000', '01310-100'), false);
});

test('frete: resultado preciso (número) vence centroide da rua', () => {
  const centroid = { lat: -7.12, lon: -34.85, precise: false };
  const rooftop = { lat: -7.1194, lon: -34.8273, precise: true };
  assert.equal(shipping.pickValidatedGeocode([null, centroid, rooftop]), rooftop);
  assert.equal(shipping.pickValidatedGeocode([centroid]), centroid);
  assert.equal(shipping.pickValidatedGeocode([null, null]), null);
});

test('frete preview protegido: 401 da Vercel cai no cálculo reserva, erro real não', () => {
  assert.equal(isShippingApiUnavailable(401, { error: { message: 'Protected deployment', code: '401' } }), true);
  assert.equal(isShippingApiUnavailable(403, { error: { message: 'Forbidden' } }), true);
  assert.equal(isShippingApiUnavailable(400, { error: 'CEP não encontrado.', code: 'cep_not_found' }), false);
  assert.equal(isShippingApiUnavailable(200, { ok: true }), false);
});

test('frete preview ao vivo 2026-12-28: 500 genérico do place-order cai no cálculo reserva', () => {
  // Resposta real vista na página de encomenda no preview: a API quebrava
  // antes de calcular e devolvia o erro genérico de registrar pedido.
  assert.equal(
    isShippingApiUnavailable(500, { error: 'Erro ao registrar o pedido. Tente novamente.' }),
    true
  );
  assert.equal(
    isShippingApiUnavailable(503, {
      error: 'Não foi possível calcular o frete agora. Tente novamente em instantes.',
      code: 'shipping_unavailable',
    }),
    true
  );
  assert.equal(isShippingApiUnavailable(429, { error: 'Muitas tentativas.', code: 'rate_limited' }), true);
  // Erro de endereço continua específico, sem cair no reserva.
  assert.equal(isShippingApiUnavailable(400, { error: 'CEP inválido.', code: 'invalid_cep' }), false);
  assert.equal(isShippingApiUnavailable(400, { error: 'Fora da área.', code: 'out_of_area' }), false);
});

test('rota Maps: destino é o endereço com o número digitado, não o centro da rua (272, não 160)', () => {
  const address = 'Rua Joaquim de Figueiredo Braga, 272, João Pessoa - PB, 58063-590, Brasil';
  for (const url of [buildMapsRouteUrl(address), shipping.buildMapsRouteUrl(address)]) {
    const destination = new URL(url).searchParams.get('destination');
    assert.equal(destination, address);
    assert.match(destination, /, 272,/);
    assert.doesNotMatch(destination, /^-?\d+\.\d+,-?\d+\.\d+$/);
    // Origem também é endereço com número: Rua Rosa Mística, 33 — a
    // coordenada crua antiga era rotulada pelo Maps como nº 90.
    const origin = new URL(url).searchParams.get('origin');
    assert.equal(origin, 'Rua Rosa Mística, 33, Muçumagro, João Pessoa - PB, 58066-126, Brasil');
    assert.doesNotMatch(origin, /, 90,/);
  }
});

test('reserva do navegador: valida rua/cidade e prefere o número exato, igual ao servidor', () => {
  const expected = { street: 'Rua Joaquim de Figueiredo Braga', houseNumber: '272', city: 'João Pessoa' };
  const centroid = {
    geometry: { coordinates: [-34.8502116, -7.2060163] },
    properties: { type: 'street', osm_key: 'highway', name: 'Rua Joaquim de Figueiredo Braga', city: 'João Pessoa', countrycode: 'BR' },
  };
  const wrongNumber = {
    geometry: { coordinates: [-34.8503, -7.2065] },
    properties: { type: 'house', street: 'Rua Joaquim de Figueiredo Braga', housenumber: '160', city: 'João Pessoa', countrycode: 'BR' },
  };
  const exact = {
    geometry: { coordinates: [-34.8501, -7.2055] },
    properties: { type: 'house', street: 'Rua Joaquim de Figueiredo Braga', housenumber: '272', city: 'João Pessoa', countrycode: 'BR' },
  };
  const otherStreet = {
    geometry: { coordinates: [-34.85, -7.2] },
    properties: { type: 'house', street: 'Rua Outra Qualquer', housenumber: '272', city: 'João Pessoa', countrycode: 'BR' },
  };
  assert.deepEqual(pickFallbackGeocode([centroid, wrongNumber, exact], expected), { lat: -7.2055, lon: -34.8501 });
  // Sem o número exato, centroide da rua serve para distância; número errado, não.
  assert.deepEqual(pickFallbackGeocode([wrongNumber, centroid], expected), { lat: -7.2060163, lon: -34.8502116 });
  assert.equal(pickFallbackGeocode([otherStreet], expected), null);
});

test('rua fora do OSM (Susana Carreira, 58066-074): trecho do CEP validado', () => {
  // Resposta real da AwesomeAPI para o CEP do relato do Luan (2027-01-02).
  const awesome = {
    cep: '58066074', address: 'Rua Susana Carreira Câmara de Mendonça',
    state: 'PB', district: 'Muçumagro', lat: '-7.21043', lng: '-34.84008',
    city: 'João Pessoa',
  };
  const expected = {
    street: 'Rua Susana Carreira Câmara de Mendonça',
    city: 'João Pessoa', uf: 'PB', cep: '58066074',
  };
  assert.deepEqual(shipping.validateAwesomeCepResult(awesome, expected),
    { lat: -7.21043, lon: -34.84008, precise: false });
  assert.deepEqual(pickAwesomeCepCoords(awesome, expected),
    { lat: -7.21043, lon: -34.84008 });
  // CEP/rua/cidade divergentes continuam recusados.
  assert.equal(shipping.validateAwesomeCepResult({ ...awesome, cep: '58066126' }, expected), null);
  assert.equal(shipping.validateAwesomeCepResult({ ...awesome, address: 'Rua Rosa Mística' }, expected), null);
  assert.equal(shipping.validateAwesomeCepResult({ ...awesome, city: 'Cabedelo' }, expected), null);
  assert.equal(pickAwesomeCepCoords({ ...awesome, address: 'Rua Rosa Mística' }, expected), null);
});
