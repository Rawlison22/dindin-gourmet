// Coordenadas exatas da Rua Rosa Mística, 33 - Condomínio Bosque Tropical, Muçumagro, João Pessoa - PB
import type { DeliveryMode } from '../types';

const ORIGIN_CEP = '58066126';
const ORIGIN_COORDS = {
  lat: -7.2150118,
  lon: -34.8373835,
};

const FREE_RADIUS_KM = 1;
const EXTRA_FEE_PER_KM = 2;
const FLASH_EXTRA_BASE = 5;

export const NIGHT_DELIVERY_SLOTS = ['19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00'] as const;

export interface ShippingResult {
  street: string;
  neighborhood: string;
  city: string;
  distanceKm: number;
  fee: number;
  normalFee: number;
  flashFee: number;
  flashEstimateMin: number;
  flashEstimateMax: number;
  durationMin: number | null;
  trafficRatio: number;
  isPeakTraffic: boolean;
  travelModeUsed?: string;
  mapsUrl?: string;
}

export interface ShippingInput {
  cep: string;
  number: string;
  deliveryMode?: Exclude<DeliveryMode, 'pickup'>;
  street?: string;
  neighborhood?: string;
  city?: string;
}

function calculateHaversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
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

function isWithinRegion(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    calculateHaversineKm(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, lat, lon) <= 150
  );
}

export async function lookupAddressByCep(
  rawCep: string
): Promise<{ street: string; neighborhood: string; city: string } | null> {
  const cleanCep = rawCep.replace(/\D/g, '');
  if (cleanCep.length !== 8) return null;
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.erro) return null;
    return {
      street: String(data.logradouro || '').trim(),
      neighborhood: String(data.bairro || '').trim(),
      city: `${data.localidade || 'João Pessoa'} - ${data.uf || 'PB'}`,
    };
  } catch {
    return null;
  }
}

export function getFortalezaTodayInfo(): { dateStr: string; minutesOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    minutesOfDay: Number(map.hour) * 60 + Number(map.minute),
  };
}

export function getAvailableNightSlots(dateStr: string): string[] {
  const { dateStr: todayStr, minutesOfDay } = getFortalezaTodayInfo();
  if (!dateStr || dateStr > todayStr) return [...NIGHT_DELIVERY_SLOTS];
  if (dateStr < todayStr) return [];
  return NIGHT_DELIVERY_SLOTS.filter((slot) => {
    const [h, m] = slot.split(':').map(Number);
    return h * 60 + m > minutesOfDay + 15;
  });
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function calculateShippingByCep(input: string | ShippingInput): Promise<ShippingResult> {
  const opts: ShippingInput = typeof input === 'string' ? { cep: input, number: '' } : input;
  const cleanCep = opts.cep.replace(/\D/g, '');
  const houseNumber = opts.number.trim();
  const deliveryMode: Exclude<DeliveryMode, 'pickup'> =
    opts.deliveryMode === 'scheduled' ? 'scheduled' : 'flash';

  if (cleanCep.length !== 8) {
    throw new Error('CEP inválido. Digite os 8 números.');
  }
  if (!houseNumber) {
    throw new Error('Informe o número da casa ou apartamento antes de calcular o frete.');
  }

  // Usa o cálculo oficial do servidor (Google Maps TWO_WHEELER/DRIVE + TRAFFIC_AWARE + cache curto)
  try {
    const res = await fetch('/api/place-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'calculate-shipping',
        cep: cleanCep,
        number: houseNumber,
        deliveryMode,
        street: opts.street,
        neighborhood: opts.neighborhood,
        city: opts.city,
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await res.json();
      if (res.ok && data?.ok) {
        return {
          street: data.street || '',
          neighborhood: data.neighborhood || '',
          city: data.city || 'João Pessoa - PB',
          distanceKm: Number(data.distanceKm),
          fee: Number(data.fee),
          normalFee: Number(data.normalFee),
          flashFee: Number(data.flashFee),
          flashEstimateMin: Number(data.flashEstimateMin),
          flashEstimateMax: Number(data.flashEstimateMax),
          durationMin: typeof data.durationMin === 'number' ? data.durationMin : null,
          trafficRatio: Number(data.trafficRatio || 1),
          isPeakTraffic: Boolean(data.isPeakTraffic),
          travelModeUsed: data.travelModeUsed,
          mapsUrl: data.mapsUrl,
        };
      }
      if (data?.error) {
        throw new Error(data.error);
      }
    }
  } catch (err) {
    if (err instanceof Error && !err.message.includes('Failed to fetch')) {
      throw err;
    }
  }

  // Fallback cliente caso o servidor local (vite dev sem /api) não responda
  const viaCepRes = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
  const viaCepData = await viaCepRes.json();
  if (viaCepData.erro) {
    throw new Error('CEP não encontrado.');
  }

  const street = String(viaCepData.logradouro || '').trim();
  const neighborhood = String(viaCepData.bairro || '').trim();
  const localidade = String(viaCepData.localidade || 'João Pessoa').trim();
  const uf = String(viaCepData.uf || 'PB').trim();
  const city = `${localidade} - ${uf}`;
  const cepFmt = `${cleanCep.slice(0, 5)}-${cleanCep.slice(5)}`;
  const streetQuery = [street ? `${street}, ${houseNumber}` : '', localidade, uf, cepFmt, 'Brasil']
    .filter(Boolean)
    .join(', ');
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(`${ORIGIN_COORDS.lat},${ORIGIN_COORDS.lon}`)}&destination=${encodeURIComponent(streetQuery)}&travelmode=driving`;

  if (cleanCep === ORIGIN_CEP) {
    const flashFee = FLASH_EXTRA_BASE;
    return {
      street: street || 'Rua Rosa Mística',
      neighborhood: neighborhood || 'Muçumago',
      city,
      distanceKm: 0,
      fee: deliveryMode === 'flash' ? flashFee : 0,
      normalFee: 0,
      flashFee,
      flashEstimateMin: flashFee,
      flashEstimateMax: flashFee + 2,
      durationMin: 3,
      trafficRatio: 1,
      isPeakTraffic: false,
      mapsUrl,
    };
  }

  const queries = [
    street ? `${street}, ${houseNumber}, ${localidade}, ${uf}, ${cepFmt}, Brasil` : '',
    street ? `${street}, ${houseNumber}, ${neighborhood}, ${localidade}, ${uf}, Brasil` : '',
    street ? `${street}, ${localidade}, ${uf}, Brasil` : '',
    neighborhood ? `${neighborhood}, ${localidade}, ${uf}, Brasil` : '',
  ].filter(Boolean);

  let destLat: number | null = null;
  let destLon: number | null = null;

  for (const q of queries) {
    try {
      const phoRes = await fetch(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${ORIGIN_COORDS.lat}&lon=${ORIGIN_COORDS.lon}&limit=5`
      );
      if (phoRes.ok) {
        const pho = await phoRes.json();
        const feat = (pho?.features || []).find((f: { geometry?: { coordinates?: number[] } }) => {
          const c = f?.geometry?.coordinates;
          return Array.isArray(c) && isWithinRegion(Number(c[1]), Number(c[0]));
        });
        if (feat) {
          destLon = Number(feat.geometry.coordinates[0]);
          destLat = Number(feat.geometry.coordinates[1]);
          break;
        }
      }
    } catch {
      // tenta próxima consulta
    }
  }

  if (destLat === null || destLon === null) {
    throw new Error(
      'Não foi possível localizar esse endereço no mapa. Confira o CEP e o número ou selecione retirada.'
    );
  }

  let distanceKm: number;
  let durationMin: number | null = null;
  try {
    const routeRes = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`
    );
    const routeData = await routeRes.json();
    if (routeData.routes && routeData.routes.length > 0) {
      distanceKm = Number((routeData.routes[0].distance / 1000).toFixed(1));
      if (Number.isFinite(routeData.routes[0].duration)) {
        durationMin = Math.max(1, Math.round(routeData.routes[0].duration / 60));
      }
    } else {
      distanceKm = Number(
        (calculateHaversineKm(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon) * 1.25).toFixed(1)
      );
    }
  } catch {
    distanceKm = Number(
      (calculateHaversineKm(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon) * 1.25).toFixed(1)
    );
  }

  const extraKm = Math.max(0, distanceKm - FREE_RADIUS_KM);
  const normalFee =
    distanceKm <= FREE_RADIUS_KM ? 0 : Number((extraKm * EXTRA_FEE_PER_KM).toFixed(2));
  const flashFee = Number((normalFee + FLASH_EXTRA_BASE).toFixed(2));

  const resolvedMapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(`${ORIGIN_COORDS.lat},${ORIGIN_COORDS.lon}`)}&destination=${encodeURIComponent(`${destLat},${destLon}`)}&travelmode=driving`;

  return {
    street,
    neighborhood,
    city,
    distanceKm,
    fee: deliveryMode === 'flash' ? flashFee : normalFee,
    normalFee,
    flashFee,
    flashEstimateMin: Math.max(FLASH_EXTRA_BASE, flashFee - 1),
    flashEstimateMax: flashFee + 2,
    durationMin,
    trafficRatio: 1,
    isPeakTraffic: false,
    mapsUrl: resolvedMapsUrl,
  };
}
