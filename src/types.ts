export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  category: 'Gourmet' | 'Caseiro' | 'Combos' | 'Adicionais';
  image: string;
  badge?: string;
  available: boolean;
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

export type OrderStatus = 'Recebido' | 'Em Preparo' | 'Saiu para Entrega' | 'Entregue';

export interface Order {
  id: string;
  customer: CustomerProfile;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: 'pix' | 'credit_card' | 'cash';
  changeFor?: string;
  status: OrderStatus;
  createdAt: string;
}