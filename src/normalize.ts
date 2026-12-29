// Normalização defensiva na borda (N1): dado malformado vindo do Firestore,
// da API ou do armazenamento local nunca derruba a loja — item inválido é
// descartado ou ganha valor seguro, e o restante continua aparecendo.
// Funções puras (sem Firebase) para serem testáveis em tests/frontend2.test.mjs.
import type {
  CartItem,
  CustomerProfile,
  DeliveryMode,
  Order,
  OrderStatus,
  Product,
  ProductComponent,
  ProductMedia,
  StockLogEntry,
  StoreSettings,
} from './types';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const asString = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : v === null || v === undefined ? fallback : String(v);

// Aceita número ou string numérica ("6.50", "6,50", "1.000,00").
export function asMoney(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const text = v.trim().replace(/^R\$\s*/i, '');
  if (!/^[\d.,]+$/.test(text)) return null;
  let normalized: string;
  if (text.includes(',')) normalized = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) normalized = text.replace(/\./g, '');
  else normalized = text;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

const asNonNegativeInt = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

const asTimestamp = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

function normalizeComponents(raw: unknown): ProductComponent[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter(isRecord)
    .map((c) => ({
      productId: asString(c.productId).trim(),
      quantity: Math.min(99, asNonNegativeInt(c.quantity)),
    }))
    .filter((c) => c.productId && c.quantity > 0);
  return list.length > 0 ? list : undefined;
}

function normalizeMedia(raw: unknown): ProductMedia[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter(isRecord)
    .map((m) => ({
      type: m.type === 'video' ? ('video' as const) : ('image' as const),
      url: asString(m.url).trim(),
    }))
    .filter((m) => m.url);
  return list.length > 0 ? list : undefined;
}

// Produto sem id ou sem preço válido sai da vitrine; nome ausente ganha
// rótulo genérico em vez de quebrar a renderização (name.localeCompare etc.).
export function normalizeProduct(raw: unknown): Product | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id).trim();
  const price = asMoney(raw.price);
  if (!id || price === null || price < 0) return null;
  const cost = asMoney(raw.costPrice);
  return {
    id,
    name: asString(raw.name).trim() || 'Dindin sem nome',
    description: asString(raw.description),
    price,
    ...(cost !== null && cost >= 0 ? { costPrice: cost } : {}),
    ...(asString(raw.category).trim() ? { category: asString(raw.category).trim() } : {}),
    image: asString(raw.image),
    ...(normalizeMedia(raw.media) ? { media: normalizeMedia(raw.media) } : {}),
    ...(asString(raw.badge).trim() ? { badge: asString(raw.badge).trim() } : {}),
    available: raw.available !== false,
    stock: asNonNegativeInt(raw.stock),
    ...(normalizeComponents(raw.components)
      ? { components: normalizeComponents(raw.components) }
      : {}),
  };
}

export function normalizeProducts(raw: unknown): Product[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const list: Product[] = [];
  for (const item of raw) {
    const p = normalizeProduct(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    list.push(p);
  }
  return list;
}

const DELIVERY_MODES: DeliveryMode[] = ['flash', 'scheduled', 'pickup'];

export function normalizeProfile(raw: unknown): CustomerProfile {
  const r = isRecord(raw) ? raw : {};
  const distance = Number(r.distanceKm);
  return {
    // guestId nunca é lido de armazenamento/JSON: identidade é o cookie (S1).
    guestId: '',
    name: asString(r.name),
    whatsapp: asString(r.whatsapp),
    cep: asString(r.cep),
    street: asString(r.street),
    neighborhood: asString(r.neighborhood),
    city: asString(r.city) || 'João Pessoa - PB',
    number: asString(r.number),
    complement: asString(r.complement),
    distanceKm: Number.isFinite(distance) && distance >= 0 ? distance : 0,
    ...(typeof r.pickup === 'boolean' ? { pickup: r.pickup } : {}),
    ...(DELIVERY_MODES.includes(r.deliveryMode as DeliveryMode)
      ? { deliveryMode: r.deliveryMode as DeliveryMode }
      : {}),
    ...(asString(r.scheduledDate) ? { scheduledDate: asString(r.scheduledDate) } : {}),
    ...(asString(r.scheduledTime) ? { scheduledTime: asString(r.scheduledTime) } : {}),
  };
}

export function normalizeCart(raw: unknown): CartItem[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, CartItem>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const product = normalizeProduct(item.product);
    if (!product) continue;
    const quantity = Math.min(100, asNonNegativeInt(item.quantity));
    if (quantity <= 0) continue;
    const existing = byId.get(product.id);
    if (existing) existing.quantity = Math.min(100, existing.quantity + quantity);
    else byId.set(product.id, { product, quantity });
  }
  return [...byId.values()];
}

const ORDER_STATUSES: OrderStatus[] = [
  'Aguardando Pagamento',
  'Pedido Recebido',
  'Separado para Entrega',
  'Saiu para Entrega',
  'Pronto para Retirada',
  'Entregue',
  'Cancelado',
  'Expirado',
];

const LEGACY_STATUS: Record<string, OrderStatus> = {
  Recebido: 'Pedido Recebido',
  'Em Preparo': 'Separado para Entrega',
};

export function normalizeOrderStatus(raw: unknown): OrderStatus {
  const s = asString(raw).trim();
  if (ORDER_STATUSES.includes(s as OrderStatus)) return s as OrderStatus;
  return LEGACY_STATUS[s] ?? 'Pedido Recebido';
}

function normalizeEncomenda(raw: unknown) {
  if (!isRecord(raw)) return undefined;
  const flavors = (Array.isArray(raw.flavors) ? raw.flavors : [])
    .filter(isRecord)
    .map((f) => ({
      flavorId: asString(f.flavorId).slice(0, 60),
      name: asString(f.name).slice(0, 80),
      kind: f.kind === 'gourmet' ? ('gourmet' as const) : ('fruta' as const),
      unitPrice: Math.max(0, asMoney(f.unitPrice) ?? 0),
      quantity: Math.max(0, Math.floor(Number(f.quantity) || 0)),
    }))
    .filter((f) => f.name && f.quantity > 0);
  return {
    eventDate: asString(raw.eventDate).slice(0, 10),
    ...(asString(raw.eventTime) ? { eventTime: asString(raw.eventTime).slice(0, 5) } : {}),
    totalUnits: Math.max(0, Math.floor(Number(raw.totalUnits) || 0)),
    flavors,
    ...(asString(raw.tagText) ? { tagText: asString(raw.tagText).slice(0, 80) } : {}),
    // Foto de referência: só data URL de imagem pequena e bem-formada.
    ...(raw.boxOption === 'buy' &&
    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(asString(raw.referenceImage)) &&
    asString(raw.referenceImage).length <= 260_000
      ? { referenceImage: asString(raw.referenceImage) }
      : {}),
    boxOption: raw.boxOption === 'buy' ? ('buy' as const) : ('return' as const),
    boxes: (Array.isArray(raw.boxes) ? raw.boxes : [])
      .filter(isRecord)
      .map((b) => ({
        sizeId: asString(b.sizeId).slice(0, 30),
        name: asString(b.name).slice(0, 60),
        quantity: Math.max(0, Math.floor(Number(b.quantity) || 0)),
        unitPriceCents:
          b.unitPriceCents == null ? null : Math.max(0, Math.floor(Number(b.unitPriceCents) || 0)),
      }))
      .filter((b) => b.name && b.quantity > 0),
    boxesCents: Math.max(0, Math.floor(Number(raw.boxesCents) || 0)),
    boxesPricePending: raw.boxesPricePending === true,
    ...(asString(raw.boxReturnNotice)
      ? { boxReturnNotice: asString(raw.boxReturnNotice).slice(0, 200) }
      : {}),
    styrofoamBox: raw.styrofoamBox === true,
    fulfillment:
      raw.fulfillment === 'flash' || raw.fulfillment === 'delivery'
        ? ('flash' as const)
        : ('pickup' as const),
    ...(asString(raw.address) ? { address: asString(raw.address).slice(0, 240) } : {}),
    ...(asString(raw.cep) ? { cep: asString(raw.cep).slice(0, 12) } : {}),
    ...(asString(raw.number) ? { number: asString(raw.number).slice(0, 20) } : {}),
    ...(asString(raw.street) ? { street: asString(raw.street).slice(0, 160) } : {}),
    ...(asString(raw.neighborhood)
      ? { neighborhood: asString(raw.neighborhood).slice(0, 100) }
      : {}),
    ...(asString(raw.city) ? { city: asString(raw.city).slice(0, 100) } : {}),
    distanceKm: Math.max(0, Number(raw.distanceKm) || 0),
    deliveryFeeCents: Math.max(0, Math.floor(Number(raw.deliveryFeeCents) || 0)),
    ...(asString(raw.complement) ? { complement: asString(raw.complement).slice(0, 80) } : {}),
    ...(asString(raw.notes) ? { notes: asString(raw.notes).slice(0, 300) } : {}),
    payPlan: raw.payPlan === 'full' ? ('full' as const) : ('half' as const),
    itemsCents: Math.max(0, Math.floor(Number(raw.itemsCents) || 0)),
    totalCents: Math.max(0, Math.floor(Number(raw.totalCents) || 0)),
    dueNowCents: Math.max(0, Math.floor(Number(raw.dueNowCents) || 0)),
    balanceCents: Math.max(0, Math.floor(Number(raw.balanceCents) || 0)),
    paidCents: Math.max(0, Math.floor(Number(raw.paidCents) || 0)),
  };
}

export function normalizeOrder(raw: unknown): Order | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id).trim();
  if (!id) return null;
  const items = normalizeCart(raw.items);
  const subtotal =
    asMoney(raw.subtotal) ??
    items.reduce((acc, i) => acc + i.product.price * i.quantity, 0);
  const deliveryFee = Math.max(0, asMoney(raw.deliveryFee) ?? 0);
  const discount = Math.max(0, asMoney(raw.discount) ?? 0);
  const total = asMoney(raw.total) ?? Math.max(0, subtotal + deliveryFee - discount);
  const paymentMethod =
    raw.paymentMethod === 'pix' || raw.paymentMethod === 'credit_card' || raw.paymentMethod === 'cash'
      ? raw.paymentMethod
      : 'cash';
  const checkoutUrl = asString(raw.checkoutUrl).trim();
  const costSubtotal = asMoney(raw.costSubtotal);
  const encomenda = raw.kind === 'encomenda' ? normalizeEncomenda(raw.encomenda) : undefined;
  return {
    id,
    ...(encomenda ? { kind: 'encomenda' as const, encomenda } : {}),
    customer: normalizeProfile(raw.customer),
    items,
    subtotal,
    deliveryFee,
    ...(DELIVERY_MODES.includes(raw.deliveryMode as DeliveryMode)
      ? { deliveryMode: raw.deliveryMode as DeliveryMode }
      : {}),
    ...(asString(raw.scheduledDate) ? { scheduledDate: asString(raw.scheduledDate) } : {}),
    ...(asString(raw.scheduledTime) ? { scheduledTime: asString(raw.scheduledTime) } : {}),
    ...(asTimestamp(raw.flashEstimateMin) ? { flashEstimateMin: Number(raw.flashEstimateMin) } : {}),
    ...(asTimestamp(raw.flashEstimateMax) ? { flashEstimateMax: Number(raw.flashEstimateMax) } : {}),
    // Link de acompanhamento (só https/http válido entra; resto é descartado).
    ...(/^https?:\/\/[^\s]+$/i.test(asString(raw.deliveryTrackingUrl).trim())
      ? { deliveryTrackingUrl: asString(raw.deliveryTrackingUrl).trim().slice(0, 2000) }
      : {}),
    ...(Number.isFinite(Number(raw.trafficRatio)) && raw.trafficRatio !== undefined
      ? { trafficRatio: Number(raw.trafficRatio) }
      : {}),
    ...(discount > 0 ? { discount } : {}),
    ...(asString(raw.couponCode).trim() ? { couponCode: asString(raw.couponCode).trim() } : {}),
    ...(costSubtotal !== null && costSubtotal >= 0 ? { costSubtotal } : {}),
    ...(typeof raw.costComplete === 'boolean' ? { costComplete: raw.costComplete } : {}),
    total,
    paymentMethod,
    ...(asString(raw.changeFor).trim() ? { changeFor: asString(raw.changeFor).trim() } : {}),
    ...(/^https?:\/\//i.test(checkoutUrl) ? { checkoutUrl } : {}),
    ...(asTimestamp(raw.expiresAt) ? { expiresAt: asTimestamp(raw.expiresAt) } : {}),
    status: normalizeOrderStatus(raw.status),
    createdAt: asString(raw.createdAt),
    ...(asTimestamp(raw.createdAtTimestamp)
      ? { createdAtTimestamp: asTimestamp(raw.createdAtTimestamp) }
      : {}),
    ...(asTimestamp(raw.deliveredAt) ? { deliveredAt: asTimestamp(raw.deliveredAt) } : {}),
    ...(asTimestamp(raw.statusUpdatedAt)
      ? { statusUpdatedAt: asTimestamp(raw.statusUpdatedAt) }
      : {}),
    ...(raw.deliveredBy === 'admin' || raw.deliveredBy === 'customer'
      ? { deliveredBy: raw.deliveredBy }
      : {}),
    ...(asTimestamp(raw.customerConfirmedAt)
      ? { customerConfirmedAt: asTimestamp(raw.customerConfirmedAt) }
      : {}),
    ...(typeof raw.reviewed === 'boolean' ? { reviewed: raw.reviewed } : {}),
    ...(asTimestamp(raw.reviewedAt) ? { reviewedAt: asTimestamp(raw.reviewedAt) } : {}),
    ...(typeof raw.cashConfirmationPending === 'boolean'
      ? { cashConfirmationPending: raw.cashConfirmationPending }
      : {}),
    ...(typeof raw.needsAdminAttention === 'boolean'
      ? { needsAdminAttention: raw.needsAdminAttention }
      : {}),
    ...(asString(raw.attentionReason).trim()
      ? { attentionReason: asString(raw.attentionReason).trim() }
      : {}),
    ...(typeof raw.paidVerified === 'boolean' ? { paidVerified: raw.paidVerified } : {}),
    ...(raw.manualPaymentConfirmed === true ? { manualPaymentConfirmed: true } : {}),
    ...(asTimestamp(raw.manualPaymentConfirmedAt) ? { manualPaymentConfirmedAt: asTimestamp(raw.manualPaymentConfirmedAt) } : {}),
    ...(raw.manualBalanceConfirmed === true ? { manualBalanceConfirmed: true } : {}),
    // Backend marca reembolso via attentionReason/refundPendingAmountCents.
    ...(raw.refundPending === true ||
    Number(raw.refundPendingAmountCents) > 0 ||
    raw.attentionReason === 'refund_pending'
      ? { refundPending: true }
      : {}),
    ...(Number(raw.refundPendingAmountCents) > 0
      ? { refundPendingAmountCents: Number(raw.refundPendingAmountCents) }
      : {}),
    ...(Number(raw.attentionAmountCents) > 0
      ? { attentionAmountCents: Number(raw.attentionAmountCents) }
      : {}),
    ...(asTimestamp(raw.refundedAt) ? { refundedAt: asTimestamp(raw.refundedAt) } : {}),
    ...(asTimestamp(raw.attentionResolvedAt)
      ? { attentionResolvedAt: asTimestamp(raw.attentionResolvedAt) }
      : {}),
  };
}

export function normalizeOrders(raw: unknown): Order[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const list: Order[] = [];
  for (const item of raw) {
    const o = normalizeOrder(item);
    if (!o || seen.has(o.id)) continue;
    seen.add(o.id);
    list.push(o);
  }
  return list.sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
}

export function normalizeStockLogs(raw: unknown): StockLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const list: StockLogEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asString(item.id).trim();
    if (!id) continue;
    const items = (Array.isArray(item.items) ? item.items : [])
      .filter(isRecord)
      .map((it) => {
        const quantity = asNonNegativeInt(it.quantity);
        const unitPrice = Math.max(0, asMoney(it.unitPrice) ?? 0);
        return {
          productId: asString(it.productId),
          productName: asString(it.productName) || 'Dindin',
          quantity,
          unitPrice,
          lineTotal: Math.max(0, asMoney(it.lineTotal) ?? unitPrice * quantity),
        };
      })
      .filter((it) => it.quantity > 0);
    list.push({
      id,
      direction: item.direction === 'in' ? 'in' : 'out',
      reason: (asString(item.reason) || 'manual_adjust') as StockLogEntry['reason'],
      reasonLabel: asString(item.reasonLabel) || 'Movimentação',
      totalUnits: asNonNegativeInt(item.totalUnits) || items.reduce((a, i) => a + i.quantity, 0),
      items,
      ...(asString(item.orderId) ? { orderId: asString(item.orderId) } : {}),
      ...(asString(item.customerName) ? { customerName: asString(item.customerName) } : {}),
      ...(item.paymentMethod === 'pix' || item.paymentMethod === 'credit_card' || item.paymentMethod === 'cash'
        ? { paymentMethod: item.paymentMethod }
        : {}),
      ...(asString(item.orderStatus) ? { orderStatus: asString(item.orderStatus) } : {}),
      itemsSubtotal: Math.max(0, asMoney(item.itemsSubtotal) ?? 0),
      ...(asMoney(item.discount) ? { discount: Math.max(0, asMoney(item.discount) ?? 0) } : {}),
      ...(asString(item.couponCode) ? { couponCode: asString(item.couponCode) } : {}),
      hasShipping: item.hasShipping === true,
      shippingFee: Math.max(0, asMoney(item.shippingFee) ?? 0),
      shippingNote: asString(item.shippingNote),
      totalCost: Math.max(0, asMoney(item.totalCost) ?? 0),
      createdAt: asString(item.createdAt),
      createdAtTimestamp: asTimestamp(item.createdAtTimestamp) ?? 0,
      ...(item.source === 'firestore' || item.source === 'order_history'
        ? { source: item.source }
        : {}),
    });
  }
  return list.sort((a, b) => b.createdAtTimestamp - a.createdAtTimestamp);
}

// ---------- Idempotência do checkout (D3) ----------

const ORDER_ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford, sem I/L/O/U

// PED- + 16 chars de fonte cripto (80 bits): servidor aceita PED- + 12+.
export function newOrderId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ORDER_ID_ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += ORDER_ID_ALPHABET[(value << (5 - bits)) & 31];
  return `PED-${out.slice(0, 16)}`;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

// Hash determinístico do payload (FNV-1a 64 bits): mesmo payload = mesmo
// hash, então o retry reusa o orderId pendente; payload diferente = outro hash.
export function hashPayload(payload: unknown): string {
  const text = stableStringify(payload);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

export interface PendingOrderAttempt {
  orderId: string;
  hash: string;
  createdAt: number;
  // Preenchidos quando o pedido já foi criado mas o total divergiu (F4):
  // recarregar a página restaura o modal em vez de duplicar a compra.
  placedOrder?: Order;
  displayedTotal?: number;
}

export function normalizePendingAttempt(raw: unknown): PendingOrderAttempt | null {
  if (!isRecord(raw)) return null;
  const orderId = asString(raw.orderId).trim();
  const hash = asString(raw.hash).trim();
  if (!/^PED-[A-Z0-9]{12,}$/.test(orderId) || !hash) return null;
  const placedOrder = raw.placedOrder ? normalizeOrder(raw.placedOrder) : null;
  return {
    orderId,
    hash,
    createdAt: asTimestamp(raw.createdAt) ?? Date.now(),
    ...(placedOrder ? { placedOrder } : {}),
    ...(typeof raw.displayedTotal === 'number' && Number.isFinite(raw.displayedTotal)
      ? { displayedTotal: raw.displayedTotal }
      : {}),
  };
}

// Decide o orderId da tentativa: reusa o pendente se o payload é o mesmo;
// se o payload mudou com tentativa sem confirmação, sinaliza conflito para
// a UI pedir conferência em "Pedidos" em vez de duplicar silenciosamente.
export function resolveAttemptOrderId(
  pending: PendingOrderAttempt | null,
  hash: string,
  generate: () => string = newOrderId
): { orderId: string; reused: boolean; conflict: boolean } {
  if (!pending) return { orderId: generate(), reused: false, conflict: false };
  if (pending.hash === hash) return { orderId: pending.orderId, reused: true, conflict: false };
  return { orderId: pending.orderId, reused: false, conflict: true };
}

// ---------- Troco contra o TOTAL com frete (QA ao vivo) ----------

export function validateChangeFor(
  changeForValue: number | null,
  total: number,
  shippingPending: boolean,
  format: (v: number) => string
): string | null {
  if (changeForValue === null) return null;
  if (shippingPending) {
    return 'Calcule o frete primeiro: o troco é conferido contra o total final, já com a entrega.';
  }
  if (changeForValue < total) {
    return `Troco para ${format(changeForValue)} é menor que o total com frete (${format(total)}). Informe um valor maior ou deixe vazio.`;
  }
  return null;
}

// ---------- CSV sem injeção de fórmula (N8) ----------

// Célula que começa com =, +, -, @ (ou tab/CR antes) vira fórmula na planilha:
// prefixa apóstrofo. Número puro (ex.: "-1,50") continua número.
export function sanitizeCsvCell(value: unknown): string {
  const s = String(value ?? '');
  const trimmed = s.replace(/^[\t\r ]+/, '');
  if (/^[=+\-@]/.test(trimmed) && !/^-?\d+([.,]\d+)?$/.test(trimmed)) {
    return `'${s}`;
  }
  return s;
}

export function escapeCsvCell(value: unknown): string {
  return `"${sanitizeCsvCell(value).replace(/"/g, '""')}"`;
}

// ---------- Contabilidade: recebido × a receber × em atenção (N8) ----------

export type AccountingBucket = 'received' | 'receivable' | 'attention' | 'ignored';

export function accountingBucket(order: Order): AccountingBucket {
  if (order.needsAdminAttention && !order.attentionResolvedAt) return 'attention';
  if (order.status === 'Cancelado' || order.status === 'Expirado') return 'ignored';
  if (order.paidVerified) return 'received';
  if (order.status === 'Entregue') return 'received';
  // Pix/cartão fora de "Aguardando" só chega lá com pagamento confirmado.
  if (order.paymentMethod !== 'cash' && order.status !== 'Aguardando Pagamento') {
    return 'received';
  }
  return 'receivable';
}

// Unidades reais: combo conta os componentes, não 1 (N8).
export function expandedUnits(order: Order, products: Product[] = []): number {
  let units = 0;
  for (const item of order.items) {
    const components =
      item.product.components?.length
        ? item.product.components
        : products.find((p) => p.id === item.product.id)?.components;
    if (components?.length) {
      units += components.reduce((acc, c) => acc + c.quantity, 0) * item.quantity;
    } else {
      units += item.quantity;
    }
  }
  return units;
}

function expandedCost(order: Order, products: Product[]): { cost: number; complete: boolean } {
  if (typeof order.costSubtotal === 'number' && order.costSubtotal > 0) {
    return { cost: order.costSubtotal, complete: order.costComplete !== false };
  }
  let cost = 0;
  let complete = order.items.length > 0;
  for (const item of order.items) {
    const current = products.find((p) => p.id === item.product.id);
    const components = item.product.components?.length
      ? item.product.components
      : current?.components;
    if (components?.length) {
      for (const c of components) {
        const comp = products.find((p) => p.id === c.productId);
        const unit = comp?.costPrice;
        if (typeof unit !== 'number') complete = false;
        else cost += unit * c.quantity * item.quantity;
      }
    } else {
      const unit = item.product.costPrice ?? current?.costPrice;
      if (typeof unit !== 'number') complete = false;
      else cost += unit * item.quantity;
    }
  }
  return { cost, complete: complete && cost > 0 };
}

export interface AccountingSummary {
  orderCount: number;
  unitsSold: number;
  receivedTotal: number;
  receivedCount: number;
  receivableTotal: number;
  receivableCount: number;
  attentionTotal: number;
  attentionCount: number;
  grossRevenue: number;
  totalShipping: number;
  totalDiscounts: number;
  totalCost: number;
  ordersWithCost: number;
  estimatedProfit: number;
  pixTotal: number;
  cardTotal: number;
  cashTotal: number;
}

export function summarizeAccounting(
  orders: Order[],
  products: Product[],
  periodCutoff: number
): AccountingSummary {
  const summary: AccountingSummary = {
    orderCount: 0,
    unitsSold: 0,
    receivedTotal: 0,
    receivedCount: 0,
    receivableTotal: 0,
    receivableCount: 0,
    attentionTotal: 0,
    attentionCount: 0,
    grossRevenue: 0,
    totalShipping: 0,
    totalDiscounts: 0,
    totalCost: 0,
    ordersWithCost: 0,
    estimatedProfit: 0,
    pixTotal: 0,
    cardTotal: 0,
    cashTotal: 0,
  };
  let receivedShipping = 0;
  let receivedCost = 0;
  for (const order of orders) {
    const ts = Number(order.createdAtTimestamp || 0);
    if (periodCutoff !== 0 && ts < periodCutoff) continue;
    const bucket = accountingBucket(order);
    if (bucket === 'ignored') continue;
    if (bucket === 'attention') {
      // Atenção/reembolso da encomenda é pelo valor pago (sinal), não pelo
      // total; sem valor pago, usa o valor da atenção quando houver.
      const encPaidCents =
        order.kind === 'encomenda' && Number(order.encomenda?.paidCents) > 0
          ? Number(order.encomenda?.paidCents)
          : 0;
      summary.attentionTotal +=
        encPaidCents > 0
          ? encPaidCents / 100
          : Number(order.attentionAmountCents) > 0 && order.kind === 'encomenda'
            ? Number(order.attentionAmountCents) / 100
            : order.total;
      summary.attentionCount += 1;
      continue;
    }
    summary.orderCount += 1;
    summary.unitsSold += expandedUnits(order, products);
    summary.grossRevenue += order.total;
    summary.totalShipping += order.deliveryFee || 0;
    summary.totalDiscounts += order.discount || 0;
    // Encomenda: recebido é o que já foi pago (sinal de 50% ou integral);
    // o saldo fica a receber, sem contar o total como a receber de novo. Entregue
    // sem paidCents gravado (legado) conta como quitada.
    const encPaid =
      order.kind === 'encomenda' && order.encomenda
        ? Math.min(
            order.total,
            (order.status === 'Entregue'
              ? Math.round(order.total * 100)
              : Number(order.encomenda.paidCents) > 0
                ? Number(order.encomenda.paidCents)
                : 0) / 100
          )
        : null;
    if (bucket === 'received') {
      const received = encPaid ?? order.total;
      summary.receivedTotal += received;
      summary.receivedCount += 1;
      if (encPaid !== null && order.total - encPaid > 0) {
        summary.receivableTotal += order.total - encPaid;
        summary.receivableCount += 1;
      }
      receivedShipping += order.deliveryFee || 0;
      if (order.paymentMethod === 'pix') summary.pixTotal += received;
      else if (order.paymentMethod === 'credit_card') summary.cardTotal += received;
      else summary.cashTotal += received;
    } else if (encPaid !== null && encPaid > 0) {
      // Sinal já recebido + saldo a receber (não o total outra vez).
      summary.receivedTotal += encPaid;
      summary.receivedCount += 1;
      receivedShipping += order.deliveryFee || 0;
      if (order.paymentMethod === 'pix') summary.pixTotal += encPaid;
      else if (order.paymentMethod === 'credit_card') summary.cardTotal += encPaid;
      else summary.cashTotal += encPaid;
      if (order.total - encPaid > 0) {
        summary.receivableTotal += order.total - encPaid;
        summary.receivableCount += 1;
      }
    } else {
      summary.receivableTotal += order.total;
      summary.receivableCount += 1;
    }
    const { cost, complete } = expandedCost(order, products);
    if (complete) {
      summary.totalCost += cost;
      summary.ordersWithCost += 1;
      if (bucket === 'received') receivedCost += cost;
    }
  }
  // Lucro só sobre o que já foi recebido (sem frete de repasse).
  summary.estimatedProfit = summary.receivedTotal - receivedShipping - receivedCost;
  return summary;
}

// Tipo da mensagem do painel admin: erro de validação/falha nunca aparece em
// verde (QA admin). "Salvando..." é neutro; sucesso é verde; resto é erro.
export type AdminMessageKind = 'success' | 'error' | 'info';

export function adminMessageKind(message: string): AdminMessageKind {
  const text = (message || '').trim();
  if (!text) return 'info';
  if (/^(salvando|carregando|excluindo|removendo|processando)/i.test(text)) return 'info';
  if (
    /não foi possível|não encontrado|inv[aá]lid|informe|digite|confira|aguarde|já existem|não pode|falhou|erro|sem limite|escolha pelo menos|quantidade de cupons|validade do cupom|pedido não encontrado/i.test(
      text
    )
  ) {
    return 'error';
  }
  return 'success';
}

// Estoque digitado no formulário: "-3" NÃO vira "3" em silêncio (QA admin).
// Só inteiro >= 0 é válido; qualquer sinal/letra é erro visível ao salvar.
export function parseStockInput(raw: string): number | null {
  const text = (raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value <= 100000 ? value : null;
}

// ---------- Configurações da loja (settings/store) ----------

export const DEFAULT_CLOSED_MESSAGE =
  'Estamos fechados no momento! Voltamos em breve com dindins fresquinhos.';

// Documento ausente/malformado ou campo novo ainda não gravado (regras do
// Firestore ainda não publicadas, página antiga): loja aberta e entrega
// agendada DISPONÍVEL, como sempre foi. Só `false` explícito desliga.
export function normalizeStoreSettings(raw: unknown): StoreSettings {
  const d = isRecord(raw) ? raw : {};
  return {
    open: d.open !== false,
    closedMessage:
      typeof d.closedMessage === 'string' && d.closedMessage.trim()
        ? d.closedMessage.trim()
        : DEFAULT_CLOSED_MESSAGE,
    scheduledDeliveryEnabled: d.scheduledDeliveryEnabled !== false,
    updatedAt: Number(d.updatedAt || 0) || undefined,
  };
}

// Loja fechada (pedido do Luan em 2026-12-22): na loja do cliente, o
// aviso vira popup sobrepondo tudo, com o app desfocado atrás e sem nada
// para confirmar — o cliente não mexe em nada até a loja reabrir. No
// admin NUNCA: é lá que ele reabre a loja. Só `open: false` explícito
// (normalizeStoreSettings já trata ausente/malformado como aberta).
export function storeClosedOverlayVisible(
  settings: Pick<StoreSettings, 'open'>,
  adminEntry: boolean
): boolean {
  return !adminEntry && settings.open === false;
}

// Banner da página inicial: com a agendada desligada no painel, ele NÃO
// pode continuar anunciando frete grátis da agendada (confunde o cliente —
// o checkout bloqueia, mas a promessa ficava na vitrine). Desligada, o
// banner avisa a indisponibilidade e empurra flash/retirada; ligada, tudo
// como sempre (frete grátis até 1 km só na agendada).
export function homeDeliveryBanner(scheduledDeliveryEnabled: boolean): {
  badge: string;
  title: string;
  detail: string;
} {
  if (!scheduledDeliveryEnabled) {
    return {
      badge: 'Entrega agendada indisponível no momento',
      title: 'Hoje sem entrega agendada — peça pela Entrega Flash ou retire no local',
      detail:
        'Entrega Flash de moto (qualquer hora) sempre cobra, a partir de R$ 5,00. Retirada no local sem taxa. Fale com a loja para saber quando a agendada volta.',
    };
  }
  return {
    badge: 'Entrega agendada · à noite',
    title: 'Frete GRÁTIS até 1 km na entrega agendada (Muçumago, João Pessoa/PB)',
    detail:
      'Agendada acima de 1 km: R$ 2,00 por km adicional. Entrega Flash de moto (qualquer hora) sempre cobra: taxa da agendada + R$ 5,00 (mínimo de R$ 5,00).',
  };
}
