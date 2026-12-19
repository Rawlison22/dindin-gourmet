// Cálculo e conferência de frete no servidor a partir do Condomínio Bosque Tropical, Rua Rosa Mística, 33
const ORIGIN_CEP = '58066126';
const ORIGIN_LABEL =
  'Condomínio Bosque Tropical, Rua Rosa Mística, 33, Muçumago, João Pessoa - PB, 58066-126, Brasil';
const ORIGIN_COORDS = { lat: -7.2150118, lon: -34.8373835 };
const FREE_RADIUS_KM = 1;
const EXTRA_FEE_PER_KM = 2;
const MAX_REGION_DISTANCE_KM = 150;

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

async function tryGoogleMapsDistanceKm(destAddress) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !destAddress) return null;

  // 1. Google Maps Distance Matrix API
  try {
    const url =
      `https://maps.googleapis.com/maps/api/distancematrix/json` +
      `?origins=${encodeURIComponent(ORIGIN_LABEL)}` +
      `&destinations=${encodeURIComponent(destAddress)}` +
      `&mode=driving&language=pt-BR&region=br&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const element = data?.rows?.[0]?.elements?.[0];
      if (element?.status === 'OK' && Number.isFinite(element?.distance?.value)) {
        return Number((element.distance.value / 1000).toFixed(1));
      }
      if (data?.status && data.status !== 'OK') {
        console.warn('[shipping][google-distancematrix]', data.status, data.error_message || '');
      }
    }
  } catch (err) {
    console.warn('[shipping][google-distancematrix] erro:', err instanceof Error ? err.message : err);
  }

  // 2. Google Routes API v2 (projetos novos no Google Cloud)
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'routes.distanceMeters',
      },
      body: JSON.stringify({
        origin: { address: ORIGIN_LABEL },
        destination: { address: destAddress },
        travelMode: 'DRIVE',
        languageCode: 'pt-BR',
        regionCode: 'BR',
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const meters = data?.routes?.[0]?.distanceMeters;
      if (Number.isFinite(meters)) {
        return Number((meters / 1000).toFixed(1));
      }
    } else {
      const errData = await res.json().catch(() => null);
      console.warn('[shipping][google-routes]', res.status, errData?.error?.message || '');
    }
  } catch (err) {
    console.warn('[shipping][google-routes] erro:', err instanceof Error ? err.message : err);
  }

  return null;
}

async function geocodeWithGoogleMaps(queryText) {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || !queryText) return null;
  try {
    const url =
      `https://maps.googleapis.com/maps/api/geocode/json` +
      `?address=${encodeURIComponent(queryText)}` +
      `&region=br&language=pt-BR&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const loc = data?.results?.[0]?.geometry?.location;
    if (loc && isWithinRegion(Number(loc.lat), Number(loc.lng))) {
      return { lat: Number(loc.lat), lon: Number(loc.lng) };
    }
  } catch {
    return null;
  }
  return null;
}

async function geocodeWithPhoton(queryText, targetCity = '') {
  try {
    const url =
      `https://photon.komoot.io/api/?q=${encodeURIComponent(queryText)}` +
      `&lat=${ORIGIN_COORDS.lat}&lon=${ORIGIN_COORDS.lon}&limit=6`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const features = Array.isArray(data?.features) ? data.features : [];
    const normalizedCity = targetCity.toLowerCase();

    const valid = features.filter((f) => {
      const coords = f?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return false;
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      return isWithinRegion(lat, lon);
    });

    if (valid.length === 0) return null;
    const cityMatch = normalizedCity
      ? valid.find((f) => {
          const props = f?.properties || {};
          const hay = `${props.city || ''} ${props.county || ''} ${props.state || ''}`.toLowerCase();
          return hay.includes(normalizedCity) || hay.includes('paraíba');
        })
      : valid[0];
    const picked = cityMatch || valid[0];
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

async function resolveDestCoords({ street, number, neighborhood, localidade, uf }) {
  const candidates = [];
  if (street && number) {
    candidates.push([street, number, neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
    candidates.push([street, number, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
  }
  if (street) {
    candidates.push([street, neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
    candidates.push([street, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
  }
  if (neighborhood) {
    candidates.push([neighborhood, localidade, uf, 'Brasil'].filter(Boolean).join(', '));
  }

  const seen = new Set();
  for (const q of candidates) {
    if (!q || seen.has(q)) continue;
    seen.add(q);

    const fromGoogle = await geocodeWithGoogleMaps(q);
    if (fromGoogle) return fromGoogle;

    const fromPhoton = await geocodeWithPhoton(q, localidade);
    if (fromPhoton) return fromPhoton;

    const fromNominatim = await geocodeWithNominatim(q);
    if (fromNominatim) return fromNominatim;
  }
  return null;
}

async function drivingDistanceKm(destLat, destLon) {
  try {
    const routeRes = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`,
      { signal: AbortSignal.timeout(5000) }
    );
    const routeData = await routeRes.json().catch(() => ({}));
    if (routeData?.routes?.length > 0 && Number.isFinite(routeData.routes[0].distance)) {
      return Number((routeData.routes[0].distance / 1000).toFixed(1));
    }
  } catch {
    // fallback para Haversine corrigido abaixo
  }
  return Number((haversineKm(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon) * 1.25).toFixed(1));
}

export async function calculateShippingOnServer(input) {
  const opts = typeof input === 'object' && input !== null ? input : { cep: input };
  const cleanCep = String(opts.cep || '').replace(/\D/g, '').slice(0, 8);
  const houseNumber = String(opts.number || '').trim().slice(0, 30);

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

  const cepData = await lookupCep(cleanCep);
  if (cepData?.notFound) {
    return {
      ok: false,
      error: 'cep_not_found',
      message: 'CEP não encontrado. Confira e tente novamente.',
    };
  }
  if (cepData?.unavailable && !opts.street && !opts.neighborhood) {
    return {
      ok: false,
      unavailable: true,
      error: 'cep_unavailable',
      message: 'Não foi possível consultar o CEP agora. Tente novamente em instantes.',
    };
  }

  const street = cepData.street || String(opts.street || '').trim();
  const neighborhood = cepData.neighborhood || String(opts.neighborhood || '').trim();
  const localidade = cepData.localidade || 'João Pessoa';
  const uf = cepData.uf || 'PB';
  const cityLabel = `${localidade} - ${uf}`;
  const destLabel = [street, houseNumber, neighborhood, localidade, uf, cleanCep, 'Brasil']
    .filter(Boolean)
    .join(', ');
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(ORIGIN_LABEL)}&destination=${encodeURIComponent(destLabel)}&travelmode=driving`;

  if (cleanCep === ORIGIN_CEP) {
    return {
      ok: true,
      cep: cleanCep,
      street: street || 'Rua Rosa Mística',
      neighborhood: neighborhood || 'Muçumago',
      city: cityLabel,
      number: houseNumber,
      distanceKm: 0,
      fee: 0,
      mapsUrl,
    };
  }

  let distanceKm = await tryGoogleMapsDistanceKm(destLabel);

  if (distanceKm === null) {
    const destCoords = await resolveDestCoords({
      street,
      number: houseNumber,
      neighborhood,
      localidade,
      uf,
    });
    if (!destCoords) {
      return {
        ok: false,
        unavailable: true,
        error: 'geocode_failed',
        message:
          'Não foi possível localizar a distância exata para este endereço no mapa. Confira o CEP e o número ou selecione retirada.',
      };
    }
    distanceKm = await drivingDistanceKm(destCoords.lat, destCoords.lon);
  }

  const extraKm = Math.max(0, distanceKm - FREE_RADIUS_KM);
  const fee = distanceKm <= FREE_RADIUS_KM ? 0 : Number((extraKm * EXTRA_FEE_PER_KM).toFixed(2));

  return {
    ok: true,
    cep: cleanCep,
    street,
    neighborhood,
    city: cityLabel,
    number: houseNumber,
    distanceKm,
    fee,
    mapsUrl,
  };
}
