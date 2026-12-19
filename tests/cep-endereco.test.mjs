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
} from '../src/services/shippingService.ts';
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
