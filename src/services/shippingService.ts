// Coordenadas exatas da Rua Rosa Mística, 33 - Condomínio Bosque Tropical, Muçumagro, João Pessoa - PB
const ORIGIN_CEP = '58066126';
const ORIGIN_LABEL =
  'Condomínio Bosque Tropical, Rua Rosa Mística, 33, Muçumago, João Pessoa - PB, 58066-126, Brasil';
const ORIGIN_COORDS = {
  lat: -7.2150118,
  lon: -34.8373835,
};

const FREE_RADIUS_KM = 1;
const EXTRA_FEE_PER_KM = 2;

export interface ShippingResult {
  street: string;
  neighborhood: string;
  city: string;
  distanceKm: number;
  fee: number;
  mapsUrl?: string;
}

export interface ShippingInput {
  cep: string;
  number: string;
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

export async function calculateShippingByCep(input: string | ShippingInput): Promise<ShippingResult> {
  const opts: ShippingInput = typeof input === 'string' ? { cep: input, number: '' } : input;
  const cleanCep = opts.cep.replace(/\D/g, '');
  const houseNumber = opts.number.trim();

  if (cleanCep.length !== 8) {
    throw new Error('CEP inválido. Digite os 8 números.');
  }
  if (!houseNumber) {
    throw new Error('Informe o número da casa ou apartamento antes de calcular o frete.');
  }

  // Usa o cálculo oficial do servidor (suporta Google Maps API + Photon + Nominatim + OSRM)
  try {
    const res = await fetch('/api/place-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'calculate-shipping',
        cep: cleanCep,
        number: houseNumber,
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
  const destLabel = [street, houseNumber, neighborhood, localidade, uf, cleanCep, 'Brasil']
    .filter(Boolean)
    .join(', ');
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(ORIGIN_LABEL)}&destination=${encodeURIComponent(destLabel)}&travelmode=driving`;

  if (cleanCep === ORIGIN_CEP) {
    return {
      street: street || 'Rua Rosa Mística',
      neighborhood: neighborhood || 'Muçumago',
      city,
      distanceKm: 0,
      fee: 0,
      mapsUrl,
    };
  }

  const queries = [
    [street, houseNumber, neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '),
    [street, houseNumber, localidade, uf, 'Brasil'].filter(Boolean).join(', '),
    [street, localidade, uf, 'Brasil'].filter(Boolean).join(', '),
    [neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '),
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
  try {
    const routeRes = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`
    );
    const routeData = await routeRes.json();
    if (routeData.routes && routeData.routes.length > 0) {
      distanceKm = Number((routeData.routes[0].distance / 1000).toFixed(1));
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
  const fee =
    distanceKm <= FREE_RADIUS_KM ? 0 : Number((extraKm * EXTRA_FEE_PER_KM).toFixed(2));

  return {
    street,
    neighborhood,
    city,
    distanceKm,
    fee,
    mapsUrl,
  };
}
