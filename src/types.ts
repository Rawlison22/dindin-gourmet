// Item de um combo: quantas unidades de qual dindin saem do estoque a cada combo vendido
export interface ProductComponent {
  productId: string;
  quantity: number;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  category?: string;
  image: string;
  badge?: string;
  available: boolean;
  stock?: number; // unidades em estoque (sem valor = esgotado)
  components?: ProductComponent[]; // preenchido só em combos (combo não tem estoque próprio)
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export interface CustomerProfile {
  guestId: string;
  name: string;
  whatsapp: string;
  cep: string;
  street: string;
  neighborhood: string;
  city: string;
  number: string;
  complement?: string;
  distanceKm: number;
}

export type OrderStatus =
  | 'Aguardando Pagamento'
  | 'Pedido Recebido'
  | 'Separado para Entrega'
  | 'Saiu para Entrega'
  | 'Pronto para Retirada'
  | 'Entregue'
  | 'Cancelado'
  | 'Expirado';

export interface Order {
  id: string;
  customer: CustomerProfile;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: 'pix' | 'credit_card' | 'cash';
  changeFor?: string;
  checkoutUrl?: string;
  expiresAt?: number;
  status: OrderStatus;
  createdAt: string;
  createdAtTimestamp?: number;
}
