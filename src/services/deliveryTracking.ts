// Link de acompanhamento da entrega flash (Uber/99/etc.) — funções puras
// usadas pelo painel (pop-up obrigatório ao clicar "Saiu pra entrega"), pela
// tela do cliente (botão "Acompanhe sua entrega") e pelos testes. O servidor
// valida de novo em api/_stock.js (validateTrackingUrl) antes de gravar.
import type { Order, OrderStatus } from '../types';

export const TRACKING_LINK_REQUIRED_MESSAGE =
  'Cole o link de acompanhamento da viagem (Uber, 99 ou outro serviço) para marcar como "Saiu pra entrega".';
export const TRACKING_LINK_INVALID_MESSAGE =
  'Link inválido: cole o endereço completo de acompanhamento, começando com https:// (ex.: link da Uber ou da 99).';

export function validateTrackingUrl(
  raw: unknown
): { ok: true; url: string } | { ok: false; error: string } {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ok: false, error: TRACKING_LINK_REQUIRED_MESSAGE };
  if (text.length > 2000 || /\s/.test(text)) {
    return { ok: false, error: TRACKING_LINK_INVALID_MESSAGE };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: TRACKING_LINK_INVALID_MESSAGE };
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    !parsed.hostname.includes('.') ||
    parsed.username ||
    parsed.password
  ) {
    return { ok: false, error: TRACKING_LINK_INVALID_MESSAGE };
  }
  return { ok: true, url: parsed.toString() };
}

export const isFlashOrder = (order: Pick<Order, 'deliveryMode' | 'customer'>): boolean =>
  order.deliveryMode === 'flash' ||
  (order.deliveryMode === undefined && order.customer?.deliveryMode === 'flash');

// Só a entrega flash pede link ao sair pra entrega; agendada (entrega
// própria) e retirada nunca pedem.
export function requiresTrackingLink(
  order: Pick<Order, 'deliveryMode' | 'customer'>,
  nextStatus: OrderStatus
): boolean {
  return nextStatus === 'Saiu para Entrega' && isFlashOrder(order);
}

// Botão do cliente: só flash, já saiu pra entrega e com link válido salvo.
// Pedido antigo sem link simplesmente não mostra botão.
export function trackingUrlForCustomer(
  order: Pick<Order, 'deliveryMode' | 'customer' | 'status' | 'deliveryTrackingUrl'>
): string | null {
  if (!isFlashOrder(order) || order.status !== 'Saiu para Entrega') return null;
  const result = validateTrackingUrl(order.deliveryTrackingUrl);
  return result.ok ? result.url : null;
}

// ---------- Clique na notificação "saiu pra entrega" ----------
// O push NÃO carrega o link da corrida (não vaza em aparelho compartilhado
// nem no payload): ele abre o site em /?tab=orders&track=<pedido>. O site,
// já autenticado pelo cookie do dono, busca os pedidos dele e só então
// redireciona para o link salvo — uma única vez, limpando a URL.
export function parseTrackOrderId(search: string): string | null {
  try {
    const params = new URLSearchParams(String(search || '').replace(/\?/g, '&'));
    const id = params.get('track');
    return id && /^[A-Za-z0-9_-]{3,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// Decide o redirecionamento a partir dos pedidos DO DONO já carregados:
// só flash + saiu pra entrega + link válido. Qualquer outro caso (sem link,
// agendada/retirada, outro status, pedido de outra pessoa/inexistente)
// devolve null e a tela normal do pedido abre, sem redirecionar.
export function trackingRedirectUrl(
  orders: Pick<Order, 'id' | 'deliveryMode' | 'customer' | 'status' | 'deliveryTrackingUrl'>[],
  trackOrderId: string | null
): string | null {
  if (!trackOrderId) return null;
  const order = (orders || []).find((o) => o.id === trackOrderId);
  if (!order) return null;
  return trackingUrlForCustomer(order);
}
