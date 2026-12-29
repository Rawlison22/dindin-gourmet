// Navegação por gesto de arrastar entre abas (pedido do Luan em
// 2026-12-22 no cliente e em 2026-12-29 no admin, mesmo gesto):
// arrastar da direita para a esquerda avança para a aba seguinte; da
// esquerda para a direita volta. Só nas páginas principais das abas —
// com menu/detalhe/modal aberto o gesto não funciona (a trava fica em
// quem conhece os overlays: App no cliente, AdminPanel no admin).
// As funções genéricas recebem a ordem das abas; os nomes antigos do
// cliente são atalhos para a ordem dele, sem lógica paralela.

export type ClientTab = 'shop' | 'cart' | 'orders';

// Ordem real da barra inferior do cliente: Início, Carrinho, Pedidos.
export const CLIENT_TAB_ORDER: ClientTab[] = ['shop', 'cart', 'orders'];

export type AdminTab =
  | 'panel'
  | 'orders'
  | 'products'
  | 'coupons'
  | 'accounting'
  | 'moderation'
  | 'production';

// Ordem real das abas do topo do admin.
export const ADMIN_TAB_ORDER: AdminTab[] = [
  'panel',
  'orders',
  'products',
  'coupons',
  'accounting',
  'moderation',
  'production',
];

// Faixa da borda onde o gesto NÃO começa, para não brigar com o gesto de
// voltar do navegador/iOS.
export const SWIPE_EDGE_PX = 24;
// Distância mínima (ou fração da largura) para completar a troca.
export const SWIPE_MIN_DISTANCE_PX = 70;
export const SWIPE_MIN_DISTANCE_RATIO = 0.18;
// Velocidade (px/ms) que completa a troca mesmo com arrasto curto.
export const SWIPE_MIN_VELOCITY = 0.35;
// Respiro entre a página atual e a vizinha durante o arrasto (slide).
export const SWIPE_PAGE_GAP_PX = 16;

/** Aba vizinha na direção do arrasto (dx<0 avança, dx>0 volta) ou null nas pontas. */
export function neighborInOrder<T extends string>(
  order: readonly T[],
  tab: T,
  dx: number
): T | null {
  const index = order.indexOf(tab);
  if (index < 0 || dx === 0) return null;
  const next = index + (dx < 0 ? 1 : -1);
  return next >= 0 && next < order.length ? order[next] : null;
}

export function neighborTab(tab: ClientTab, dx: number): ClientTab | null {
  return neighborInOrder(CLIENT_TAB_ORDER, tab, dx);
}

/**
 * Deslocamento visual durante o arrasto: acompanha o dedo; nas pontas
 * (sem aba vizinha naquela direção) oferece resistência, como nos apps
 * nativos, em vez de deslizar para o vazio.
 */
export function resistedOffsetInOrder<T extends string>(
  order: readonly T[],
  tab: T,
  dx: number
): number {
  if (neighborInOrder(order, tab, dx)) return dx;
  const resisted = dx * 0.35;
  const cap = 90;
  return Math.max(-cap, Math.min(cap, resisted));
}

export function resistedOffset(tab: ClientTab, dx: number): number {
  return resistedOffsetInOrder(CLIENT_TAB_ORDER, tab, dx);
}

/**
 * Ao soltar: completa a troca se arrastou o bastante ou rápido o
 * bastante na direção de uma aba vizinha; senão volta para a aba atual.
 */
export function swipeDecisionInOrder<T extends string>(
  order: readonly T[],
  tab: T,
  dx: number,
  velocityPxPerMs: number,
  viewportWidth: number
): T | null {
  const target = neighborInOrder(order, tab, dx);
  if (!target) return null;
  const distance = Math.abs(dx);
  const enoughDistance =
    distance >= SWIPE_MIN_DISTANCE_PX || distance >= viewportWidth * SWIPE_MIN_DISTANCE_RATIO;
  const enoughVelocity =
    Math.abs(velocityPxPerMs) >= SWIPE_MIN_VELOCITY &&
    Math.sign(velocityPxPerMs) === Math.sign(dx) &&
    distance >= 24;
  return enoughDistance || enoughVelocity ? target : null;
}

export function swipeDecision(
  tab: ClientTab,
  dx: number,
  velocityPxPerMs: number,
  viewportWidth: number
): ClientTab | null {
  return swipeDecisionInOrder(CLIENT_TAB_ORDER, tab, dx, velocityPxPerMs, viewportWidth);
}

/**
 * Lado em que a página vizinha fica em relação à atual: +1 quando ela
 * entra pela direita (aba seguinte), -1 quando entra pela esquerda
 * (aba anterior), null se não forem vizinhas.
 */
export function neighborSideInOrder<T extends string>(
  order: readonly T[],
  tab: T,
  neighbor: T | null
): 1 | -1 | null {
  if (!neighbor) return null;
  const diff = order.indexOf(neighbor) - order.indexOf(tab);
  if (diff === 1) return 1;
  if (diff === -1) return -1;
  return null;
}

export function neighborSide(tab: ClientTab, neighbor: ClientTab | null): 1 | -1 | null {
  return neighborSideInOrder(CLIENT_TAB_ORDER, tab, neighbor);
}

/**
 * Transform da página vizinha durante o arrasto/animação: ela já nasce
 * encostada ao lado da atual (100% da largura + respiro) e acompanha o
 * mesmo deslocamento do dedo, então nunca aparece tela em branco atrás
 * da página que está saindo (pedido do Luan em 2026-12-23).
 */
export function neighborTranslateXInOrder<T extends string>(
  order: readonly T[],
  tab: T,
  neighbor: T | null,
  offsetPx: number
): string | undefined {
  const side = neighborSideInOrder(order, tab, neighbor);
  if (!side) return undefined;
  return `translateX(calc(${side * 100}% + ${side * SWIPE_PAGE_GAP_PX + offsetPx}px))`;
}

export function neighborTranslateX(
  tab: ClientTab,
  neighbor: ClientTab | null,
  offsetPx: number
): string | undefined {
  return neighborTranslateXInOrder(CLIENT_TAB_ORDER, tab, neighbor, offsetPx);
}

/**
 * Deslocamento final para completar a troca: a página atual sai inteira
 * (largura da página + respiro) e a vizinha ocupa o lugar dela.
 */
export function swipeCompleteOffsetInOrder<T extends string>(
  order: readonly T[],
  tab: T,
  neighbor: T | null,
  pageWidthPx: number
): number {
  const side = neighborSideInOrder(order, tab, neighbor);
  if (!side) return 0;
  return -side * (pageWidthPx + SWIPE_PAGE_GAP_PX);
}

export function swipeCompleteOffset(
  tab: ClientTab,
  neighbor: ClientTab | null,
  pageWidthPx: number
): number {
  return swipeCompleteOffsetInOrder(CLIENT_TAB_ORDER, tab, neighbor, pageWidthPx);
}
