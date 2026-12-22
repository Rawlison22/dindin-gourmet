// Destino do clique numa notificação (push/local): cada aviso leva direto
// ao assunto dele. As URLs são montadas no servidor (api/_push.js) e aqui
// o app interpreta os parâmetros ao abrir — com o app fechado, aberto em
// outra tela (service worker navega a aba) ou após login do admin (o alvo
// fica guardado na sessão até o painel abrir).

export interface AdminNotificationTarget {
  orderId?: string;
  section?: 'reviews' | 'feedbacks';
  itemId?: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const safeId = (value: string | null): string | undefined =>
  value && SAFE_ID.test(value) ? value : undefined;

function paramsOf(search: string): URLSearchParams {
  return new URLSearchParams(String(search || '').replace(/\?/g, '&'));
}

// Admin (entrada /admin): ?adminOrder=<id> (pedido) ou
// ?adminSection=reviews|feedbacks&adminItem=<id> (moderação).
// Links antigos ?tab=admin&... continuam interpretados (main.tsx redireciona).
export function parseAdminNotificationTarget(
  search: string
): AdminNotificationTarget | null {
  const params = paramsOf(search);
  const orderId = safeId(params.get('adminOrder'));
  if (orderId) return { orderId };
  const sectionParam = params.get('adminSection');
  if (sectionParam === 'reviews' || sectionParam === 'feedbacks') {
    return { section: sectionParam, itemId: safeId(params.get('adminItem')) };
  }
  return null;
}

// Cliente: ?tab=orders&order=<id> destaca aquele pedido na aba Pedidos.
export function parseGuestOrderTarget(search: string): string | null {
  return safeId(paramsOf(search).get('order')) ?? null;
}
