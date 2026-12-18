// Cálculo e conferência de frete no servidor (ViaCEP + Nominatim + OSRM com fallback Haversine)
const ORIGIN_CEP = '58066126';
const ORIGIN_COORDS = { lat: -7.2116, lon: -34.8419 };
const FREE_RADIUS_KM = 1;
const EXTRA_FEE_PER_KM = 2;

function calculateHaversine(lat1, lon1, lat2, lon2) {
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
  return Number((R * c * 1.2).toFixed(1));
}

export async function calculateShippingOnServer(rawCep) {
  const cleanCep = String(rawCep || '').replace(/\D/g, '').slice(0, 8);
  if (cleanCep.length !== 8) {
    return { error: 'invalid_cep' };
  }

  if (cleanCep === ORIGIN_CEP) {
    return {
      ok: true,
      cep: cleanCep,
      distanceKm: 0,
      fee: 0,
    };
  }

  let viaCepData;
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ok: false, unavailable: true };
    viaCepData = await res.json();
  } catch {
    return { ok: false, unavailable: true };
  }

  if (viaCepData?.erro) {
    return { error: 'cep_not_found' };
  }

  const street = viaCepData.logradouro || '';
  const neighborhood = viaCepData.bairro || '';
  const city = viaCepData.localidade || '';
  const uf = viaCepData.uf || '';

  let distanceKm = 2.0;
  try {
    const query = encodeURIComponent(`${street}, ${neighborhood}, ${city}, ${uf}, Brasil`);
    const geoRes = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&q=${query}&limit=1`,
      {
        headers: { 'User-Agent': 'DindinsGourmetSonhoRealizado/1.0' },
        signal: AbortSignal.timeout(4000),
      }
    );
    const geoData = await geoRes.json().catch(() => []);
    if (Array.isArray(geoData) && geoData.length > 0) {
      const destLat = parseFloat(geoData[0].lat);
      const destLon = parseFloat(geoData[0].lon);
      if (Number.isFinite(destLat) && Number.isFinite(destLon)) {
        try {
          const routeRes = await fetch(
            `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`,
            { signal: AbortSignal.timeout(4000) }
          );
          const routeData = await routeRes.json().catch(() => ({}));
          if (routeData?.routes?.length > 0) {
            distanceKm = Number((routeData.routes[0].distance / 1000).toFixed(1));
          } else {
            distanceKm = calculateHaversine(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon);
          }
        } catch {
          distanceKm = calculateHaversine(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon);
        }
      }
    }
  } catch {
    return { ok: false, unavailable: true };
  }

  const extraKm = Math.max(0, distanceKm - FREE_RADIUS_KM);
  const fee = distanceKm <= FREE_RADIUS_KM ? 0 : Number((extraKm * EXTRA_FEE_PER_KM).toFixed(2));
  return {
    ok: true,
    cep: cleanCep,
    street,
    neighborhood,
    city: `${city} - ${uf}`,
    distanceKm,
    fee,
  };
}
