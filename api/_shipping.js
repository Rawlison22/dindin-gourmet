// Cálculo e conferência de frete no servidor a partir do Condomínio Bosque Tropical, Rua Rosa Mística, 33
const ORIGIN_CEP = '58066126';
const ORIGIN_ADDRESS = 'Rua Rosa Mística, 33, Muçumagro, João Pessoa - PB, 58066-126, Brasil';
const ORIGIN_COORDS = { lat: -7.2150118, lon: -34.8373835 };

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

// Cache curto (5 min) por CEP + número para economizar chamadas da API do Maps
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 300;
const shippingCache = new Map();
let cachedOriginCoords = null;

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

function parseGoogleDurationSeconds(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d+(?:\.\d+)?)s$/);
  return match ? Math.round(Number(match[1])) : null;
}

async function lookupCep(cleanCep) {
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`, {
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.erro) return { notFound: true };
      return {
        street: String(data.logradouro || '').trim(),
        neighborhood: String(data.bairro || '').trim(),
        localidade: String(data.localidade || '').trim(),
        uf: String(data.uf || '').trim(),
      };
    }
  } catch {
    // tenta fallback abaixo
  }

  try {
    const res = await fetch(`https://brasilapi.com.br/api/cep/v2/${cleanCep}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (res.status === 404) return { notFound: true };
    if (res.ok) {
      const data = await res.json();
      return {
        street: String(data.street || '').trim(),
        neighborhood: String(data.neighborhood || '').trim(),
        localidade: String(data.city || '').trim(),
        uf: String(data.state || '').trim(),
      };
    }
  } catch {
    // indisponível
  }

  return { unavailable: true };
}

function scoreGoogleGeocodeResult(result) {
  const loc = result?.geometry?.location;
  if (!loc || !isWithinRegion(Number(loc.lat), Number(loc.lng))) return -1;
  const locType = result?.geometry?.location_type || '';
  const types = Array.isArray(result?.types) ? result.types : [];
  let score = 0;
  if (locType === 'ROOFTOP') score += 50;
  else if (locType === 'RANGE_INTERPOLATED') score += 40;
  else if (locType === 'GEOMETRIC_CENTER') score += 25;
  else if (locType === 'APPROXIMATE') score += 5;

  if (types.includes('street_address') || types.includes('premise') || types.includes('subpremise')) {
    score += 30;
  } else if (types.includes('route')) {
    score += 20;
  } else if (types.includes('postal_code')) {
    score += 10;
  }
  if (!result.partial_match) score += 10;
  return score;
}

async function geocodeWithGoogleMaps(queryText, postalCodeDigits = '') {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !queryText) return null;
  try {
    const components = postalCodeDigits
      ? `&components=${encodeURIComponent(`country:BR|postal_code:${formatCep(postalCodeDigits)}`)}`
      : '&components=country:BR';
    const url =
      `https://maps.googleapis.com/maps/api/geocode/json` +
      `?address=${encodeURIComponent(queryText)}` +
      `${components}&region=br&language=pt-BR&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data?.status && data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      console.warn('[shipping][google-geocode]', data.status, data.error_message || '');
      return null;
    }
    const results = Array.isArray(data?.results) ? data.results : [];
    let best = null;
    let bestScore = -1;
    for (const r of results) {
      const s = scoreGoogleGeocodeResult(r);
      if (s > bestScore) {
        bestScore = s;
        best = r;
      }
    }
    if (!best || bestScore < 20) return null; // exige nível de rua/número/CEP (recusa centro genérico de bairro)
    return {
      lat: Number(best.geometry.location.lat),
      lon: Number(best.geometry.location.lng),
      formattedAddress: best.formatted_address || '',
      precise: bestScore >= 60,
    };
  } catch {
    return null;
  }
}

async function getOriginPoint() {
  if (cachedOriginCoords) return cachedOriginCoords;
  const fromGoogle = await geocodeWithGoogleMaps(ORIGIN_ADDRESS, ORIGIN_CEP);
  if (fromGoogle) {
    cachedOriginCoords = { lat: fromGoogle.lat, lon: fromGoogle.lon };
    return cachedOriginCoords;
  }
  return ORIGIN_COORDS;
}

function buildWaypoint(point) {
  if (point && Number.isFinite(point.lat) && Number.isFinite(point.lon)) {
    return { location: { latLng: { latitude: point.lat, longitude: point.lon } } };
  }
  return { address: String(point || '') };
}

async function tryGoogleRoutesApi(originPoint, destPoint, travelMode) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !destPoint) return null;

  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'routes.distanceMeters,routes.duration,routes.staticDuration,routes.legs.endLocation,geocodingResults',
      },
      body: JSON.stringify({
        origin: buildWaypoint(originPoint),
        destination: buildWaypoint(destPoint),
        travelMode,
        routingPreference: 'TRAFFIC_AWARE',
        languageCode: 'pt-BR',
        regionCode: 'BR',
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      console.warn(`[shipping][google-routes:${travelMode}]`, res.status, errData?.error?.message || '');
      return null;
    }
    const data = await res.json().catch(() => null);
    const route = data?.routes?.[0];
    if (!route || !Number.isFinite(route.distanceMeters)) return null;

    // Se a geocodificação interna da Routes API caiu num conjunto/bairro genérico ao enviar texto, descarta para tentar coordenada exata da rua
    const destGeo = data?.geocodingResults?.destination;
    const destTypes = Array.isArray(destGeo?.type) ? destGeo.type : [];
    const isWaypointAddress = typeof destPoint === 'string';
    if (
      isWaypointAddress &&
      destTypes.length > 0 &&
      !destTypes.some((t) =>
        ['street_address', 'premise', 'subpremise', 'route', 'intersection', 'postal_code'].includes(t)
      )
    ) {
      console.warn('[shipping][google-routes] destino genérico:', destTypes.join(','));
      return null;
    }

    const endLatLng = route?.legs?.[0]?.endLocation?.latLng;
    const durationSec = parseGoogleDurationSeconds(route.duration);
    const staticDurationSec = parseGoogleDurationSeconds(route.staticDuration) ?? durationSec;
    return {
      distanceKm: Number((route.distanceMeters / 1000).toFixed(1)),
      durationSec,
      staticDurationSec,
      travelModeUsed: travelMode,
      destCoords:
        Number.isFinite(endLatLng?.latitude) && Number.isFinite(endLatLng?.longitude)
          ? { lat: Number(endLatLng.latitude), lon: Number(endLatLng.longitude) }
          : null,
    };
  } catch (err) {
    console.warn(`[shipping][google-routes:${travelMode}] erro:`, err instanceof Error ? err.message : err);
    return null;
  }
}

async function tryGoogleDistanceMatrix(originPoint, destPoint) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !destPoint) return null;

  const originStr =
    typeof originPoint === 'object' ? `${originPoint.lat},${originPoint.lon}` : String(originPoint);
  const destStr =
    typeof destPoint === 'object' ? `${destPoint.lat},${destPoint.lon}` : String(destPoint);

  try {
    const url =
      `https://maps.googleapis.com/maps/api/distancematrix/json` +
      `?origins=${encodeURIComponent(originStr)}` +
      `&destinations=${encodeURIComponent(destStr)}` +
      `&mode=driving&departure_time=now&traffic_model=best_guess` +
      `&language=pt-BR&region=br&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const element = data?.rows?.[0]?.elements?.[0];
    if (element?.status === 'OK' && Number.isFinite(element?.distance?.value)) {
      const staticDurationSec = Number.isFinite(element?.duration?.value)
        ? Math.round(element.duration.value)
        : null;
      const durationSec = Number.isFinite(element?.duration_in_traffic?.value)
        ? Math.round(element.duration_in_traffic.value)
        : staticDurationSec;
      return {
        distanceKm: Number((element.distance.value / 1000).toFixed(1)),
        durationSec,
        staticDurationSec,
        travelModeUsed: 'DRIVE',
      };
    }
    if (data?.status && data.status !== 'OK') {
      console.warn('[shipping][google-distancematrix]', data.status, data.error_message || '');
    }
  } catch (err) {
    console.warn('[shipping][google-distancematrix] erro:', err instanceof Error ? err.message : err);
  }
  return null;
}

async function tryGoogleMapsRouteWithPoint(originPoint, destPoint) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !destPoint) return null;

  const moto = await tryGoogleRoutesApi(originPoint, destPoint, 'TWO_WHEELER');
  if (moto) return moto;

  const carRoutes = await tryGoogleRoutesApi(originPoint, destPoint, 'DRIVE');
  if (carRoutes) return carRoutes;

  return tryGoogleDistanceMatrix(originPoint, destPoint);
}

async function geocodeWithPhoton(queryText, targetCity = '', expectedStreet = '') {
  try {
    const url =
      `https://photon.komoot.io/api/?q=${encodeURIComponent(queryText)}` +
      `&lat=${ORIGIN_COORDS.lat}&lon=${ORIGIN_COORDS.lon}&limit=6`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const features = Array.isArray(data?.features) ? data.features : [];
    const normalizedCity = targetCity.toLowerCase();
    const streetToken = expectedStreet.toLowerCase().replace(/^(rua|avenida|av\.?|travessa|alameda)\s+/i, '').trim();

    const valid = features.filter((f) => {
      const coords = f?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return false;
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      return isWithinRegion(lat, lon);
    });

    if (valid.length === 0) return null;
    const streetMatch = streetToken
      ? valid.find((f) => {
          const props = f?.properties || {};
          const name = `${props.name || ''} ${props.street || ''}`.toLowerCase();
          return name.includes(streetToken);
        })
      : null;
    const cityMatch = normalizedCity
      ? valid.find((f) => {
          const props = f?.properties || {};
          const hay = `${props.city || ''} ${props.county || ''} ${props.state || ''}`.toLowerCase();
          return hay.includes(normalizedCity) || hay.includes('paraíba');
        })
      : null;
    const picked = streetMatch || cityMatch || valid[0];
    return {
      lon: Number(picked.geometry.coordinates[0]),
      lat: Number(picked.geometry.coordinates[1]),
    };
  } catch {
    return null;
  }
}

async function geocodeWithNominatim(queryText) {
  try {
    const url =
      `https://nominatim.openstreetmap.org/search?format=json&countrycodes=br` +
      `&viewbox=-35.15,-7.45,-34.70,-6.90&bounded=1&limit=3&q=${encodeURIComponent(queryText)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'DindinsGourmetSonhoRealizado/1.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => []);
    if (!Array.isArray(data)) return null;
    for (const item of data) {
      const lat = parseFloat(item.lat);
      const lon = parseFloat(item.lon);
      if (isWithinRegion(lat, lon)) {
        return { lat, lon };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveDestCoords({ street, number, neighborhood, localidade, uf, cep }) {
  const cepFmt = formatCep(cep);
  const candidates = [];
  if (street && number) {
    // Prioriza rua + número + cidade + CEP sem o nome do bairro (evita que bairros como "Valentina de Figueiredo" puxem pro centro do conjunto)
    candidates.push([`${street}, ${number}`, localidade, uf, cepFmt, 'Brasil'].filter(Boolean).join(', '));
    candidates.push([`${street}, ${number}`, neighborhood, localidade, uf, cepFmt, 'Brasil'].filter(Boolean).join(', '));
  }
  if (street) {
    candidates.push([street, localidade, uf, cepFmt, 'Brasil'].filter(Boolean).join(', '));
    candidates.push([street, neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
  }
  if (neighborhood) {
    candidates.push([neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
  }

  const seen = new Set();
  for (const q of candidates) {
    if (!q || seen.has(q)) continue;
    seen.add(q);

    const fromGoogle = await geocodeWithGoogleMaps(q, cep);
    if (fromGoogle) return fromGoogle;

    const fromPhoton = await geocodeWithPhoton(q, localidade, street);
    if (fromPhoton) return fromPhoton;

    const fromNominatim = await geocodeWithNominatim(q);
    if (fromNominatim) return fromNominatim;
  }
  return null;
}

async function drivingRouteFallback(originPoint, destLat, destLon) {
  try {
    const routeRes = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${originPoint.lon},${originPoint.lat};${destLon},${destLat}?overview=false`,
      { signal: AbortSignal.timeout(5000) }
    );
    const routeData = await routeRes.json().catch(() => ({}));
    if (routeData?.routes?.length > 0 && Number.isFinite(routeData.routes[0].distance)) {
      const durationSec = Number.isFinite(routeData.routes[0].duration)
        ? Math.round(routeData.routes[0].duration)
        : null;
      return {
        distanceKm: Number((routeData.routes[0].distance / 1000).toFixed(1)),
        durationSec,
        staticDurationSec: durationSec,
        travelModeUsed: 'OSRM',
        destCoords: { lat: destLat, lon: destLon },
      };
    }
  } catch {
    // fallback para Haversine corrigido abaixo
  }
  const km = Number((haversineKm(originPoint.lat, originPoint.lon, destLat, destLon) * 1.25).toFixed(1));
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
    fee: deliveryMode === 'flash' ? flashFee : normalFee,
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

function outOfAreaResult() {
  return {
    ok: false,
    error: 'out_of_area',
    message: `Entregamos até ${MAX_DELIVERY_DISTANCE_KM} km da loja. Para esse endereço, escolha retirada no local.`,
  };
}

export async function calculateShippingOnServer(input) {
  const opts = typeof input === 'object' && input !== null ? input : { cep: input };
  const cleanCep = String(opts.cep || '').replace(/\D/g, '').slice(0, 8);
  const houseNumber = String(opts.number || '').trim().slice(0, 30);
  const deliveryMode = opts.deliveryMode === 'scheduled' ? 'scheduled' : 'flash';

  if (cleanCep.length !== 8) {
    return {
      ok: false,
      error: 'invalid_cep',
      message: 'CEP inválido. Digite os 8 números.',
    };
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
    declaredStreet.toLowerCase(),
    declaredNeighborhood.toLowerCase(),
  ].join(':');
  const cachedRoute = getCachedShipping(cacheKey);
  if (cachedRoute) {
    if (cachedRoute.route.distanceKm > MAX_DELIVERY_DISTANCE_KM) return outOfAreaResult();
    const pricing = buildPricing(cachedRoute.route, deliveryMode);
    return {
      ...cachedRoute.base,
      deliveryMode,
      ...pricing,
    };
  }

  const cepData = await lookupCep(cleanCep);
  if (cepData?.notFound) {
    return {
      ok: false,
      error: 'cep_not_found',
      message: 'CEP não encontrado. Confira e tente novamente.',
    };
  }
  if (cepData?.unavailable || !cepData?.localidade) {
    // Sem resolver o CEP no servidor não dá para confiar no endereço
    // declarado pelo cliente (bypass de frete A1): pede para tentar de novo.
    return {
      ok: false,
      unavailable: true,
      error: 'cep_unavailable',
      message: 'Não foi possível consultar o CEP agora. Tente novamente em instantes.',
    };
  }

  // Rua/bairro/cidade oficiais vêm do CEP resolvido no servidor e sobrescrevem
  // o que o cliente declarou. Só quando o CEP é genérico (sem rua/bairro na
  // base) usamos o texto do cliente — e é esse mesmo texto que é geocodificado
  // com restrição do CEP, então frete e endereço gravado continuam casando.
  const street = cepData.street || declaredStreet;
  const neighborhood = cepData.neighborhood || declaredNeighborhood;
  const localidade = cepData.localidade;
  const uf = cepData.uf || 'PB';
  const cepFmt = formatCep(cleanCep);
  const cityLabel = `${localidade} - ${uf}`;

  // Endereço sem bairro primeiro evita que o Google Maps trave no centro genérico do conjunto (ex: Conjunto Valentina Figueiredo I)
  const exactGoogleQuery = street
    ? `${street}, ${houseNumber}, ${localidade} - ${uf}, ${cepFmt}, Brasil`
    : [neighborhood, localidade, uf, cepFmt, 'Brasil'].filter(Boolean).join(', ');

  let routeMetrics;
  let resolvedOrigin = ORIGIN_COORDS;
  let finalDestCoords = null;

  // Sem atalho para CEP igual ao da loja: a distância é sempre calculada pelo
  // endereço real (rua + número), senão CEP da loja + endereço distante no
  // texto virava frete grátis (A1).
  {
    resolvedOrigin = await getOriginPoint();

    // 1. Tenta Google Geocoding (ROOFTOP/RANGE_INTERPOLATED sem nome do bairro para não puxar pro centro do conjunto)
    const googleExact = await geocodeWithGoogleMaps(exactGoogleQuery, cleanCep);
    if (googleExact) {
      finalDestCoords = { lat: googleExact.lat, lon: googleExact.lon };
      routeMetrics = await tryGoogleMapsRouteWithPoint(resolvedOrigin, finalDestCoords);
      if (!routeMetrics) {
        routeMetrics = await drivingRouteFallback(resolvedOrigin, finalDestCoords.lat, finalDestCoords.lon);
      }
    } else {
      // 2. Tenta Routes API v2 com endereço formatado sem bairro (Rua, Nº, Cidade - UF, CEP-xxx); recusa centro genérico de bairro
      routeMetrics = await tryGoogleMapsRouteWithPoint(resolvedOrigin, exactGoogleQuery);
      if (routeMetrics?.destCoords) {
        finalDestCoords = routeMetrics.destCoords;
      }

      // 3. Se Routes API não resolveu ou caiu em bairro genérico, usa Photon/Nominatim (nível de rua) + Routes/OSRM
      if (!routeMetrics) {
        const osmCoords = await resolveDestCoords({
          street,
          number: houseNumber,
          neighborhood,
          localidade,
          uf,
          cep: cleanCep,
        });
        if (!osmCoords) {
          return {
            ok: false,
            unavailable: true,
            error: 'geocode_failed',
            message:
              'Não foi possível localizar a distância exata para este endereço no mapa. Confira o CEP e o número ou selecione retirada.',
          };
        }
        finalDestCoords = { lat: osmCoords.lat, lon: osmCoords.lon };
        routeMetrics = await tryGoogleMapsRouteWithPoint(resolvedOrigin, finalDestCoords);
        if (!routeMetrics) {
          routeMetrics = await drivingRouteFallback(resolvedOrigin, finalDestCoords.lat, finalDestCoords.lon);
        }
      }
    }
  }

  const originForUrl = `${resolvedOrigin.lat},${resolvedOrigin.lon}`;
  const destForUrl = finalDestCoords
    ? `${finalDestCoords.lat},${finalDestCoords.lon}`
    : exactGoogleQuery;
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(originForUrl)}&destination=${encodeURIComponent(destForUrl)}&travelmode=driving`;

  if (!Number.isFinite(routeMetrics?.distanceKm)) {
    return {
      ok: false,
      unavailable: true,
      error: 'geocode_failed',
      message:
        'Não foi possível localizar a distância exata para este endereço no mapa. Confira o CEP e o número ou selecione retirada.',
    };
  }
  if (routeMetrics.distanceKm > MAX_DELIVERY_DISTANCE_KM) {
    setCachedShipping(cacheKey, { base: { ok: false }, route: routeMetrics });
    return outOfAreaResult();
  }

  const base = {
    ok: true,
    cep: cleanCep,
    street,
    neighborhood,
    city: cityLabel,
    number: houseNumber,
    mapsUrl,
  };

  setCachedShipping(cacheKey, { base, route: routeMetrics });

  const pricing = buildPricing(routeMetrics, deliveryMode);
  return {
    ...base,
    deliveryMode,
    ...pricing,
  };
}
