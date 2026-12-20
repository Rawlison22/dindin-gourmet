import { auth } from '../firebase';
import type { Order, StockLogEntry, StockLogItem, StockLogReason } from '../types';
import { normalizeStockLogs } from '../normalize';

function formatPtBrDate(ms: number, fallback = ''): string {
  if (!ms) return fallback;
  return new Date(ms).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function money(n: number): string {
  return `R$ ${Number(n || 0).toFixed(2).replace('.', ',')}`;
}

export async function fetchStockLogs(): Promise<StockLogEntry[]> {
  const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
  if (!token) return [];
  const res = await fetch('/api/stock-logs', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return [];
  const data = (await res.json().catch(() => null)) as { logs?: unknown } | null;
  return normalizeStockLogs(data?.logs);
}

export interface RecordManualStockLogInput {
  direction: 'in' | 'out';
  reason: Extract<
    StockLogReason,
    'manual_adjust' | 'product_create' | 'product_edit' | 'product_delete' | 'seed_import'
  >;
  reasonLabel: string;
  items: StockLogItem[];
}

export interface RecordManualStockLogResult {
  entry: StockLogEntry;
  // false = só existe nesta tela (API recusou/falhou); some ao recarregar.
  // O painel avisa em vez de fingir que o log foi gravado (QA admin).
  persisted: boolean;
}

export async function recordManualStockLogResult(
  input: RecordManualStockLogInput
): Promise<RecordManualStockLogResult | null> {
  if (input.items.length === 0) return null;
  const now = Date.now();
  const totalUnits = input.items.reduce((acc, item) => acc + item.quantity, 0);
  const itemsSubtotal =
    Math.round(input.items.reduce((acc, item) => acc + item.lineTotal, 0) * 100) / 100;

  const localFallback: StockLogEntry = {
    id: `local-${now}-${Math.random().toString(36).slice(2, 6)}`,
    direction: input.direction,
    reason: input.reason,
    reasonLabel: input.reasonLabel,
    totalUnits,
    items: input.items,
    itemsSubtotal,
    hasShipping: false,
    shippingFee: 0,
    shippingNote: 'Sem frete (movimentação manual)',
    totalCost: itemsSubtotal,
    createdAt: formatPtBrDate(now),
    createdAtTimestamp: now,
  };

  try {
    const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
    if (!token) return { entry: localFallback, persisted: false };
    const res = await fetch('/api/stock-logs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
    });
    if (!res.ok) return { entry: localFallback, persisted: false };
    const data = (await res.json().catch(() => null)) as { log?: unknown } | null;
    const saved = normalizeStockLogs([data?.log])[0];
    return saved
      ? { entry: saved, persisted: true }
      : { entry: localFallback, persisted: false };
  } catch {
    return { entry: localFallback, persisted: false };
  }
}

export async function recordManualStockLog(
  input: RecordManualStockLogInput
): Promise<StockLogEntry | null> {
  const result = await recordManualStockLogResult(input);
  return result?.entry ?? null;
}

function paymentLabel(method?: Order['paymentMethod']): string {
  if (method === 'pix') return 'Pix';
  if (method === 'credit_card') return 'Cartão';
  if (method === 'cash') return 'Dinheiro';
  return 'Pedido';
}

function buildShippingDetails(order: Order): {
  hasShipping: boolean;
  shippingFee: number;
  shippingNote: string;
} {
  const c = order.customer;
  const isPickup =
    c?.number === 'Retirada' ||
    String(c?.street || '').startsWith('Retirada no local');
  const fee = Number(order.deliveryFee || 0);
  if (isPickup) {
    return {
      hasShipping: false,
      shippingFee: 0,
      shippingNote: 'Não (Retirada no local)',
    };
  }
  if (fee > 0) {
    const dist = Number.isFinite(c?.distanceKm) ? ` · ${c.distanceKm} km` : '';
    return {
      hasShipping: true,
      shippingFee: fee,
      shippingNote: `Sim (${money(fee)}${dist})`,
    };
  }
  const dist = Number.isFinite(c?.distanceKm) ? ` · ${c.distanceKm} km` : '';
  return {
    hasShipping: false,
    shippingFee: 0,
    shippingNote: `Não (Frete grátis${dist})`,
  };
}

// Mescla os logs salvos em `stock_logs` com pedidos antigos que ainda não tinham registro dedicado
export function mergeStockLogsWithOrders(
  logs: StockLogEntry[],
  orders: Order[]
): StockLogEntry[] {
  const loggedOrderEvents = new Set<string>();
  for (const log of logs) {
    if (log.orderId) {
      loggedOrderEvents.add(`${log.orderId}:${log.direction}`);
    }
  }

  const synthesized: StockLogEntry[] = [];
  for (const order of orders) {
    if (!order?.id || !Array.isArray(order.items) || order.items.length === 0) continue;

    // Combo conta os componentes no log (N8), usando o snapshot do pedido.
    const items: StockLogItem[] = [];
    for (const line of order.items) {
      const components = line.product?.components;
      if (components?.length) {
        for (const c of components) {
          items.push({
            productId: c.productId,
            productName: `${line.product.name} → componente`,
            quantity: c.quantity * Number(line.quantity || 0),
            unitPrice: 0,
            lineTotal: 0,
          });
        }
      } else {
        const unitPrice = Number(line.product?.price || 0);
        const quantity = Number(line.quantity || 0);
        items.push({
          productId: line.product?.id || '',
          productName: line.product?.name || 'Dindin',
          quantity,
          unitPrice,
          lineTotal: Math.round(unitPrice * quantity * 100) / 100,
        });
      }
    }
    const totalUnits = items.reduce((acc, item) => acc + item.quantity, 0);
    const shipping = buildShippingDetails(order);
    const itemsSubtotal = Number(order.subtotal ?? items.reduce((a, b) => a + b.lineTotal, 0));
    const totalCost = Number(order.total ?? itemsSubtotal + shipping.shippingFee);
    const createdTs = Number(order.createdAtTimestamp || 0);

    if (!loggedOrderEvents.has(`${order.id}:out`)) {
      synthesized.push({
        id: `hist-out-${order.id}`,
        direction: 'out',
        reason: 'order_placed',
        reasonLabel: `Saída por pedido (${paymentLabel(order.paymentMethod)})`,
        totalUnits,
        items,
        orderId: order.id,
        customerName: order.customer?.name || 'Cliente',
        paymentMethod: order.paymentMethod,
        orderStatus: order.status,
        itemsSubtotal,
        ...shipping,
        totalCost,
        createdAt: formatPtBrDate(createdTs, order.createdAt),
        createdAtTimestamp: createdTs,
        source: 'order_history',
      });
    }

    if (
      (order.status === 'Cancelado' || order.status === 'Expirado') &&
      !loggedOrderEvents.has(`${order.id}:in`)
    ) {
      const isExpired = order.status === 'Expirado';
      const releasedTs = Number((order as Order & { releasedAt?: number }).releasedAt || createdTs);
      synthesized.push({
        id: `hist-in-${order.id}`,
        direction: 'in',
        reason: isExpired ? 'order_expired' : 'order_cancelled',
        reasonLabel: isExpired
          ? 'Entrada por pedido expirado (devolução ao estoque)'
          : 'Entrada por pedido cancelado (devolução ao estoque)',
        totalUnits,
        items,
        orderId: order.id,
        customerName: order.customer?.name || 'Cliente',
        paymentMethod: order.paymentMethod,
        orderStatus: order.status,
        itemsSubtotal,
        ...shipping,
        totalCost,
        createdAt: formatPtBrDate(releasedTs, order.createdAt),
        createdAtTimestamp: releasedTs,
        source: 'order_history',
      });
    }
  }

  return [...normalizeStockLogs(logs), ...synthesized].sort(
    (a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0)
  );
}
