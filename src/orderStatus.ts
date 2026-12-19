import { normalizeOrder, normalizeOrderStatus } from './normalize.ts';
import type { Order, OrderStatus } from './types';

// Botões de status que o admin vê (nesta ordem) — filtrados pelas transições
// válidas de cada pedido (N7): nem todo status é clicável sempre.
export const ADMIN_STATUS_BUTTONS: OrderStatus[] = [
  'Pedido Recebido',
  'Separado para Entrega',
  'Saiu para Entrega',
  'Entregue',
  'Cancelado',
  'Pronto para Retirada',
];

// Pedidos nesses status saem da lista principal e vão para "Pedidos finalizados"
// (exceto os que precisam de atenção, que o filtro próprio mantém visíveis).
export const isFinalStatus = (status: OrderStatus): boolean =>
  status === 'Entregue' || status === 'Cancelado' || status === 'Expirado';

export const normalizeStatus = (status: string): OrderStatus => normalizeOrderStatus(status);

// Normalização defensiva completa (N1): pedido malformado vira pedido seguro
// ou, sem id, um marcador mínimo que não quebra a tela.
export const normalizeOrderSafe = (order: unknown): Order | null => normalizeOrder(order);
export { normalizeOrder };

const isPickupOrder = (order: Order): boolean =>
  order.deliveryMode === 'pickup' ||
  order.customer?.pickup === true ||
  order.customer?.number === 'Retirada';

// Máquina de estados do admin (N7): só avanço válido + cancelamento.
// - Dinheiro aguardando confirmação: confirmar ("Pedido Recebido") ou cancelar.
// - Pix/cartão aguardando pagamento (não verificado): só cancelar — nunca
//   marcar recebido/entregue sem pagamento.
// - Entregue/Cancelado/Expirado: terminal, sem reabrir nem voltar.
export function allowedNextStatuses(order: Order): OrderStatus[] {
  const pickup = isPickupOrder(order);
  switch (order.status) {
    case 'Aguardando Pagamento': {
      const canConfirm =
        order.paymentMethod === 'cash' || order.cashConfirmationPending || order.paidVerified;
      return canConfirm ? ['Pedido Recebido', 'Cancelado'] : ['Cancelado'];
    }
    case 'Pedido Recebido':
      return pickup
        ? ['Pronto para Retirada', 'Cancelado']
        : ['Separado para Entrega', 'Cancelado'];
    case 'Separado para Entrega':
      return pickup
        ? ['Pronto para Retirada', 'Cancelado']
        : ['Saiu para Entrega', 'Cancelado'];
    case 'Saiu para Entrega':
      return ['Entregue', 'Cancelado'];
    case 'Pronto para Retirada':
      return ['Entregue', 'Cancelado'];
    default:
      return [];
  }
}

export function isValidTransition(order: Order, next: OrderStatus): boolean {
  return allowedNextStatuses(order).includes(next);
}

// Pedido já pago (para confirmação explícita de reembolso ao cancelar, D4).
export function isPaidOrder(order: Order): boolean {
  if (order.paidVerified) return true;
  if (order.paymentMethod === 'cash') return order.status === 'Entregue';
  return order.status !== 'Aguardando Pagamento' && order.status !== 'Expirado';
}
