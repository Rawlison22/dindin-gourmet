import type { Order, OrderStatus } from './types';

// Botões de status que o admin vê (nesta ordem)
export const ADMIN_STATUS_BUTTONS: OrderStatus[] = [
  'Pedido Recebido',
  'Separado para Entrega',
  'Saiu para Entrega',
  'Entregue',
  'Cancelado',
  'Pronto para Retirada',
];

// Pedidos nesses status saem da lista principal e vão para "Pedidos finalizados"
export const isFinalStatus = (status: OrderStatus): boolean =>
  status === 'Entregue' || status === 'Cancelado';

// Pedidos antigos salvos com os nomes de antes continuam aparecendo certo
const LEGACY: Record<string, OrderStatus> = {
  Recebido: 'Pedido Recebido',
  'Em Preparo': 'Separado para Entrega',
};

export const normalizeStatus = (status: string): OrderStatus => LEGACY[status] ?? (status as OrderStatus);

export const normalizeOrder = (order: Order): Order => ({ ...order, status: normalizeStatus(order.status) });
 
