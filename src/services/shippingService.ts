// Coordenadas exatas da Rua Rosa Mística, 33 - Condomínio Bosque Tropical, Muçumagro, João Pessoa - PB
import type { DeliveryMode } from '../types';

const ORIGIN_CEP = '58066126';
// Coordenadas do Residencial Bosque Tropical (Rua Rosa Mística, 33). As
// anteriores caíam num ponto que o Google Maps rotula como nº 90.
const ORIGIN_COORDS = {
  lat: -7.214565,
  lon: -34.837685,
};
const ORIGIN_ADDRESS = 'Rua Rosa Mística, 33, Muçumagro, João Pessoa - PB, 58066-126, Brasil';

const FREE_RADIUS_KM = 1;
// Mesmo teto do servidor (api/_shipping.js MAX_DELIVERY_DISTANCE_KM): o
// fallback do navegador também recusa acima disso, sem cotar frete fora
// da área de entrega.
export const MAX_DELIVERY_DISTANCE_KM = 30;

export function deliveryDistanceError(distanceKm: number): string | null {
  return Number.isFinite(distanceKm) && distanceKm > MAX_DELIVERY_DISTANCE_KM
    ? `Entregamos até ${MAX_DELIVERY_DISTANCE_KM} km da loja. Para esse endereço, escolha retirada no local.`
    : null;
}
const EXTRA_FEE_PER_KM = 2;
const FLASH_EXTRA_BASE = 5;

// ---------- Utilidades puras do checkout (testáveis, sem dependências) ----------

// Regra do dono (2027-01-02): só Flash e Retirada. A Flash sempre cobra
// (base de R$ 5,00 + distância excedente); retirada sem taxa.
export const SHIPPING_RULES = {
  freeRadiusKm: FREE_RADIUS_KM,
  extraFeePerKm: EXTRA_FEE_PER_KM,
  flashExtraBase: FLASH_EXTRA_BASE,
} as const;

export function feeForMode(
  quote: Pick<ShippingResult, 'normalFee' | 'flashFee'>,
  mode: DeliveryMode
): number {
  if (mode === 'pickup') return 0;
  return quote.flashFee;
}

// Snapshot da cotação: se CEP/número/modalidade/endereço mudarem durante o
// cálculo, a resposta antiga é descartada (A14).
export interface QuoteSnapshotInput {
  cep: string;
  number: string;
  deliveryMode: DeliveryMode;
  street?: string;
  neighborhood?: string;
  city?: string;
}

export function quoteSnapshotKey(input: QuoteSnapshotInput): string {
  const norm = (v?: string) => (v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return [
    input.cep.replace(/\D/g, ''),
    norm(input.number),
    input.deliveryMode,
    norm(input.street),
    norm(input.neighborhood),
    norm(input.city),
  ].join('|');
}

// Busca sem acento e com vários termos: "maracuja ninho" acha "Maracujá com Ninho".
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

// Alias de busca (QA ao vivo): quem digita "nutella" acha o produto gravado
// como "Nutela" (e vice-versa) sem renomear nada no banco.
const SEARCH_ALIASES: Record<string, string> = { nutella: 'nutela' };

export function canonicalSearchText(value: string): string {
  return normalizeSearchText(value)
    .split(/\s+/)
    .map((term) => SEARCH_ALIASES[term] ?? term)
    .join(' ');
}

export function matchesSearch(query: string, ...fields: (string | undefined)[]): boolean {
  const terms = canonicalSearchText(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = canonicalSearchText(fields.filter(Boolean).join(' '));
  return terms.every((term) => haystack.includes(term));
}

// Chave do endereço cotado (sem modalidade): trocar Flash <-> Retirada
// reusa a mesma cotação do endereço (F5).
export function addressQuoteKey(input: Omit<QuoteSnapshotInput, 'deliveryMode'>): string {
  return quoteSnapshotKey({ ...input, deliveryMode: 'flash' }).split('|').filter((_, i) => i !== 2).join('|');
}

// Autopreenchimento pelo CEP (QA desktop): aplicar o endereço sugerido sem
// sobrescrever edição manual e LIMPAR os erros de validação dos campos que
// ficaram preenchidos — antes a rua preenchida continuava marcada inválida
// ("Informe a rua.") até a pessoa redigitar.
export interface AddressFields {
  street: string;
  neighborhood: string;
  city: string;
}

export interface ManualAddressFlags {
  street: boolean;
  neighborhood: boolean;
  city: boolean;
}

export function mergeLookedUpAddress(
  prev: AddressFields,
  addr: AddressFields,
  manual: ManualAddressFlags
): { next: AddressFields; differs: boolean } {
  const differs = Boolean(
    (manual.street && addr.street && addr.street !== prev.street) ||
      (manual.neighborhood && addr.neighborhood && addr.neighborhood !== prev.neighborhood) ||
      (manual.city && addr.city && addr.city !== prev.city)
  );
  return {
    differs,
    next: {
      street: manual.street && prev.street ? prev.street : addr.street || prev.street,
      neighborhood:
        manual.neighborhood && prev.neighborhood
          ? prev.neighborhood
          : addr.neighborhood || prev.neighborhood,
      city: manual.city && prev.city ? prev.city : addr.city || prev.city,
    },
  };
}

// Remove os erros dos campos de endereço que estão preenchidos; mantém os
// demais (nome, WhatsApp, número etc.) intactos.
export function clearedAddressErrors(
  errors: Record<string, string>,
  address: AddressFields
): Record<string, string> {
  const next = { ...errors };
  if (address.street.trim()) delete next.street;
  if (address.neighborhood.trim()) delete next.neighborhood;
  if (address.city.trim()) delete next.city;
  return next;
}

export interface AddressProfileFields extends AddressFields {
  cep: string;
  number: string;
}

// Invariante da tela (regressão QA ao vivo pós-PR #4): erro de campo de
// endereço só pode existir enquanto o campo estiver vazio/inválido. O helper
// pontual do autopreenchimento não bastou em produção — os erros gerados ao
// clicar "Calcular Frete" com campos vazios continuaram exibidos mesmo depois
// de o CEP preencher rua/bairro e de o frete calcular. Reconciliar os erros
// contra o perfil ATUAL a cada render/efeito cobre qualquer caminho de
// preenchimento (digitação do CEP, blur/Enter, sugestão aceita, retorno do
// cálculo de frete, perfil restaurado) sem apagar erro de campo ainda vazio.
// Devolve a mesma referência quando nada muda (não dispara render à toa).
export function reconcileAddressFieldErrors(
  errors: Record<string, string>,
  profile: AddressProfileFields
): Record<string, string> {
  const filled: Record<string, boolean> = {
    cep: profile.cep.replace(/\D/g, '').length === 8,
    number: Boolean(profile.number.trim()),
    street: Boolean(profile.street.trim()),
    neighborhood: Boolean(profile.neighborhood.trim()),
    city: Boolean(profile.city.trim()),
  };
  let next: Record<string, string> | null = null;
  for (const field of Object.keys(filled)) {
    if (filled[field] && errors[field]) {
      if (!next) next = { ...errors };
      delete next[field];
    }
  }
  return next ?? errors;
}

// WhatsApp brasileiro: DDD válido + 9 dígitos começando com 9 (celular).
const VALID_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68,
  69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95,
  96, 97, 98, 99,
]);

export function whatsappDigits(raw: string): string {
  let digits = (raw ?? '').replace(/\D/g, '');
  // Remove o código do país quando a pessoa cola o número completo (+55 ...)
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  return digits.slice(0, 11);
}

export function isValidWhatsappBR(raw: string): boolean {
  const digits = whatsappDigits(raw);
  if (digits.length !== 11) return false;
  if (!VALID_DDDS.has(Number(digits.slice(0, 2)))) return false;
  return digits[2] === '9';
}

export function maskWhatsappBR(raw: string): string {
  const d = whatsappDigits(raw);
  if (d.length === 0) return '';
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function maskCep(raw: string): string {
  const d = (raw ?? '').replace(/\D/g, '').slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

// Troco: aceita "50", "50,00", "R$ 50,00" e "1.000,00" (milhar com ponto).
// Retorna null para texto que não é um valor monetário válido.
export function parseMoneyBR(raw: string): number | null {
  const text = (raw ?? '').trim().replace(/^R\$\s*/i, '');
  if (!text) return null;
  if (!/^[\d.,]+$/.test(text)) return null;
  let normalized: string;
  if (text.includes(',')) {
    // Vírgula é o decimal; pontos são separadores de milhar.
    if (!/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(text) && !/^\d+,\d{1,2}$/.test(text)) return null;
    normalized = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    normalized = text.replace(/\./g, '');
  } else if (/^\d+(\.\d{1,2})?$/.test(text)) {
    normalized = text;
  } else {
    return null;
  }
  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function formatBRL(value: number): string {
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

export function formatKm(distanceKm: number): string {
  const rounded = Math.round(distanceKm * 10) / 10;
  return `${String(rounded).replace('.', ',')} km`;
}

// fetch com timeout: o fallback de frete não pode ficar pendurado para sempre.
async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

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

export type CepLookupResult =
  | { status: 'ok'; address: AddressFields }
  | { status: 'not_found' }
  | { status: 'unavailable' };

// Distingue CEP inexistente de falha de consulta: a tela avisa "CEP não
// encontrado" e mantém o preenchimento manual como alternativa (QA desktop).
export async function lookupAddressByCepDetailed(rawCep: string): Promise<CepLookupResult> {
  const cleanCep = rawCep.replace(/\D/g, '');
  if (cleanCep.length !== 8) return { status: 'unavailable' };
  try {
    const res = await fetchWithTimeout(`https://viacep.com.br/ws/${cleanCep}/json/`, {}, 6000);
    if (!res.ok) return { status: 'unavailable' };
    const data = await res.json();
    if (data?.erro) return { status: 'not_found' };
    return {
      status: 'ok',
      address: {
        street: String(data.logradouro || '').trim(),
        neighborhood: String(data.bairro || '').trim(),
        city: `${data.localidade || 'João Pessoa'} - ${data.uf || 'PB'}`,
      },
    };
  } catch {
    return { status: 'unavailable' };
  }
}

export async function lookupAddressByCep(
  rawCep: string
): Promise<{ street: string; neighborhood: string; city: string } | null> {
  const result = await lookupAddressByCepDetailed(rawCep);
  return result.status === 'ok' ? result.address : null;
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

// Preview protegido da Vercel intercepta /api com 401 JSON
// ({ error: { message: 'Protected deployment', code: '401' } }) quando a
// sessão de proteção não acompanha o fetch. E no preview a API pode quebrar
// antes de calcular (ex.: credencial do servidor só em produção), caindo no
// catch genérico do place-order com 500 "Erro ao registrar o pedido" — foi o
// que o dono viu ao vivo em 2026-12-28 na página de encomenda. Nada disso é
// erro do endereço: o cálculo reserva do navegador deve assumir. Erro real
// de endereço vem com status 400 e code específico (cep_not_found etc.) e
// continua sendo mostrado como está.
export function isShippingApiUnavailable(status: number, data: unknown): boolean {
  if (status === 401 || status === 403 || status === 429 || status >= 500) return true;
  const error = (data as { error?: unknown } | null)?.error;
  return Boolean(error) && typeof error !== 'string';
}


// Link de rota: origem e destino são ENDEREÇOS com número, nunca
// coordenadas cruas — o centroide da Rua Joaquim de Figueiredo Braga cai
// no nº 160 (digitando 272 o Maps mostrava 160) e a coordenada antiga da
// loja era rotulada como Rua Rosa Mística, 90, sendo o certo 33 (relatos
// do dono em 2026-12-28). Com o endereço textual, o próprio Maps
// interpola o número certo, igual nos dois fluxos (normal e encomenda).
export function buildMapsRouteUrl(destinationAddress: string): string {
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(ORIGIN_ADDRESS)}&destination=${encodeURIComponent(destinationAddress)}&travelmode=driving`;
}

export interface FallbackGeocodeExpected {
  street: string;
  houseNumber: string;
  city: string;
}

// Reserva do navegador alinhada ao servidor (api/_shipping.js): só aceita
// resultado de rua/casa na mesma rua e cidade, preferindo o número exato.
// Antes pegava a primeira feature dentro da região, sem conferir rua/número.
export function pickFallbackGeocode(
  features: Array<{ geometry?: { coordinates?: number[] }; properties?: Record<string, unknown> }>,
  expected: FallbackGeocodeExpected
): { lat: number; lon: number } | null {
  const norm = (v: unknown) =>
    String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const streetTokens = (v: unknown) =>
    norm(v).replace(/^(rua|avenida|av|travessa|alameda|estrada|rodovia|praca|largo|beco|via)\s+/, '').split(' ').filter((t) => t.length > 2);
  const expectedTokens = streetTokens(expected.street);
  let streetLevel: { lat: number; lon: number } | null = null;
  for (const feature of features) {
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!isWithinRegion(lat, lon)) continue;
    const props = feature.properties || {};
    if (props.countrycode && String(props.countrycode).toUpperCase() !== 'BR') continue;
    const type = String(props.type || '').toLowerCase();
    const osmKey = String(props.osm_key || '').toLowerCase();
    if (!['house', 'street'].includes(type) && !['highway', 'building'].includes(osmKey)) continue;
    if (props.city && norm(props.city) !== norm(expected.city)) continue;
    const candidateTokens = new Set(streetTokens(props.street || props.name));
    const hits = expectedTokens.filter((t) => candidateTokens.has(t)).length;
    if (expectedTokens.length === 0 || hits < Math.ceil(expectedTokens.length * 0.6)) continue;
    const houseNumber = String(props.housenumber || '').trim();
    if (houseNumber && houseNumber === expected.houseNumber.trim()) return { lat, lon };
    if (!streetLevel && !houseNumber) streetLevel = { lat, lon };
  }
  return streetLevel;
}

// Último recurso da reserva (relato do Luan, 2027-01-02): rua real fora do
// OSM — Rua Susana Carreira Câmara de Mendonça, 58066-074 — não geocodifica
// no Photon. A AwesomeAPI traz coordenadas do trecho do CEP; só aceita com
// CEP idêntico e rua/cidade conferindo, na região da loja.
export function pickAwesomeCepCoords(
  data: Record<string, unknown> | null | undefined,
  expected: { cep: string; street: string; city: string }
): { lat: number; lon: number } | null {
  const lat = Number(data?.lat);
  const lon = Number(data?.lng);
  if (!isWithinRegion(lat, lon)) return null;
  if (String(data?.cep ?? '').replace(/\D/g, '') !== expected.cep.replace(/\D/g, '')) return null;
  const norm = (v: unknown) =>
    String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (norm(data?.city) !== norm(expected.city)) return null;
  const tokens = (v: unknown) =>
    norm(v).replace(/^(rua|avenida|av|travessa|alameda|estrada|rodovia|praca|largo|beco|via)\s+/, '').split(' ').filter((t) => t.length > 2);
  const expectedTokens = tokens(expected.street);
  const candidate = new Set(tokens(data?.address));
  const hits = expectedTokens.filter((t) => candidate.has(t)).length;
  if (expectedTokens.length === 0 || hits < Math.ceil(expectedTokens.length * 0.6)) return null;
  return { lat, lon };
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
    const res = await fetchWithTimeout('/api/place-order', {
      method: 'POST',
      credentials: 'same-origin',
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
    }, 20000);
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
      if (data?.error && !isShippingApiUnavailable(res.status, data)) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Não foi possível calcular o frete agora.');
      }
    }
  } catch (err) {
    const isNetworkError =
      err instanceof Error &&
      (err.name === 'AbortError' ||
        err.name === 'TypeError' ||
        /failed to fetch|network|load failed/i.test(err.message));
    if (!isNetworkError) {
      throw err;
    }
  }

  // Fallback cliente caso o servidor local (vite dev sem /api) não responda
  const viaCepRes = await fetchWithTimeout(`https://viacep.com.br/ws/${cleanCep}/json/`, {}, 8000);
  const viaCepData = await viaCepRes.json();
  if (viaCepData.erro) {
    throw new Error('CEP não encontrado. Confira os números ou preencha rua e bairro manualmente.');
  }

  const street = String(viaCepData.logradouro || '').trim() || (opts.street ?? '').trim();
  const neighborhood =
    String(viaCepData.bairro || '').trim() || (opts.neighborhood ?? '').trim();
  const localidade = String(viaCepData.localidade || 'João Pessoa').trim();
  const uf = String(viaCepData.uf || 'PB').trim();
  const city = `${localidade} - ${uf}`;
  const cepFmt = `${cleanCep.slice(0, 5)}-${cleanCep.slice(5)}`;
  const streetQuery = [street ? `${street}, ${houseNumber}` : '', localidade, uf, cepFmt, 'Brasil']
    .filter(Boolean)
    .join(', ');
  const mapsUrl = buildMapsRouteUrl(streetQuery);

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
      const phoRes = await fetchWithTimeout(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${ORIGIN_COORDS.lat}&lon=${ORIGIN_COORDS.lon}&limit=5`,
        {},
        8000
      );
      if (phoRes.ok) {
        const pho = await phoRes.json();
        const picked = pickFallbackGeocode(pho?.features || [], {
          street,
          houseNumber,
          city: localidade,
        });
        if (picked) {
          destLon = picked.lon;
          destLat = picked.lat;
          break;
        }
      }
    } catch {
      // tenta próxima consulta
    }
  }

  if (destLat === null || destLon === null) {
    // Rua fora do OSM: coordenadas do trecho do CEP (validado acima).
    try {
      const awesomeRes = await fetchWithTimeout(
        `https://cep.awesomeapi.com.br/json/${cleanCep}`,
        {},
        8000
      );
      if (awesomeRes.ok) {
        const picked = pickAwesomeCepCoords(await awesomeRes.json(), {
          cep: cleanCep,
          street,
          city: localidade,
        });
        if (picked) {
          destLat = picked.lat;
          destLon = picked.lon;
        }
      }
    } catch {
      // segue para o erro claro abaixo
    }
  }

  if (destLat === null || destLon === null) {
    throw new Error(
      'Não foi possível localizar esse endereço no mapa. Confira o número e o CEP do seu trecho da rua, fale com a loja no WhatsApp ou selecione retirada no local.'
    );
  }

  let distanceKm: number;
  let durationMin: number | null = null;
  try {
    const routeRes = await fetchWithTimeout(
      `https://router.project-osrm.org/route/v1/driving/${ORIGIN_COORDS.lon},${ORIGIN_COORDS.lat};${destLon},${destLat}?overview=false`,
      {},
      8000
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

  const distanceError = deliveryDistanceError(distanceKm);
  if (distanceError) throw new Error(distanceError);

  const extraKm = Math.max(0, distanceKm - FREE_RADIUS_KM);
  const normalFee =
    distanceKm <= FREE_RADIUS_KM ? 0 : Number((extraKm * EXTRA_FEE_PER_KM).toFixed(2));
  const flashFee = Number((normalFee + FLASH_EXTRA_BASE).toFixed(2));

  const resolvedMapsUrl = mapsUrl;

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
