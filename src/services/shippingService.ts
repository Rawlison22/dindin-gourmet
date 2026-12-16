// Coordenadas exatas da Rua Rosa Mística, 33 - Condomínio Bosque Tropical, Valentina/Muçumago, João Pessoa - PB
const ORIGIN_CEP = '58066126';
const ORIGIN_COORDS = {
  lat: -7.2116,
  lon: -34.8419,
};

const FREE_RADIUS_KM = 1;
const EXTRA_FEE_PER_KM = 2;

export interface ShippingResult {
  street: string;
  neighborhood: string;
  city: string;
  distanceKm: number;
  fee: number;
}

export async function calculateShippingByCep(rawCep: string): Promise<ShippingResult> {
  const cleanCep = rawCep.replace(/\D/g, '');
  if (cleanCep.length !== 8) {
    throw new Error('CEP inválido. Digite os 8 números.');
  }

  // 1. Busca endereço no ViaCEP
  const viaCepRes = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
  const viaCepData = await viaCepRes.json();

  if (viaCepData.erro) {
    throw new Error('CEP não encontrado.');
  }

  const street = viaCepData.logradouro || '';
  const neighborhood = viaCepData.bairro || '';
  const city = `${viaCepData.localidade} - ${viaCepData.uf}`;

  // Se for o próprio CEP de origem (Condomínio Bosque Tropical - 58066-126), distância é 0 km e frete grátis
  if (cleanCep === ORIGIN_CEP) {
    return {
      street: street || 'Rua Rosa Mística',
      neighborhood: neighborhood || 'Muçumago',
      city,
      distanceKm: 0,
      fee: 0,
    };
  }

  // 2. Geocodificação do destino (Nominatim OpenStreetMap)
  const query = encodeURIComponent(
    `${street}, ${neighborhood}, ${viaCepData.localidade}, ${viaCepData.uf}, Brasil`
  );
  const geoRes = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&q=${query}&limit=1`
  );
  const geoData = await geoRes.json();

  let distanceKm = 2.0;

  if (geoData && geoData.length > 0) {
    const destLat = parseFloat(geoData[0].lat);
    const destLon = parseFloat(geoData[0].lon);

    // 3. Cálculo de rota real via OSRM
    try {
      const routeRes = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`
      );
      const routeData = await routeRes.json();

      if (routeData.routes && routeData.routes.length > 0) {
        const meters = routeData.routes[0].distance;
        distanceKm = Number((meters / 1000).toFixed(1));
      }
    } catch {
      distanceKm = calculateHaversine(ORIGIN_COORDS.lat, ORIGIN_COORDS.lon, destLat, destLon);
    }
  }

  // Regra de negócio: Até 1 km = Grátis. Acima de 1 km = R$ 2,00 por km excedente.
  const extraKm = Math.max(0, distanceKm - FREE_RADIUS_KM);
  const fee =
    distanceKm <= FREE_RADIUS_KM ? 0 : Number((extraKm * EXTRA_FEE_PER_KM).toFixed(2));

  return {
    street,
    neighborhood,
    city,
    distanceKm,
    fee,
  };
}

function calculateHaversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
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
