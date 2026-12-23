// Navegação por gesto de arrastar entre as abas do cliente (pedido do
// Luan em 2026-12-22): arrastar da direita para a esquerda avança para a
// aba seguinte da barra inferior; da esquerda para a direita volta.
// Só nas páginas principais das abas — com menu/detalhe/modal aberto o
// gesto não funciona (a trava fica no App, que conhece os overlays).

export type ClientTab = 'shop' | 'cart' | 'orders';

// Ordem real da barra inferior do cliente: Início, Carrinho, Pedidos.
export const CLIENT_TAB_ORDER: ClientTab[] = ['shop', 'cart', 'orders'];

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
export function neighborTab(tab: ClientTab, dx: number): ClientTab | null {
  const index = CLIENT_TAB_ORDER.indexOf(tab);
  if (index < 0 || dx === 0) return null;
  const next = index + (dx < 0 ? 1 : -1);
  return next >= 0 && next < CLIENT_TAB_ORDER.length ? CLIENT_TAB_ORDER[next] : null;
}

/**
 * Deslocamento visual durante o arrasto: acompanha o dedo; nas pontas
 * (sem aba vizinha naquela direção) oferece resistência, como nos apps
 * nativos, em vez de deslizar para o vazio.
 */
export function resistedOffset(tab: ClientTab, dx: number): number {
  if (neighborTab(tab, dx)) return dx;
  const resisted = dx * 0.35;
  const cap = 90;
  return Math.max(-cap, Math.min(cap, resisted));
}

/**
 * Ao soltar: completa a troca se arrastou o bastante ou rápido o
 * bastante na direção de uma aba vizinha; senão volta para a aba atual.
 */
export function swipeDecision(
  tab: ClientTab,
  dx: number,
  velocityPxPerMs: number,
  viewportWidth: number
): ClientTab | null {
  const target = neighborTab(tab, dx);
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

/**
 * Lado em que a página vizinha fica em relação à atual: +1 quando ela
 * entra pela direita (aba seguinte), -1 quando entra pela esquerda
 * (aba anterior), null se não forem vizinhas.
 */
export function neighborSide(tab: ClientTab, neighbor: ClientTab | null): 1 | -1 | null {
  if (!neighbor) return null;
  const diff = CLIENT_TAB_ORDER.indexOf(neighbor) - CLIENT_TAB_ORDER.indexOf(tab);
  if (diff === 1) return 1;
  if (diff === -1) return -1;
  return null;
}

/**
 * Transform da página vizinha durante o arrasto/animação: ela já nasce
 * encostada ao lado da atual (100% da largura + respiro) e acompanha o
 * mesmo deslocamento do dedo, então nunca aparece tela em branco atrás
 * da página que está saindo (pedido do Luan em 2026-12-23).
 */
export function neighborTranslateX(
  tab: ClientTab,
  neighbor: ClientTab | null,
  offsetPx: number
): string | undefined {
  const side = neighborSide(tab, neighbor);
  if (!side) return undefined;
  return `translateX(calc(${side * 100}% + ${side * SWIPE_PAGE_GAP_PX + offsetPx}px))`;
}

/**
 * Deslocamento final para completar a troca: a página atual sai inteira
 * (largura da página + respiro) e a vizinha ocupa o lugar dela.
 */
export function swipeCompleteOffset(
  tab: ClientTab,
  neighbor: ClientTab | null,
  pageWidthPx: number
): number {
  const side = neighborSide(tab, neighbor);
  if (!side) return 0;
  return -side * (pageWidthPx + SWIPE_PAGE_GAP_PX);
}
