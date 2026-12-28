import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import type { CouponType, CustomerProfile, DeliveryMode, Order, OrderStatus } from '../types';
import { normalizeOrder, normalizeOrders } from '../normalize';

const ORDERS_COLLECTION = 'orders';

function dedupeOrders(orders: Order[]): Order[] {
  return normalizeOrders(orders);
}

export async function createOrderInFirestore(order: Order): Promise<void> {
  if (!db) return;
  const cleanOrder = JSON.parse(JSON.stringify(order));
  await setDoc(doc(db, ORDERS_COLLECTION, order.id), cleanOrder);
}

// Mudança de status pelo painel passa pelo servidor (admin autenticado):
// é lá que a regra "flash só sai pra entrega com link de acompanhamento"
// é garantida. trackingUrl só é enviado na saída/correção do link da flash.
export async function updateOrderStatusOnServer(
  orderId: string,
  status: OrderStatus,
  trackingUrl?: string
): Promise<{ status: OrderStatus; deliveryTrackingUrl?: string }> {
  const data = await postJson<{ status: OrderStatus; deliveryTrackingUrl?: string }>(
    '/api/order-status',
    { orderId, status, ...(trackingUrl !== undefined ? { trackingUrl } : {}) },
    true
  );
  return data;
}

// Cliente confirma "Recebi meu pedido": posse pelo cookie assinado; o
// servidor só aceita dono + pedido a caminho e marca entregue.
export async function confirmOrderReceivedOnServer(
  orderId: string
): Promise<{ status: OrderStatus; alreadyConfirmed?: boolean }> {
  return postJson('/api/order-status', { action: 'customer-received', orderId });
}

export async function deleteOrderFromFirestore(orderId: string): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(db, ORDERS_COLLECTION, orderId));
}

export function subscribeAllOrders(
  onData: (orders: Order[]) => void,
  onError?: (err: unknown) => void
) {
  if (!db) return () => {};
  const q = query(collection(db, ORDERS_COLLECTION), orderBy('createdAtTimestamp', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs.map((d) => {
        const data = (d.data() || {}) as Record<string, unknown>;
        return { ...data, id: typeof data.id === 'string' && data.id ? data.id : d.id };
      });
      onData(dedupeOrders(list as unknown as Order[]));
    },
    onError
  );
}

export async function fetchMyOrdersFromServer(): Promise<Order[] | null> {
  try {
    // Identidade só pelo cookie assinado de sessão (o servidor deriva o
    // guestId dele); nenhum fingerprint é enviado para ler pedidos (A16/C3).
    const res = await fetch('/api/device-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'my-orders' }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { orders?: unknown } | null;
    if (!Array.isArray(data?.orders)) return null;
    return normalizeOrders(data.orders);
  } catch {
    return null;
  }
}

// ---------- Servidor (estoque): criar pedido, cancelar/expirar e liberar reservas ----------
export class OrderError extends Error {
  code?: string;
  status?: number;
  // true quando não sabemos se o servidor criou o pedido (timeout/rede/5xx):
  // o orderId pendente deve ser mantido para o retry idempotente (D3).
  uncertain?: boolean;
}

export const CHECKOUT_TIMEOUT_MS = 25_000;
export const UNCERTAIN_ORDER_MESSAGE =
  'A resposta demorou demais e não sabemos se o pedido foi registrado. Confira em Pedidos antes de tentar de novo — se ele estiver lá, não finalize outra vez.';

async function postJson<T>(
  path: string,
  body: unknown,
  withAdminToken = false,
  timeoutMs = CHECKOUT_TIMEOUT_MS
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (withAdminToken && auth?.currentUser) {
    headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin', // cookie de posse p/ cancelar e cupom 1/cliente
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    const wrapped = new OrderError(isTimeout ? UNCERTAIN_ORDER_MESSAGE : UNCERTAIN_ORDER_MESSAGE);
    wrapped.code = isTimeout ? 'timeout' : 'network';
    wrapped.uncertain = true;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!res.ok) {
    const err = new OrderError(data.error || 'Não foi possível concluir. Tente novamente.');
    err.code = data.code;
    err.status = res.status;
    // 5xx: o pedido pode ter sido criado antes da falha — incerto (D3).
    err.uncertain = res.status >= 500;
    throw err;
  }
  return data;
}

export interface PlaceOrderPayload {
  orderId: string;
  idempotencyKey?: string;
  pickup?: boolean;
  deliveryMode?: DeliveryMode;
  scheduledDate?: string;
  scheduledTime?: string;
  customer: CustomerProfile;
  items: { productId: string; quantity: number }[];
  deliveryFee: number;
  paymentMethod: Order['paymentMethod'];
  changeFor?: string;
  couponCode?: string;
}

export interface ValidatedCouponResult {
  code: string;
  type: CouponType;
  value: number;
  discount: number;
}

export async function validateCouponOnServer(params: {
  code: string;
  subtotal: number;
  deliveryFee: number;
  paymentMethod: Order['paymentMethod'];
  whatsapp?: string;
}): Promise<ValidatedCouponResult> {
  // Sem guestId no corpo: o servidor deriva a identidade do cookie assinado.
  const data = await postJson<{ coupon: ValidatedCouponResult }>('/api/place-order', {
    action: 'validate-coupon',
    ...params,
  });
  return data.coupon;
}

// Cria o pedido, debita o estoque e (Pix/cartão) devolve o link de pagamento
export async function placeOrderOnServer(payload: PlaceOrderPayload): Promise<Order> {
  const data = await postJson<{ order: unknown }>('/api/place-order', payload);
  const order = normalizeOrder(data.order);
  if (!order) {
    const err = new OrderError(UNCERTAIN_ORDER_MESSAGE);
    err.code = 'bad_response';
    err.uncertain = true;
    throw err;
  }
  return order;
}

// Cria encomenda de festa/evento (sem baixa de estoque); Pix/cartão devolve
// o link cobrando o devido agora (50% ou 100%).
export async function placeEncomendaOnServer(payload: Record<string, unknown>): Promise<Order> {
  const data = await postJson<{ order: unknown }>('/api/place-order', payload);
  const order = normalizeOrder(data.order);
  if (!order) {
    const err = new OrderError(UNCERTAIN_ORDER_MESSAGE);
    err.code = 'bad_response';
    err.uncertain = true;
    throw err;
  }
  return order;
}

export async function cancelOrderOnServer(
  orderId: string,
  mode: 'cancel' | 'expire' | 'admin'
): Promise<void> {
  await postJson('/api/cancel-order', { orderId, mode }, mode === 'admin');
}

export async function sweepExpiredOnServer(): Promise<void> {
  await fetch('/api/sweep-expired', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
}
