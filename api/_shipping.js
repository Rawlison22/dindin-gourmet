// Cálculo e conferência de frete no servidor a partir do Condomínio Bosque
// Tropical, Rua Rosa Mística, 33. Origem FIXA em coordenadas (N6): nunca é
// geocodificada por cotação. Frete grátis até 1 km só na entrega agendada;
// Flash sempre cobra no mínimo R$ 5 (ver shippingPricing).
import crypto from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

// Coordenadas do Residencial Bosque Tropical (Rua Rosa Mística, 33). As
// anteriores (-7.2150118,-34.8373835) caíam num ponto que o Google Maps
// rotula como nº 90 — relato do dono em 2026-12-28.
const ORIGIN_COORDS = { lat: -7.214565, lon: -34.837685 };
const ORIGIN_ADDRESS = 'Rua Rosa Mística, 33, Muçumagro, João Pessoa - PB, 58066-126, Brasil';

const FREE_RADIUS_KM = 1;
const EXTRA_FEE_PER_KM = 2;

// Entrega Flash (moto terceiro): taxa extra base + ajuste moderado pelo trânsito (com teto travado)
const FLASH_EXTRA_BASE = 5;
const MAX_TRAFFIC_EXTRA_MIN = 15;
const TRAFFIC_RATE_PER_EXTRA_MIN = 0.35; // máximo +R$ 5,25 no pico
const MAX_TRAFFIC_RATIO = 1.35;
const MAX_REGION_DISTANCE_KM = 150;
// Teto de entrega: acima disso o pedido é recusado com erro claro (sem clamp
// silencioso de frete). Quem estiver fora pode escolher retirada.
export const MAX_DELIVERY_DISTANCE_KM = 30;

// Cache por CEP + número: memória da instância (10 min) + compartilhado no
// Firestore (shipping_cache, 10 min, só Admin SDK) quando o app Firebase já
// está inicializado — instâncias diferentes não repetem as chamadas pagas.
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 300;
const shippingCache = new Map();

export const NIGHT_DELIVERY_SLOTS = ['19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00'];

const formatCep = (digits) =>
  digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;

function getFortalezaTodayInfo(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const minutesOfDay = Number(map.hour) * 60 + Number(map.minute);
  return { dateStr, minutesOfDay };
}

// Data de calendário real (rejeita 2026-02-31, que Date.parse normalizaria).
export function isValidCalendarDate(dateStr) {
  if (typeof dateStr !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function validateScheduledWindow(dateStr, timeStr, now = Date.now()) {
  const cleanDate = typeof dateStr === 'string' ? dateStr.trim() : '';
  const cleanTime = typeof timeStr === 'string' ? timeStr.trim() : '';

  if (!isValidCalendarDate(cleanDate)) {
    return { ok: false, error: 'Escolha uma data válida para a entrega agendada.' };
  }
  if (!NIGHT_DELIVERY_SLOTS.includes(cleanTime)) {
    return { ok: false, error: 'Escolha um horário noturno a partir das 19:00 para entrega agendada.' };
  }

  const { dateStr: todayStr, minutesOfDay } = getFortalezaTodayInfo(now);
  if (cleanDate < todayStr) {
    return { ok: false, error: 'A data da entrega agendada não pode estar no passado.' };
  }

  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const targetMs = Date.parse(`${cleanDate}T00:00:00Z`);
  if (!Number.isFinite(targetMs) || targetMs - todayMs > 14 * 24 * 60 * 60 * 1000) {
    return { ok: false, error: 'Agende a entrega para até os próximos 14 dias.' };
  }

  if (cleanDate === todayStr) {
    const [h, m] = cleanTime.split(':').map(Number);
    const slotMinutes = h * 60 + m;
    if (slotMinutes <= minutesOfDay + 15) {
      return {
        ok: false,
        error: 'Esse horário de hoje já encerrou. Escolha um horário mais tarde ou outro dia.',
      };
    }
  }

  return { ok: true, scheduledDate: cleanDate, scheduledTime: cleanTime };
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function isWithinRegion(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return haversineKm(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, lat, lon) <= MAX_REGION_DISTANCE_KM;
}

// ---------- Orçamento de chamadas externas + validação de geocodificação (N6) ----------
// Uma cotação faz no máximo MAX_EXTERNAL_CALLS requisições externas (CEP,
// geocodificação e rota somados). Origem é fixa (ORIGIN_COORDS), nunca
// geocodificada. Todo provedor precisa confirmar cidade/UF/CEP e rua em
// nível de rua/número: centroide de bairro/cidade ou rua homônima de outra
// cidade é recusado com erro claro, nunca vira frete silenciosamente errado.
export const MAX_EXTERNAL_CALLS_PER_QUOTE = 7;

export function createExternalBudget(limit = MAX_EXTERNAL_CALLS_PER_QUOTE) {
  return {
    limit,
    used: 0,
    consume() {
      if (this.used >= this.limit) return false;
      this.used += 1;
      return true;
    },
    get remaining() {
      return Math.max(0, this.limit - this.used);
    },
  };
}

export function normalizePlaceText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const STREET_PREFIX_RE =
  /^(rua|avenida|av|travessa|alameda|estrada|rodovia|praca|largo|beco|via)\s+/;

function streetTokens(value) {
  return normalizePlaceText(value)
    .replace(STREET_PREFIX_RE, '')
    .split(' ')
    .filter((t) => t.length > 2);
}

// Rua confere se a maioria dos tokens significativos esperados aparece no
// candidato (tolera "Av. Epitácio Pessoa" × "Avenida Presidente Epitácio
// Pessoa", recusa outra rua qualquer).
export function streetMatches(expectedStreet, candidateStreet) {
  const expected = streetTokens(expectedStreet);
  if (expected.length === 0) return false;
  const candidate = new Set(streetTokens(candidateStreet));
  if (candidate.size === 0) return false;
  const hits = expected.filter((t) => candidate.has(t)).length;
  return hits >= Math.ceil(expected.length * 0.6) && hits >= 1;
}

export function cityMatches(expectedCity, candidateCity) {
  const expected = normalizePlaceText(expectedCity);
  return Boolean(expected) && expected === normalizePlaceText(candidateCity);
}

const UF_NAMES = {
  PB: 'paraiba',
  RN: 'rio grande do norte',
  PE: 'pernambuco',
  CE: 'ceara',
  AL: 'alagoas',
};

function ufMatches(expectedUf, candidateUfOrName) {
  const uf = String(expectedUf || '').trim().toUpperCase();
  if (!uf) return true;
  const candidate = normalizePlaceText(candidateUfOrName);
  if (!candidate) return true;
  return candidate === uf.toLowerCase() || candidate === UF_NAMES[uf];
}

// CEP do resultado do geocodificador: avenidas longas têm CEP por trecho
// (ex.: Av. Presidente Epitácio Pessoa, 58039-000 = "de 4183 ao fim, lado
// ímpar"). Exigir CEP idêntico recusava endereço real cujo número cai em
// outro trecho da MESMA rua/cidade. Aceitamos a mesma área de CEP (3
// primeiros dígitos, ex.: 580 = João Pessoa) — cidade/UF/rua continuam
// conferidos à parte e a distância sai das coordenadas reais do número,
// então não há atalho para frete menor: o endereço gravado segue sendo o
// resolvido pelo servidor a partir do CEP informado.
export function cepMatches(expectedCep, candidateCep) {
  const expected = String(expectedCep || '').replace(/\D/g, '');
  const candidate = String(candidateCep || '').replace(/\D/g, '');
  if (!candidate) return true;
  if (candidate.length >= 8) {
    return candidate.slice(0, 8) === expected || candidate.slice(0, 3) === expected.slice(0, 3);
  }
  return expected.startsWith(candidate) || candidate.startsWith(expected.slice(0, 3));
}

async function fetchJsonWithBudget(url, options, budget, timeoutMs = 4500) {
  if (budget && !budget.consume()) return { budgetExhausted: true };
  try {
    const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

const cepCache = new Map();
const geocodeCache = new Map();
function cacheGet(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  return entry.value;
}
function cacheSet(map, key, value, ttlMs, maxEntries = 1000) {
  if (map.size >= maxEntries) map.delete(map.keys().next().value);
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

async function lookupCep(cleanCep, budget) {
  const cached = cacheGet(cepCache, cleanCep);
  if (cached) return cached;

  let result = null;
  const viaCep = await fetchJsonWithBudget(`https://viacep.com.br/ws/${cleanCep}/json/`, {}, budget);
  if (viaCep.ok && viaCep.data) {
    if (viaCep.data.erro) result = { notFound: true };
    else {
      result = {
        street: String(viaCep.data.logradouro || '').trim(),
        neighborhood: String(viaCep.data.bairro || '').trim(),
        localidade: String(viaCep.data.localidade || '').trim(),
        uf: String(viaCep.data.uf || '').trim().toUpperCase(),
      };
    }
  }
  if (!result && !viaCep.budgetExhausted) {
    const brasilApi = await fetchJsonWithBudget(
      `https://brasilapi.com.br/api/cep/v2/${cleanCep}`,
      {},
      budget
    );
    if (brasilApi.status === 404) result = { notFound: true };
    else if (brasilApi.ok && brasilApi.data) {
      result = {
        street: String(brasilApi.data.street || '').trim(),
        neighborhood: String(brasilApi.data.neighborhood || '').trim(),
        localidade: String(brasilApi.data.city || '').trim(),
        uf: String(brasilApi.data.state || '').trim().toUpperCase(),
      };
    }
  }
  if (!result) return { unavailable: true };
  if (result.notFound || result.localidade) {
    cacheSet(cepCache, cleanCep, result, 24 * 60 * 60 * 1000);
  }
  return result;
}

// Valida um resultado do Google Geocoding contra o endereço oficial do CEP.
export function validateGoogleGeocodeResult(result, expected) {
  const loc = result?.geometry?.location;
  const lat = Number(loc?.lat);
  const lon = Number(loc?.lng);
  if (!isWithinRegion(lat, lon)) return null;

  const types = Array.isArray(result?.types) ? result.types : [];
  const locType = result?.geometry?.location_type || '';
  const isAddress = types.some((t) => ['street_address', 'premise', 'subpremise'].includes(t));
  const isRoute = types.includes('route');
  if (!isAddress && !isRoute) return null;
  if (locType === 'APPROXIMATE') return null;
  if (isRoute && !['GEOMETRIC_CENTER', 'RANGE_INTERPOLATED', 'ROOFTOP'].includes(locType)) {
    return null;
  }

  const components = Array.isArray(result?.address_components) ? result.address_components : [];
  const comp = (type) => components.find((c) => Array.isArray(c.types) && c.types.includes(type));
  const cityComp = comp('locality') || comp('administrative_area_level_2');
  if (cityComp) {
    if (!cityMatches(expected.city, cityComp.long_name)) return null;
  } else if (
    !normalizePlaceText(result?.formatted_address).includes(normalizePlaceText(expected.city))
  ) {
    return null;
  }
  const stateComp = comp('administrative_area_level_1');
  if (stateComp && !ufMatches(expected.uf, stateComp.short_name)) return null;
  const postalComp = comp('postal_code');
  if (postalComp && !cepMatches(expected.cep, postalComp.long_name)) return null;
  const routeComp = comp('route');
  if (routeComp) {
    if (!streetMatches(expected.street, routeComp.long_name)) return null;
  } else if (!streetMatches(expected.street, result?.formatted_address)) {
    return null;
  }
  return { lat, lon, precise: isAddress && locType !== 'GEOMETRIC_CENTER' };
}

// Entre os resultados validados, prefere o preciso (número da casa) ao
// centroide da rua — numa avenida longa o centroide erra a distância.
export function pickValidatedGeocode(candidates) {
  let fallback = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.precise) return candidate;
    if (!fallback) fallback = candidate;
  }
  return fallback;
}

async function geocodeWithGoogleMaps(queryText, expected, budget) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !queryText) return null;
  const cacheKey = `google:${queryText}`;
  const cached = cacheGet(geocodeCache, cacheKey);
  if (cached) return cached;

  // Sem restringir por postal_code: número fora do trecho daquele CEP
  // (avenida longa) retornava ZERO_RESULTS. A validação abaixo confere
  // cidade/UF/rua e área de CEP no resultado.
  const components = 'country:BR';
  const url =
    `https://maps.googleapis.com/maps/api/geocode/json` +
    `?address=${encodeURIComponent(queryText)}` +
    `&components=${encodeURIComponent(components)}&region=br&language=pt-BR&key=${encodeURIComponent(apiKey)}`;
  const { ok, data } = await fetchJsonWithBudget(url, {}, budget);
  if (!ok || !data) return null;
  if (data.status && data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
    console.warn('[shipping][google-geocode]', data.status);
    return null;
  }
  const results = Array.isArray(data.results) ? data.results : [];
  const validated = pickValidatedGeocode(
    results.map((result) => validateGoogleGeocodeResult(result, expected))
  );
  if (validated) cacheSet(geocodeCache, cacheKey, validated, 6 * 60 * 60 * 1000);
  return validated;
}

// Valida uma feature do Photon (OSM): só rua/casa, mesma cidade, mesma rua.
export function validatePhotonFeature(feature, expected) {
  const coords = feature?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!isWithinRegion(lat, lon)) return null;
  const props = feature?.properties || {};
  if (props.countrycode && String(props.countrycode).toUpperCase() !== 'BR') return null;
  const type = String(props.type || '').toLowerCase();
  const osmKey = String(props.osm_key || '').toLowerCase();
  if (!['house', 'street'].includes(type) && !['highway', 'building'].includes(osmKey)) {
    return null;
  }
  if (!cityMatches(expected.city, props.city || props.county)) return null;
  if (!ufMatches(expected.uf, props.state)) return null;
  if (!cepMatches(expected.cep, props.postcode)) return null;
  if (!streetMatches(expected.street, props.street || props.name)) return null;
  return { lat, lon, precise: type === 'house' };
}

async function geocodeWithPhoton(queryText, expected, budget) {
  const cacheKey = `photon:${queryText}`;
  const cached = cacheGet(geocodeCache, cacheKey);
  if (cached) return cached;
  const url =
    `https://photon.komoot.io/api/?q=${encodeURIComponent(queryText)}` +
    `&lat=${ORIGIN_COORDS.lat}&lon=${ORIGIN_COORDS.lon}&limit=6`;
  const { ok, data } = await fetchJsonWithBudget(url, {}, budget);
  if (!ok || !data) return null;
  const features = Array.isArray(data.features) ? data.features : [];
  const validated = pickValidatedGeocode(
    features.map((feature) => validatePhotonFeature(feature, expected))
  );
  if (validated) cacheSet(geocodeCache, cacheKey, validated, 6 * 60 * 60 * 1000);
  return validated;
}

// Valida um item do Nominatim (addressdetails=1): exige rua no endereço,
// mesma cidade/UF/CEP. Bairro/cidade como resultado é recusado.
export function validateNominatimItem(item, expected) {
  const lat = Number(item?.lat);
  const lon = Number(item?.lon);
  if (!isWithinRegion(lat, lon)) return null;
  const address = item?.address || {};
  if (!address.road) return null;
  const type = String(item?.type || '').toLowerCase();
  if (['city', 'town', 'village', 'suburb', 'neighbourhood', 'state', 'county'].includes(type)) {
    return null;
  }
  const city = address.city || address.town || address.municipality || address.village;
  if (!cityMatches(expected.city, city)) return null;
  if (!ufMatches(expected.uf, address.state)) return null;
  if (!cepMatches(expected.cep, address.postcode)) return null;
  if (!streetMatches(expected.street, address.road)) return null;
  return { lat, lon, precise: Boolean(address.house_number) };
}

async function geocodeWithNominatim(queryText, expected, budget) {
  const cacheKey = `nominatim:${queryText}`;
  const cached = cacheGet(geocodeCache, cacheKey);
  if (cached) return cached;
  const url =
    `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=br` +
    `&viewbox=-35.15,-7.45,-34.70,-6.90&bounded=1&limit=5&q=${encodeURIComponent(queryText)}`;
  const { ok, data } = await fetchJsonWithBudget(
    url,
    { headers: { 'User-Agent': 'DindinsGourmetSonhoRealizado/1.0' } },
    budget
  );
  if (!ok || !Array.isArray(data)) return null;
  const validated = pickValidatedGeocode(
    data.map((item) => validateNominatimItem(item, expected))
  );
  if (validated) cacheSet(geocodeCache, cacheKey, validated, 6 * 60 * 60 * 1000);
  return validated;
}

// Último recurso (relato do Luan, 2027-01-02): rua real que não existe no
// OSM (Photon/Nominatim) — ex.: Rua Susana Carreira Câmara de Mendonça,
// 58066-074, Muçumagro — e o Google não confirmou/indisponível. A
// AwesomeAPI devolve coordenadas do trecho do CEP; só aceitamos com CEP
// idêntico e rua/cidade/UF conferindo com o endereço oficial do CEP, na
// região da loja. É nível de trecho da rua, não do número — por isso só
// entra depois de Google/Photon/Nominatim falharem.
export function validateAwesomeCepResult(data, expected) {
  const lat = Number(data?.lat);
  const lon = Number(data?.lng);
  if (!isWithinRegion(lat, lon)) return null;
  const cep = String(data?.cep || '').replace(/\D/g, '');
  if (cep !== String(expected.cep || '').replace(/\D/g, '')) return null;
  if (!cityMatches(expected.city, data?.city)) return null;
  if (!ufMatches(expected.uf, data?.state)) return null;
  if (!streetMatches(expected.street, data?.address)) return null;
  return { lat, lon, precise: false };
}

async function geocodeWithAwesomeCep(expected, budget) {
  const cleanCep = String(expected.cep || '').replace(/\D/g, '');
  if (cleanCep.length !== 8) return null;
  const cacheKey = `awesomecep:${cleanCep}`;
  const cached = cacheGet(geocodeCache, cacheKey);
  if (cached) return cached;
  const { ok, data } = await fetchJsonWithBudget(
    `https://cep.awesomeapi.com.br/json/${cleanCep}`,
    {},
    budget
  );
  if (!ok || !data) return null;
  const validated = validateAwesomeCepResult(data, expected);
  if (validated) cacheSet(geocodeCache, cacheKey, validated, 6 * 60 * 60 * 1000);
  return validated;
}

function parseGoogleDurationSeconds(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d+(?:\.\d+)?)s$/);
  return match ? Math.round(Number(match[1])) : null;
}

// Rota Google só entre coordenadas já validadas (nunca geocodifica texto
// livre dentro da Routes API, onde a precisão não é conferível).
async function tryGoogleRoutesApi(destCoords, travelMode, budget) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !destCoords) return null;
  const waypoint = (point) => ({
    location: { latLng: { latitude: point.lat, longitude: point.lon } },
  });
  const { ok, status, data } = await fetchJsonWithBudget(
    'https://routes.googleapis.com/directions/v2:computeRoutes',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.staticDuration',
      },
      body: JSON.stringify({
        origin: waypoint(ORIGIN_COORDS),
        destination: waypoint(destCoords),
        travelMode,
        routingPreference: 'TRAFFIC_AWARE',
        languageCode: 'pt-BR',
        regionCode: 'BR',
      }),
    },
    budget,
    5000
  );
  if (!ok || !data) {
    if (status) console.warn(`[shipping][google-routes:${travelMode}]`, status);
    return null;
  }
  const route = data?.routes?.[0];
  if (!route || !Number.isFinite(route.distanceMeters)) return null;
  const durationSec = parseGoogleDurationSeconds(route.duration);
  const staticDurationSec = parseGoogleDurationSeconds(route.staticDuration) ?? durationSec;
  return {
    distanceKm: Number((route.distanceMeters / 1000).toFixed(3)),
    durationSec,
    staticDurationSec,
    travelModeUsed: travelMode,
    destCoords,
  };
}

async function drivingRouteFallback(destLat, destLon, budget) {
  const { ok, data } = await fetchJsonWithBudget(
    `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`,
    {},
    budget,
    5000
  );
  if (ok && data?.routes?.length > 0 && Number.isFinite(data.routes[0].distance)) {
    const durationSec = Number.isFinite(data.routes[0].duration)
      ? Math.round(data.routes[0].duration)
      : null;
    return {
      distanceKm: Number((data.routes[0].distance / 1000).toFixed(3)),
      durationSec,
      staticDurationSec: durationSec,
      travelModeUsed: 'OSRM',
      destCoords: { lat: destLat, lon: destLon },
    };
  }
  const km = Number(
    (haversineKm(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon) * 1.25).toFixed(3)
  );
  return {
    distanceKm: km,
    durationSec: null,
    staticDurationSec: null,
    travelModeUsed: 'HAVERSINE',
    destCoords: { lat: destLat, lon: destLon },
  };
}


// Regra de frete (pura, testável): grátis até 1 km SÓ na entrega agendada;
// Flash sempre cobra (base de R$ 5 + distância excedente + trânsito).
export function shippingPricing(distanceKm, deliveryMode, { durationSec = null, staticDurationSec = null, travelModeUsed = null } = {}) {
  const normalExtraKm = Math.max(0, distanceKm - FREE_RADIUS_KM);
  const normalFee =
    distanceKm <= FREE_RADIUS_KM ? 0 : Number((normalExtraKm * EXTRA_FEE_PER_KM).toFixed(2));

  const rawRatio =
    durationSec && staticDurationSec && staticDurationSec > 0 ? durationSec / staticDurationSec : 1;
  const trafficRatio = Number(Math.min(MAX_TRAFFIC_RATIO, Math.max(1, rawRatio)).toFixed(2));
  const rawExtraMin =
    durationSec && staticDurationSec ? Math.max(0, Math.round((durationSec - staticDurationSec) / 60)) : 0;
  const extraMin = Math.min(MAX_TRAFFIC_EXTRA_MIN, rawExtraMin);

  const trafficBonus = Number(
    Math.min(MAX_TRAFFIC_EXTRA_MIN * TRAFFIC_RATE_PER_EXTRA_MIN, extraMin * TRAFFIC_RATE_PER_EXTRA_MIN).toFixed(2)
  );
  const isPeakTraffic = trafficRatio >= 1.15 || extraMin >= 4;

  const flashFee = Number((normalFee + FLASH_EXTRA_BASE + trafficBonus).toFixed(2));
  const flashEstimateMin = Number(Math.max(normalFee + FLASH_EXTRA_BASE, flashFee - 1).toFixed(2));
  const flashEstimateMax = Number((flashFee + (isPeakTraffic ? 3.5 : 2)).toFixed(2));

  const durationMin = durationSec ? Math.max(1, Math.round(durationSec / 60)) : null;
  const staticDurationMin = staticDurationSec ? Math.max(1, Math.round(staticDurationSec / 60)) : null;

  return {
    distanceKm,
    normalFee,
    flashFee,
    fee: flashFee,
    durationMin,
    staticDurationMin,
    extraMin,
    trafficRatio,
    isPeakTraffic,
    flashEstimateMin,
    flashEstimateMax,
    travelModeUsed,
  };
}

function buildPricing(route, deliveryMode) {
  return shippingPricing(route.distanceKm, deliveryMode, route);
}

function getCachedShipping(cacheKey) {
  const entry = shippingCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    shippingCache.delete(cacheKey);
    return null;
  }
  return entry.value;
}

function setCachedShipping(cacheKey, value) {
  if (shippingCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = shippingCache.keys().next().value;
    if (oldestKey) shippingCache.delete(oldestKey);
  }
  shippingCache.set(cacheKey, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

// Cache compartilhado oportunista: usa o app Firebase já inicializado por
// _lib (importar _lib aqui criaria ciclo). Sem app/erro, só o cache local.
function sharedCacheRef(cacheKey) {
  try {
    const apps = getApps();
    if (!apps.length) return null;
    const docId = crypto.createHash('sha256').update(cacheKey).digest('hex');
    return getFirestore(apps[0]).collection('shipping_cache').doc(docId);
  } catch {
    return null;
  }
}

function validCachedRoute(value) {
  return Boolean(
    value &&
      value.base &&
      value.route &&
      Number.isFinite(Number(value.route.distanceKm)) &&
      typeof value.base.street === 'string' &&
      typeof value.base.city === 'string'
  );
}

async function getSharedCachedShipping(cacheKey) {
  const ref = sharedCacheRef(cacheKey);
  if (!ref) return null;
  try {
    const snap = await ref.get();
    if (!snap.exists) return null;
    const data = snap.data() || {};
    if (!validCachedRoute(data) || Date.now() > Number(data.expiresAtMs || 0)) return null;
    return { base: data.base, route: data.route };
  } catch {
    return null;
  }
}

async function setSharedCachedShipping(cacheKey, value) {
  const ref = sharedCacheRef(cacheKey);
  if (!ref || !validCachedRoute(value)) return;
  try {
    await ref.set({
      base: value.base,
      route: value.route,
      expiresAtMs: Date.now() + CACHE_TTL_MS,
      expireAt: new Date(Date.now() + 60 * 60 * 1000), // p/ política TTL
    });
  } catch {
    // cache é otimização, nunca bloqueia a cotação
  }
}

function outOfAreaResult() {
  return {
    ok: false,
    error: 'out_of_area',
    message: `Entregamos até ${MAX_DELIVERY_DISTANCE_KM} km da loja. Para esse endereço, escolha retirada no local.`,
  };
}


// Link de rota: origem e destino são ENDEREÇOS com número, nunca
// coordenadas cruas — o centroide da Rua Joaquim de Figueiredo Braga cai
// no nº 160 (digitando 272 o Maps mostrava 160) e a coordenada antiga da
// loja era rotulada como Rua Rosa Mística, 90, sendo o certo 33 (relatos
// do dono em 2026-12-28). O Maps interpola o número certo a partir do texto.
export function buildMapsRouteUrl(destinationAddress) {
  return (
    `https://www.google.com/maps/dir/?api=1` +
    `&origin=${encodeURIComponent(ORIGIN_ADDRESS)}` +
    `&destination=${encodeURIComponent(destinationAddress)}&travelmode=driving`
  );
}

export async function calculateShippingOnServer(input) {
  const opts = typeof input === 'object' && input !== null ? input : { cep: input };
  const cleanCep = String(opts.cep || '').replace(/\D/g, '').slice(0, 8);
  const houseNumber = String(opts.number || '').trim().slice(0, 30);
  const deliveryMode = 'flash'; // agendada removida (2027-01-02): cotação é sempre Flash

  if (cleanCep.length !== 8) {
    return { ok: false, error: 'invalid_cep', message: 'CEP inválido. Digite os 8 números.' };
  }
  if (!houseNumber) {
    return {
      ok: false,
      error: 'missing_number',
      message: 'Informe o número da casa ou apartamento antes de calcular o frete.',
    };
  }

  const declaredStreet = String(opts.street || '').trim().slice(0, 160);
  const declaredNeighborhood = String(opts.neighborhood || '').trim().slice(0, 100);
  const cacheKey = [
    cleanCep,
    houseNumber.toLowerCase(),
    normalizePlaceText(declaredStreet),
    normalizePlaceText(declaredNeighborhood),
  ].join(':');

  const fromCache = (cached) => {
    if (!cached) return null;
    if (cached.route.distanceKm > MAX_DELIVERY_DISTANCE_KM) return outOfAreaResult();
    const cachedQuery = `${cached.base.street}, ${cached.base.number}, ${cached.base.city}, ${formatCep(cached.base.cep || cleanCep)}, Brasil`;
    return {
      ...cached.base,
      mapsUrl: buildMapsRouteUrl(cachedQuery),
      deliveryMode,
      ...buildPricing(cached.route, deliveryMode),
    };
  };
  const localHit = fromCache(getCachedShipping(cacheKey));
  if (localHit) return localHit;
  const sharedCached = await getSharedCachedShipping(cacheKey);
  const sharedHit = fromCache(sharedCached);
  if (sharedHit) {
    setCachedShipping(cacheKey, sharedCached);
    return sharedHit;
  }

  // Orçamento duro de chamadas externas desta cotação (N6).
  const budget = createExternalBudget();

  const cepData = await lookupCep(cleanCep, budget);
  if (cepData?.notFound) {
    return {
      ok: false,
      error: 'cep_not_found',
      message: 'CEP não encontrado. Confira e tente novamente.',
    };
  }
  if (cepData?.unavailable || !cepData?.localidade) {
    return {
      ok: false,
      unavailable: true,
      error: 'cep_unavailable',
      message: 'Não foi possível consultar o CEP agora. Tente novamente em instantes.',
    };
  }

  // Rua/bairro/cidade oficiais vêm do CEP resolvido no servidor. Só quando o
  // CEP é genérico (sem rua na base) usamos a rua declarada — e ela precisa
  // ser confirmada pelo provedor na cidade do CEP (validadores acima).
  const street = cepData.street || declaredStreet;
  const neighborhood = cepData.neighborhood || declaredNeighborhood;
  const localidade = cepData.localidade;
  const uf = cepData.uf || '';
  const cepFmt = formatCep(cleanCep);
  const cityLabel = uf ? `${localidade} - ${uf}` : localidade;

  if (!street) {
    // Sem rua não há cotação precisa: centroide de bairro/cidade geraria
    // frete errado silencioso. Erro claro em vez disso (N6).
    return {
      ok: false,
      error: 'missing_street',
      message:
        'Informe a rua do endereço para calcular o frete (o CEP é genérico). Confira o CEP ou escolha retirada.',
    };
  }

  const expected = { street, city: localidade, uf, cep: cleanCep };
  const query = `${street}, ${houseNumber}, ${localidade}${uf ? ` - ${uf}` : ''}, ${cepFmt}, Brasil`;

  // Geocodificação validada: Google -> Photon -> Nominatim, dentro do
  // orçamento. Nenhum fallback aceita bairro/cidade ou outra cidade.
  const destCoords =
    (await geocodeWithGoogleMaps(query, expected, budget)) ||
    (await geocodeWithPhoton(query, expected, budget)) ||
    (await geocodeWithNominatim(query, expected, budget)) ||
    (await geocodeWithAwesomeCep(expected, budget));

  if (!destCoords) {
    return {
      ok: false,
      unavailable: true,
      error: 'geocode_failed',
      message:
        `Não foi possível confirmar "${street}, ${houseNumber}" em ${cityLabel} no mapa. ` +
        'Confira o número e o CEP do seu trecho da rua (avenidas longas têm CEP por trecho) ' +
        'ou fale com a loja no WhatsApp para a gente calcular o frete para você. ' +
        'Você também pode selecionar retirada no local.',
    };
  }

  // Rota entre coordenadas validadas: moto, carro, OSRM, Haversine.
  const routeMetrics =
    (await tryGoogleRoutesApi(destCoords, 'TWO_WHEELER', budget)) ||
    (await tryGoogleRoutesApi(destCoords, 'DRIVE', budget)) ||
    (await drivingRouteFallback(destCoords.lat, destCoords.lon, budget));

  if (!Number.isFinite(routeMetrics?.distanceKm)) {
    return {
      ok: false,
      unavailable: true,
      error: 'geocode_failed',
      message:
        'Não foi possível localizar a distância exata para este endereço no mapa. ' +
        'Confira o CEP e o número, fale com a loja no WhatsApp ou selecione retirada no local.',
    };
  }

  const mapsUrl = buildMapsRouteUrl(query);

  const base = {
    ok: true,
    cep: cleanCep,
    street,
    neighborhood,
    city: cityLabel,
    number: houseNumber,
    mapsUrl,
  };

  if (routeMetrics.distanceKm > MAX_DELIVERY_DISTANCE_KM) {
    setCachedShipping(cacheKey, { base, route: routeMetrics });
    await setSharedCachedShipping(cacheKey, { base, route: routeMetrics });
    return outOfAreaResult();
  }

  setCachedShipping(cacheKey, { base, route: routeMetrics });
  await setSharedCachedShipping(cacheKey, { base, route: routeMetrics });

  return { ...base, deliveryMode, ...buildPricing(routeMetrics, deliveryMode) };
}
