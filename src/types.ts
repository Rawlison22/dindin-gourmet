// Item de um combo: quantas unidades de qual dindin saem do estoque a cada combo vendido
export interface ProductComponent {
  productId: string;
  quantity: number;
  // Nome do sabor gravado no snapshot do pedido (servidor grava ao criar o
  // pedido); no cadastro do produto o nome vem do produto referenciado.
  name?: string;
}

// Foto ou vídeo extra da vitrine do produto (a foto principal continua em `Product.image`)
export interface ProductMedia {
  type: 'image' | 'video';
  url: string; // endereço https:// (Firebase Storage ou link) ou, só para fotos pequenas, data:image/...
}

export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  costPrice?: number; // custo unitário de produção (opcional, usado na Contabilidade)
  category?: string;
  image: string;
  media?: ProductMedia[]; // fotos e vídeos adicionais, exibidos ao abrir o produto
  badge?: string;
  available: boolean;
  stock?: number; // unidades em estoque (sem valor = esgotado)
  components?: ProductComponent[]; // preenchido só em combos (combo não tem estoque próprio)
}

export interface CartItem {
  product: Product;
  quantity: number;
}

export type DeliveryMode = 'flash' | 'scheduled' | 'pickup';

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
  pickup?: boolean;
  deliveryMode?: DeliveryMode;
  scheduledDate?: string;
  scheduledTime?: string;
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

export interface EncomendaInfo {
  eventDate: string;
  eventTime?: string;
  totalUnits: number;
  flavors: { flavorId: string; name: string; kind: 'fruta' | 'gourmet'; unitPrice: number; quantity: number }[];
  tagText?: string;
  // Foto de referência da personalização enviada pelo cliente (data URL
  // JPEG pequena, guardada junto da encomenda; só com caixas compradas).
  referenceImage?: string;
  // Caixas: 'return' = não fica com as caixas (devolução obrigatória no
  // mesmo estado); 'buy' = caixas personalizadas compradas (tamanho/qtd,
  // tag liberada). styrofoamBox é o campo antigo, mantido p/ leitura.
  boxOption?: 'return' | 'buy';
  boxes?: { sizeId: string; name: string; quantity: number; unitPriceCents: number | null }[];
  boxesCents?: number;
  boxesPricePending?: boolean;
  boxReturnNotice?: string;
  styrofoamBox?: boolean;
  fulfillment: 'flash' | 'pickup';
  address?: string;
  cep?: string;
  number?: string;
  street?: string;
  neighborhood?: string;
  city?: string;
  distanceKm?: number;
  deliveryFeeCents?: number;
  complement?: string;
  notes?: string;
  payPlan: 'half' | 'full';
  itemsCents?: number;
  totalCents: number;
  dueNowCents: number;
  balanceCents: number;
  paidCents?: number;
}

export interface Order {
  id: string;
  kind?: 'encomenda';
  encomenda?: EncomendaInfo;
  customer: CustomerProfile;
  items: CartItem[];
  subtotal: number;
  deliveryFee: number;
  deliveryMode?: DeliveryMode;
  scheduledDate?: string;
  scheduledTime?: string;
  flashEstimateMin?: number;
  flashEstimateMax?: number;
  // Link de acompanhamento da corrida (Uber/99/etc.), só entrega flash:
  // o admin cola ao marcar "Saiu para Entrega" e o cliente vê o botão
  // "Acompanhe sua entrega". Pedidos antigos não têm o campo.
  deliveryTrackingUrl?: string;
  trafficRatio?: number;
  discount?: number;
  couponCode?: string;
  costSubtotal?: number;
  costComplete?: boolean;
  total: number;
  paymentMethod: 'pix' | 'credit_card' | 'cash';
  changeFor?: string;
  checkoutUrl?: string;
  expiresAt?: number;
  status: OrderStatus;
  createdAt: string;
  createdAtTimestamp?: number;
  deliveredAt?: number;
  statusUpdatedAt?: number;
  deliveredBy?: 'admin' | 'customer';
  customerConfirmedAt?: number;
  reviewed?: boolean;
  reviewedAt?: number;
  cashConfirmationPending?: boolean;
  needsAdminAttention?: boolean;
  attentionReason?: string;
  paidVerified?: boolean;
  manualPaymentConfirmed?: boolean;
  manualPaymentConfirmedAt?: number;
  manualBalanceConfirmed?: boolean;
  refundPending?: boolean;
  refundPendingAmountCents?: number;
  attentionAmountCents?: number;
  refundedAt?: number;
  attentionResolvedAt?: number;
}

export interface StoreSettings {
  open: boolean;
  closedMessage: string;
  // Interruptor do painel: false = entrega agendada indisponível (o dono,
  // que faz as entregas agendadas, desligou). Ausente/true = disponível,
  // que é o comportamento de sempre.
  scheduledDeliveryEnabled: boolean;
  updatedAt?: number;
}

export type CouponType =
  | 'percent'
  | 'fixed'
  | 'free_shipping'
  | 'shipping_percent'
  | 'shipping_fixed';

export interface Coupon {
  code: string;
  type: CouponType;
  value: number;
  minSubtotal?: number;
  maxUses?: number;
  onePerCustomer?: boolean;
  usedCount?: number;
  active: boolean;
  expiresAt?: number;
  createdAtTimestamp?: number;
}

export interface ReviewItemSnapshot {
  productId: string;
  productName: string;
  quantity: number;
  isCombo?: boolean;
  componentsSummary?: string;
}

export interface ProductReview {
  id: string;
  orderId: string;
  name: string;
  rating: number;
  comment: string;
  items: ReviewItemSnapshot[];
  createdAt: string;
  createdAtTimestamp: number;
}

export type StockLogDirection = 'in' | 'out';

export type StockLogReason =
  | 'order_placed'
  | 'order_reclaimed'
  | 'order_cancelled'
  | 'order_expired'
  | 'manual_adjust'
  | 'product_create'
  | 'product_edit'
  | 'product_delete'
  | 'seed_import';

export interface StockLogItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface StockLogEntry {
  id: string;
  direction: StockLogDirection;
  reason: StockLogReason;
  reasonLabel: string;
  totalUnits: number;
  items: StockLogItem[];
  orderId?: string;
  customerName?: string;
  paymentMethod?: Order['paymentMethod'];
  orderStatus?: string;
  itemsSubtotal: number;
  discount?: number;
  couponCode?: string;
  hasShipping: boolean;
  shippingFee: number;
  shippingNote: string;
  totalCost: number;
  createdAt: string;
  createdAtTimestamp: number;
  source?: 'firestore' | 'order_history';
}

// ---------- Estoque de produção (insumos) — só admin, página /producao ----------
export type IngredientUnit = 'ml' | 'g' | 'un';

export interface ProductionIngredient {
  id: string;
  name: string;
  unit: IngredientUnit;
  quantity: number;
  minQuantity: number | null;
  createdAt?: number;
  updatedAt?: number;
}

export interface RecipeItem {
  ingredientId: string;
  quantityPerUnit: number; // na unidade do insumo, por 1 dindin
}

export interface ProductionRecipe {
  id: string; // = productId
  productId: string;
  productName: string;
  items: RecipeItem[];
  updatedAt?: number;
}

export interface ProductionDebit {
  ingredientId: string;
  ingredientName: string;
  unit: IngredientUnit;
  quantity: number;
  balanceAfter: number;
}

export interface ProductionMovement {
  id: string;
  type: 'production' | 'purchase' | 'adjustment';
  createdAt: number;
  productId?: string;
  productName?: string;
  quantity?: number;
  stockAfter?: number;
  noRecipe?: boolean;
  debits?: ProductionDebit[];
  ingredientId?: string;
  ingredientName?: string;
  unit?: IngredientUnit;
  delta?: number;
  balanceAfter?: number;
  note?: string;
}

export interface ProductionProduct {
  id: string;
  name: string;
  stock: number;
  available: boolean;
  isCombo: boolean;
}

export interface ShoppingListItem {
  ingredientId: string;
  name: string;
  unit: IngredientUnit;
  quantity: number;
  minQuantity: number | null;
  missing: number;
}

export interface ProductionState {
  ingredients: ProductionIngredient[];
  recipes: ProductionRecipe[];
  movements: ProductionMovement[];
  products: ProductionProduct[];
  shoppingList: ShoppingListItem[];
}
