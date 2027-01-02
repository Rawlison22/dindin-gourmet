import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  ChevronRight,
  ClipboardList,
  Download,
  Factory,
  Film,
  ImagePlus,
  MessageSquareWarning,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Store,
  Tag,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { INITIAL_PRODUCTS } from '../data/mockProducts';
import {
  allowedNextStatuses,
  isFinalStatus,
  isPaidOrder,
  isQueuePriorityOrder,
  queueWaitMinutes,
} from '../orderStatus';
import { sweepExpiredOnServer } from '../services/orderService';
import { adminMessageKind, escapeCsvCell, parseStockInput, summarizeAccounting } from '../normalize';
import { parseMoneyBR } from '../services/shippingService';
import { playNotificationSound, shouldAlertNewOrders } from '../services/notificationSound';
import { deleteCoupon, normalizeCouponCode, saveCoupon, toggleCouponActive } from '../services/couponService';
import {
  INLINE_BUDGET_CHARS,
  MAX_GALLERY_ITEMS,
  processExternalMediaUrl,
  processMediaFile,
  storageReady,
} from '../services/mediaService';
import { auth } from '../firebase';
import {
  adjustStock,
  deleteProduct,
  saveProduct,
  seedProducts,
  subscribeProductCosts,
} from '../services/productService';
import { checkLowStockPush, isPushSupported, sendProductHighlightPush, sendRestockPush } from '../services/pushService';
import { recordManualStockLog, recordManualStockLogResult } from '../services/stockLogService';
import {
  saveScheduledDeliveryEnabled,
  saveStoreSettings,
} from '../services/storeSettingsService';
import { isCombo, orderItemComboDescription, unitsAvailable } from '../stock';
import {
  ADMIN_TAB_ORDER,
  SWIPE_EDGE_PX,
  neighborInOrder,
  neighborTranslateXInOrder,
  resistedOffsetInOrder,
  swipeCompleteOffsetInOrder,
  swipeDecisionInOrder,
  type AdminTab,
} from '../services/tabSwipe';
import type {
  Coupon,
  CouponType,
  Order,
  OrderStatus,
  Product,
  ProductComponent,
  ProductMedia,
  StockLogEntry,
  StoreSettings,
} from '../types';

const DEFAULT_IMAGE =
  'https://images.unsplash.com/photo-1563805042-7684c019e1cb?auto=format&fit=crop&w=600&q=80';

const PAYMENT_LABELS: Record<Order['paymentMethod'], string> = {
  pix: 'Pix',
  credit_card: 'Cartão de crédito',
  cash: 'Dinheiro',
};
const paymentLabel = (method: string): string =>
  PAYMENT_LABELS[method as Order['paymentMethod']] ?? method;

function formatWhatsAppLink(raw: string, orderId: string, name: string): string | null {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length >= 12) digits = digits.slice(2);
  digits = digits.replace(/^0+/, '');
  if (digits.length !== 10 && digits.length !== 11) return null;
  const text = encodeURIComponent(`Olá ${name || ''}! Sobre seu pedido ${orderId} na Dindins Gourmet | Sonho Realizado:`);
  return `https://wa.me/55${digits}?text=${text}`;
}

interface ProductDraft {
  id?: string;
  name: string;
  description: string;
  price: string;
  costPrice: string;
  image: string;
  media: ProductMedia[];
  badge: string;
  available: boolean;
  previousAvailable?: boolean;
  stock: string;
  previousStock?: number;
  isCombo: boolean;
  components: Record<string, string>;
}

const emptyDraft = (): ProductDraft => ({
  name: '',
  description: '',
  price: '',
  costPrice: '',
  image: '',
  media: [],
  badge: '',
  available: true,
  stock: '0',
  isCombo: false,
  components: {},
});

interface AdminPanelProps {
  firebaseReady: boolean;
  productsLoading: boolean;
  productsError?: string;
  products: Product[];
  ordersToShowInAdmin: Order[];
  storeSettings: StoreSettings;
  coupons: Coupon[];
  stockLogs: StockLogEntry[];
  setStockLogs: React.Dispatch<React.SetStateAction<StockLogEntry[]>>;
  mergedStockLogs: StockLogEntry[];
  loadingStockLogs: boolean;
  onRefreshStockLogs: () => Promise<void>;
  pushPermission: NotificationPermission | 'unsupported';
  enablingPush: boolean;
  isIos: boolean;
  isStandalone: boolean;
  onEnableAdminPush: () => void;
  onShowIosInstallHelp: () => void;
  onUpdateOrderStatus: (orderId: string, newStatus: OrderStatus) => Promise<void>;
  onEditDeliveryTrackingLink: (order: Order) => void;
  // Destino do clique numa notificação (pedido ou item de moderação),
  // preservado pelo App mesmo se o login tiver caído.
  notificationTarget?: {
    orderId?: string;
    section?: 'reviews' | 'feedbacks';
    itemId?: string;
  } | null;
  onNotificationTargetHandled?: () => void;
  onExitAdmin: () => Promise<void>;
  adminMessage: string;
  setAdminMessage: (msg: string) => void;
  // Aba Estoque de produção: conteúdo (chunk lazy) vindo do App.
  productionContent?: React.ReactNode;
  initialSection?: 'orders' | 'production';
  // Instalação do app do admin (Android/PC/iOS): botão só quando instalável.
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  firebaseReady,
  productsLoading,
  productsError = '',
  products,
  ordersToShowInAdmin,
  storeSettings,
  coupons,
  setStockLogs,
  mergedStockLogs,
  loadingStockLogs,
  onRefreshStockLogs,
  pushPermission,
  enablingPush,
  isIos,
  isStandalone,
  onEnableAdminPush,
  onShowIosInstallHelp,
  onUpdateOrderStatus,
  onEditDeliveryTrackingLink,
  notificationTarget = null,
  onNotificationTargetHandled,
  onExitAdmin,
  adminMessage,
  setAdminMessage,
  productionContent,
  initialSection = 'orders',
}) => {
  // Abas do topo em um nível só (pedido do Luan em 2026-12-22): Painel da
  // loja, Pedidos, Produtos, Cupons, Contabilidade, Moderação e Estoque de
  // produção. O card de controle da loja é o conteúdo da aba Painel.
  const [adminSection, setAdminSection] = useState<AdminTab>(initialSection);

  // Confirmação dentro do painel (QA admin): window.confirm não apareceu no
  // navegador do dono e excluir produto/cupom parecia "não responder".
  // Modal próprio, visível, com feedback de sucesso/erro depois da ação.
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const askConfirm = (dialog: NonNullable<typeof confirmDialog>) => {
    setConfirmError('');
    setConfirmDialog(dialog);
  };

  // Custos de produção (coleção privada product_costs — A7). Só o admin lê;
  // sem as regras novas publicadas, costsLoaded fica false e salvar produto
  // não apaga o custo legado.
  const [productCosts, setProductCosts] = useState<Record<string, number>>({});
  const [costsLoaded, setCostsLoaded] = useState(false);
  useEffect(
    () =>
      subscribeProductCosts(
        (costs) => {
          setProductCosts(costs);
          setCostsLoaded(true);
        },
        () => setCostsLoaded(false)
      ),
    []
  );
  const productsWithCost = useMemo(
    () =>
      products.map((p) =>
        typeof productCosts[p.id] === 'number' ? { ...p, costPrice: productCosts[p.id] } : p
      ),
    [products, productCosts]
  );

  // Moderação de avaliações/feedbacks (A8/A10): itens novos nascem pendentes
  interface ModerationItem {
    id: string;
    orderId?: string;
    name: string;
    rating: number;
    comment?: string;
    description?: string;
    issues?: string[];
    items?: { productName: string; quantity: number; componentsSummary?: string }[];
    attachmentPreview?: string;
    hasAttachment?: boolean;
    status: 'pending' | 'approved' | 'hidden';
    createdAt: string;
  }
  const [moderationKind, setModerationKind] = useState<'reviews' | 'feedbacks'>('reviews');
  const [moderationItems, setModerationItems] = useState<ModerationItem[]>([]);
  const [moderationLoading, setModerationLoading] = useState(false);

  const loadModeration = async (kind: 'reviews' | 'feedbacks') => {
    setModerationLoading(true);
    try {
      const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: 'admin-list', kind }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.items)) {
        setModerationItems(
          (data.items as unknown[])
            .filter(
              (it): it is Record<string, unknown> =>
                typeof it === 'object' && it !== null && !Array.isArray(it)
            )
            .map((it) => ({
              id: String(it.id || ''),
              orderId: typeof it.orderId === 'string' ? it.orderId : undefined,
              name: String(it.name || 'Cliente'),
              rating: Number(it.rating) || 0,
              comment: typeof it.comment === 'string' ? it.comment : undefined,
              description: typeof it.description === 'string' ? it.description : undefined,
              issues: Array.isArray(it.issues) ? it.issues.map(String) : undefined,
              items: Array.isArray(it.items)
                ? (it.items as ModerationItem['items'])
                : undefined,
              attachmentPreview:
                typeof it.attachmentPreview === 'string' && it.attachmentPreview
                  ? it.attachmentPreview
                  : undefined,
              hasAttachment: it.hasAttachment === true,
              status: (it.status === 'approved' || it.status === 'hidden'
                ? it.status
                : 'pending') as ModerationItem['status'],
              createdAt: String(it.createdAt || ''),
            }))
            .filter((it) => it.id)
        );
      } else {
        setAdminMessage('Não foi possível carregar a moderação.');
      }
    } catch {
      setAdminMessage('Não foi possível carregar a moderação.');
    } finally {
      setModerationLoading(false);
    }
  };

  useEffect(() => {
    if (adminSection === 'moderation') void loadModeration(moderationKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminSection, moderationKind]);

  const handleModerate = async (item: ModerationItem, decision: 'approve' | 'hide') => {
    try {
      const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: 'moderate', kind: moderationKind, id: item.id, decision }),
      });
      if (!res.ok) throw new Error('moderate_failed');
      setModerationItems((prev) =>
        prev.map((it) =>
          it.id === item.id ? { ...it, status: decision === 'approve' ? 'approved' : 'hidden' } : it
        )
      );
      setAdminMessage(decision === 'approve' ? 'Item publicado!' : 'Item ocultado.');
    } catch {
      setAdminMessage('Não foi possível moderar o item.');
    }
  };
  const loadAttachment = async (item: ModerationItem) => {
    try {
      const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: 'admin-attachment', kind: moderationKind, id: item.id }),
      });
      const data = (await res.json().catch(() => null)) as { attachmentPreview?: string } | null;
      if (!res.ok || !data?.attachmentPreview) throw new Error('sem anexo');
      setModerationItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, attachmentPreview: data.attachmentPreview } : it))
      );
    } catch {
      setAdminMessage('Não foi possível carregar o anexo.');
    }
  };

  // Confirmar recebimento manual (Pix direto na chave da loja, 2026-12-29):
  // vale igual ao retorno do InfinitePay, sem duplicar. Erro aparece no
  // modal (confirmError) e na mensagem do painel — nunca falha em silêncio.
  const confirmManualPayment = (order: Order, kind: 'payment' | 'balance') => {
    const expectedCents =
      kind === 'balance'
        ? Number(order.encomenda?.balanceCents) || 0
        : order.kind === 'encomenda' && Number(order.encomenda?.dueNowCents) > 0
          ? Number(order.encomenda?.dueNowCents)
          : Math.round(order.total * 100);
    const valor = `R$ ${(expectedCents / 100).toFixed(2).replace('.', ',')}`;
    askConfirm({
      title: kind === 'balance' ? 'Confirmar recebimento do saldo' : 'Confirmar recebimento do pagamento',
      body:
        kind === 'balance'
          ? `Você recebeu o saldo de ${valor} da encomenda ${order.id} (${order.customer.name}) direto na sua chave Pix? Isso marca a encomenda como quitada.`
          : `Você recebeu ${valor} do pedido ${order.id} (${order.customer.name}) direto na sua chave Pix? Isso confirma o pagamento igual ao retorno do InfinitePay e libera o pedido.`,
      confirmLabel: 'Recebi, confirmar',
      onConfirm: async () => {
        const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
        const res = await fetch('/api/order-status', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ action: 'confirm-manual-payment', orderId: order.id }),
        });
        const data = (await res.json().catch(() => null)) as { error?: string; outcome?: string } | null;
        if (!res.ok) throw new Error(data?.error || 'Não foi possível confirmar o recebimento.');
        setAdminMessage(
          data?.outcome === 'already_paid'
            ? `Pedido ${order.id} já estava pago — nada duplicado.`
            : kind === 'balance'
              ? `Saldo da encomenda ${order.id} confirmado (${valor}).`
              : `Pagamento do pedido ${order.id} confirmado (${valor}). Pedido liberado!`
        );
      },
    });
  };

  const resolveAttention = (order: Order) => {
    const refunded = Boolean(order.refundPending);
    askConfirm({
      title: refunded ? 'Confirmar reembolso' : 'Resolver divergência',
      body: refunded
        ? `Você já reembolsou o cliente do pedido ${order.id}? Isso limpa o alerta de reembolso pendente.`
        : `Marcar a divergência do pedido ${order.id} como resolvida? Confira antes o pagamento no InfinitePay.`,
      confirmLabel: refunded ? 'Já reembolsei' : 'Marcar como resolvido',
      onConfirm: () => doResolveAttention(order, refunded),
    });
  };

  const doResolveAttention = async (order: Order, refunded: boolean) => {
    try {
      const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
      const res = await fetch('/api/place-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          action: 'attention-resolve',
          orderId: order.id,
          resolution: refunded ? 'refunded' : 'cleared',
        }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error || 'falha');
      setAdminMessage(
        refunded
          ? `Reembolso do pedido ${order.id} marcado como feito.`
          : `Divergência do pedido ${order.id} marcada como resolvida.`
      );
    } catch (err) {
      setAdminMessage(
        err instanceof Error ? `Não foi possível resolver: ${err.message}` : 'Não foi possível resolver.'
      );
    }
  };

  const [showAdminFinished, setShowAdminFinished] = useState(false);
  const [orderFilter, setOrderFilter] = useState<'active' | 'attention'>('active');
  const [visibleLogCount, setVisibleLogCount] = useState(20);

  // Alerta sonoro de novo pedido
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dindin_admin_sound') !== 'off';
    } catch {
      return true;
    }
  });
  // Só pedido realmente novo e recente faz barulho: abrir o painel num
  // aparelho que ficou dias sem abrir carrega a lista com pedidos
  // antigos e isso tem que ser silencioso (tela/contadores atualizam).
  const prevOrderIdsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (shouldAlertNewOrders(prevOrderIdsRef.current, ordersToShowInAdmin)) {
      playNotificationSound(soundEnabled, { vibrate: true });
    }
    prevOrderIdsRef.current = new Set(ordersToShowInAdmin.map((o) => o.id));
  }, [ordersToShowInAdmin, soundEnabled]);

  const toggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dindin_admin_sound', next ? 'on' : 'off');
      } catch {
        // ignore
      }
      if (next) playNotificationSound(true, { vibrate: true });
      return next;
    });
  };

  // Status da loja (Aberta / Fechada)
  const [closedMsgDraft, setClosedMsgDraft] = useState<string | null>(null);
  const [savingStoreStatus, setSavingStoreStatus] = useState(false);
  const effectiveClosedMsg = closedMsgDraft ?? storeSettings.closedMessage;

  const handleToggleStoreOpen = (nextOpen: boolean) => {
    if (!nextOpen && storeSettings.open) {
      askConfirm({
        title: 'Fechar a loja',
        body: 'Fechar a loja agora? Os clientes não conseguem fazer pedidos até você abrir de novo.',
        confirmLabel: 'Fechar loja',
        danger: true,
        onConfirm: () => doToggleStoreOpen(false),
      });
      return;
    }
    void doToggleStoreOpen(nextOpen);
  };

  const doToggleStoreOpen = async (nextOpen: boolean) => {
    setSavingStoreStatus(true);
    setAdminMessage('Salvando status da loja...');
    try {
      await saveStoreSettings({
        open: nextOpen,
        closedMessage: effectiveClosedMsg,
      });
      setClosedMsgDraft(null);
      setAdminMessage(nextOpen ? 'Loja marcada como ABERTA!' : 'Loja marcada como FECHADA para pedidos.');
    } catch {
      setAdminMessage('Não foi possível salvar o status da loja.');
    } finally {
      setSavingStoreStatus(false);
    }
  };

  // Interruptor da entrega agendada (noites em que o Luan não entrega):
  // desligada = checkout mostra indisponível e o servidor recusa pedidos
  // agendados novos. Flash e retirada não mudam.
  const [savingScheduledToggle, setSavingScheduledToggle] = useState(false);
  const scheduledEnabled = storeSettings.scheduledDeliveryEnabled !== false;
  const handleToggleScheduled = async (nextEnabled: boolean) => {
    setSavingScheduledToggle(true);
    setAdminMessage('Salvando entrega agendada...');
    try {
      await saveScheduledDeliveryEnabled(nextEnabled, storeSettings);
      setAdminMessage(
        nextEnabled
          ? 'Entrega agendada LIGADA: clientes já podem pedir agendado de novo.'
          : 'Entrega agendada DESLIGADA: o site mostra indisponível e não aceita pedido agendado novo. Flash e retirada seguem normais.'
      );
    } catch {
      setAdminMessage(
        'Não foi possível salvar a entrega agendada. Se as regras novas do Firebase (firestore.rules) ainda não foram publicadas, publique e tente de novo — por enquanto a agendada continua como está.'
      );
    } finally {
      setSavingScheduledToggle(false);
    }
  };

  // Destino do clique em notificação: abre a seção certa, rola até o
  // pedido/item e destaca. Espera os dados chegarem (pedidos/moderação).
  const [highlightedTargetId, setHighlightedTargetId] = useState<string>('');
  const targetHandledRef = useRef<string>('');
  useEffect(() => {
    if (!notificationTarget) return;
    const key = JSON.stringify(notificationTarget);
    if (targetHandledRef.current === key) return;
    if (notificationTarget.orderId) {
      const order = ordersToShowInAdmin.find((o) => o.id === notificationTarget.orderId);
      if (!order) return; // pedidos ainda carregando
      setAdminSection('orders');
      setOrderFilter('active');
      if (isFinalStatus(order.status) && !order.needsAdminAttention && !order.refundPending) {
        setShowAdminFinished(true);
      }
    } else if (notificationTarget.section) {
      setAdminSection('moderation');
      setModerationKind(notificationTarget.section);
      if (notificationTarget.itemId && moderationLoading) return;
    } else {
      return;
    }
    targetHandledRef.current = key;
    const elementId = notificationTarget.orderId
      ? `admin-order-${notificationTarget.orderId}`
      : notificationTarget.itemId
        ? `admin-moderation-${notificationTarget.itemId}`
        : 'admin-moderation-section';
    setHighlightedTargetId(elementId);
    const timer = window.setTimeout(() => {
      document
        .getElementById(elementId)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      onNotificationTargetHandled?.();
    }, 350);
    const clear = window.setTimeout(() => setHighlightedTargetId(''), 6000);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(clear);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notificationTarget, ordersToShowInAdmin, moderationLoading, moderationItems]);

  // Produtos e estoque
  const [productDraft, setProductDraft] = useState<ProductDraft | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [imageError, setImageError] = useState('');
  const [processingImage, setProcessingImage] = useState(false);
  const [newMediaUrl, setNewMediaUrl] = useState('');
  const [pendingStock, setPendingStock] = useState<Record<string, number>>({});
  const [pendingRestock, setPendingRestock] = useState<string[]>([]);
  const [savingStock, setSavingStock] = useState(false);

  // Cupons
  const [couponCode, setCouponCode] = useState('');
  const [couponType, setCouponType] = useState<CouponType>('percent');
  const [couponValue, setCouponValue] = useState('');
  const [couponMinSubtotal, setCouponMinSubtotal] = useState('');
  const [couponMaxUses, setCouponMaxUses] = useState('');
  const [couponOnePerCustomer, setCouponOnePerCustomer] = useState(false);
  const [couponExpiresAt, setCouponExpiresAt] = useState('');
  const [editingCouponCode, setEditingCouponCode] = useState<string | null>(null);
  const [editingCouponActive, setEditingCouponActive] = useState<boolean>(true);
  const [editingCouponUsedCount, setEditingCouponUsedCount] = useState<number>(0);
  const [savingCoupon, setSavingCoupon] = useState(false);

  // Deslize entre as abas do admin (pedido do Luan em 2026-12-29):
  // mesmo gesto provado da vitrine (services/tabSwipe), na ordem
  // Painel → Pedidos → Produtos → Cupons → Contabilidade → Moderação →
  // Estoque de produção. A vizinha acompanha o dedo ao lado da atual,
  // toque rápido durante a animação assenta no destino sem clicar na
  // página que sai, e o gesto desliga com modal/card aberto, em campo
  // de formulário, na fileira de abas e em rolagem horizontal própria.
  const adminTrackRef = useRef<HTMLDivElement | null>(null);
  const adminTablistRef = useRef<HTMLDivElement | null>(null);
  const [adminSwipeOffset, setAdminSwipeOffset] = useState(0);
  const [adminSwipeAnimating, setAdminSwipeAnimating] = useState(false);
  const [adminSwipeNeighbor, setAdminSwipeNeighbor] = useState<AdminTab | null>(null);
  const [adminSwipeNeighborTop, setAdminSwipeNeighborTop] = useState(0);
  const adminSwipeAnimTimeoutRef = useRef<number | null>(null);
  const adminSwipePendingRef = useRef<{ target: AdminTab | null } | null>(null);
  const adminSwipeRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    lastX: number;
    axis: 'pending' | 'horizontal' | 'vertical';
    tab: AdminTab;
  } | null>(null);
  const adminSuppressClickUntilRef = useRef(0);
  const adminSwipeBlocked = !!confirmDialog || !!productDraft;
  const adminSwipeStateRef = useRef({ blocked: adminSwipeBlocked, tab: adminSection });
  adminSwipeStateRef.current = { blocked: adminSwipeBlocked, tab: adminSection };

  // Aba selecionada sempre visível na fileira (deslize ou clique), sem
  // rolar a página: só a própria fileira anda na horizontal.
  useEffect(() => {
    const list = adminTablistRef.current;
    const button = list?.querySelector<HTMLElement>(`[data-admin-tab="${adminSection}"]`);
    if (!list || !button) return;
    list.scrollTo({
      left: button.offsetLeft - (list.clientWidth - button.clientWidth) / 2,
      behavior: 'smooth',
    });
  }, [adminSection]);

  const adminSlideStyle = (tab: AdminTab): React.CSSProperties | undefined => {
    const transition = adminSwipeAnimating
      ? 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)'
      : undefined;
    if (tab === adminSwipeNeighbor && tab !== adminSection) {
      return {
        position: 'absolute',
        top: adminSwipeNeighborTop,
        left: 0,
        right: 0,
        zIndex: 10,
        pointerEvents: 'none',
        minHeight: '70dvh',
        transform: neighborTranslateXInOrder(
          ADMIN_TAB_ORDER,
          adminSection,
          tab,
          adminSwipeOffset
        ),
        transition,
        willChange: 'transform',
      };
    }
    if (tab === adminSection && (adminSwipeNeighbor || adminSwipeOffset)) {
      return {
        position: 'relative',
        zIndex: 1,
        pointerEvents: adminSwipeAnimating ? 'none' : undefined,
        transform: `translateX(${adminSwipeOffset}px)`,
        transition,
        willChange: 'transform',
      };
    }
    return undefined;
  };
  const adminSlideClass = (tab: AdminTab, base: string): string => {
    const enter =
      tab === adminSection && !adminSwipeNeighbor && !adminSwipeOffset
        ? ' animate-tab-enter'
        : '';
    const neighbor =
      tab === adminSwipeNeighbor && tab !== adminSection
        ? ' bg-slate-50 px-3 sm:px-4 lg:px-8 pb-6 dark:bg-slate-900'
        : '';
    return `${base}${enter}${neighbor}`;
  };
  const adminSlideProps = (tab: AdminTab, base: string) => ({
    'data-admin-section': tab,
    'aria-hidden': tab === adminSwipeNeighbor && tab !== adminSection,
    inert: tab === adminSwipeNeighbor && tab !== adminSection,
    style: adminSlideStyle(tab),
    className: adminSlideClass(tab, base),
  });

  useEffect(() => {
    const el = document;
    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return true;
      if (
        target.closest(
          'input, textarea, select, [contenteditable="true"], [data-no-swipe], header, nav, aside, [role="dialog"], [role="tablist"]'
        )
      ) {
        return true;
      }
      let node: Element | null = target;
      while (node && node !== document.body) {
        if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 4) {
          const overflowX = window.getComputedStyle(node).overflowX;
          if (overflowX === 'auto' || overflowX === 'scroll') return true;
        }
        node = node.parentElement;
      }
      return false;
    };

    const onTouchStart = (e: TouchEvent) => {
      const { blocked } = adminSwipeStateRef.current;
      let { tab } = adminSwipeStateRef.current;
      if (blocked || e.touches.length !== 1) return;
      // Modal do App (link de acompanhamento, ajuda de instalação) ou
      // do painel aberto: gesto desligado, igual ao cliente.
      if (document.querySelector('[role="dialog"], .safe-modal-overlay')) return;
      if (adminSwipeAnimTimeoutRef.current !== null) {
        window.clearTimeout(adminSwipeAnimTimeoutRef.current);
        adminSwipeAnimTimeoutRef.current = null;
        const pendingTarget = adminSwipePendingRef.current?.target ?? null;
        adminSwipePendingRef.current = null;
        adminSuppressClickUntilRef.current = Date.now() + 450;
        setAdminSwipeAnimating(false);
        setAdminSwipeNeighbor(null);
        setAdminSwipeNeighborTop(0);
        setAdminSwipeOffset(0);
        if (pendingTarget) {
          setAdminSection(pendingTarget);
          tab = pendingTarget;
        }
      }
      const touch = e.touches[0];
      if (touch.clientX < SWIPE_EDGE_PX || touch.clientX > window.innerWidth - SWIPE_EDGE_PX) {
        return;
      }
      if (isInteractiveTarget(e.target)) return;
      adminSwipeRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: e.timeStamp,
        lastX: touch.clientX,
        axis: 'pending',
        tab,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const swipe = adminSwipeRef.current;
      if (!swipe || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - swipe.startX;
      const dy = touch.clientY - swipe.startY;
      if (swipe.axis === 'pending') {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        swipe.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'horizontal' : 'vertical';
        if (swipe.axis === 'vertical') {
          adminSwipeRef.current = null;
          return;
        }
      }
      if (swipe.axis !== 'horizontal') return;
      e.preventDefault();
      swipe.lastX = touch.clientX;
      setAdminSwipeAnimating(false);
      const neighbor = neighborInOrder(ADMIN_TAB_ORDER, swipe.tab, dx);
      setAdminSwipeNeighbor(neighbor);
      if (neighbor && adminTrackRef.current) {
        const rect = adminTrackRef.current.getBoundingClientRect();
        const headerHeight = document.querySelector('header')?.clientHeight ?? 0;
        setAdminSwipeNeighborTop(rect.top < 0 ? -rect.top + headerHeight : 0);
      }
      setAdminSwipeOffset(resistedOffsetInOrder(ADMIN_TAB_ORDER, swipe.tab, dx));
    };

    const finishSwipe = (e: TouchEvent, cancelled: boolean) => {
      const swipe = adminSwipeRef.current;
      adminSwipeRef.current = null;
      if (!swipe || swipe.axis !== 'horizontal') return;
      const touch = e.changedTouches[0];
      const dx = (touch ? touch.clientX : swipe.lastX) - swipe.startX;
      const elapsed = Math.max(1, e.timeStamp - swipe.startTime);
      const velocity = dx / elapsed;
      const target = cancelled
        ? null
        : swipeDecisionInOrder(ADMIN_TAB_ORDER, swipe.tab, dx, velocity, window.innerWidth);
      if (Math.abs(dx) > 12) adminSuppressClickUntilRef.current = Date.now() + 350;
      setAdminSwipeAnimating(true);
      adminSwipePendingRef.current = { target };
      if (!target) {
        setAdminSwipeOffset(0);
        adminSwipeAnimTimeoutRef.current = window.setTimeout(() => {
          adminSwipeAnimTimeoutRef.current = null;
          adminSwipePendingRef.current = null;
          setAdminSwipeNeighbor(null);
          setAdminSwipeNeighborTop(0);
          setAdminSwipeAnimating(false);
        }, 250);
        return;
      }
      setAdminSwipeNeighbor(target);
      const pageWidth = adminTrackRef.current?.clientWidth ?? window.innerWidth;
      setAdminSwipeOffset(
        swipeCompleteOffsetInOrder(ADMIN_TAB_ORDER, swipe.tab, target, pageWidth)
      );
      adminSwipeAnimTimeoutRef.current = window.setTimeout(() => {
        adminSwipeAnimTimeoutRef.current = null;
        adminSwipePendingRef.current = null;
        setAdminSection(target);
        setAdminSwipeNeighbor(null);
        setAdminSwipeNeighborTop(0);
        setAdminSwipeOffset(0);
        setAdminSwipeAnimating(false);
      }, 250);
    };

    const onTouchEnd = (e: TouchEvent) => finishSwipe(e, false);
    const onTouchCancel = (e: TouchEvent) => finishSwipe(e, true);
    const onClickCapture = (e: MouseEvent) => {
      if (Date.now() < adminSuppressClickUntilRef.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    el.addEventListener('click', onClickCapture, { capture: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      el.removeEventListener('click', onClickCapture, { capture: true });
    };
  }, []);
  const couponFormRef = useRef<HTMLFormElement | null>(null);

  // Contabilidade
  const [accountingPeriod, setAccountingPeriod] = useState<'today' | '7d' | 'month' | 'all'>('today');
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  // Relógio do painel: atualiza a cada minuto para os avisos de tempo
  // (fila há mais de 10 min, flash a caminho há mais de 1 hora) aparecerem
  // sem precisar recarregar. A mesma batida chama a varredura do servidor,
  // que dispara a notificação de prioridade da fila (uma vez por pedido).
  useEffect(() => {
    const timer = setInterval(() => {
      setNowTs(Date.now());
      void sweepExpiredOnServer();
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  const [showAccountingLog, setShowAccountingLog] = useState(false);
  const [stockLogFilter, setStockLogFilter] = useState<'all' | 'in' | 'out'>('all');

  const adminActiveOrders = ordersToShowInAdmin.filter((o) => !isFinalStatus(o.status));
  const adminFinishedOrders = ordersToShowInAdmin.filter((o) => isFinalStatus(o.status));
  // Flash a caminho há muito tempo (>60 min desde "Saiu para Entrega"):
  // entra em "Precisa de atenção" para o Luan marcar entregue com um toque
  // (ou o cliente confirma em "Recebi meu pedido" e sai daqui sozinho).
  const isStaleFlashOrder = (o: Order) =>
    o.status === 'Saiu para Entrega' &&
    o.deliveryMode !== 'pickup' &&
    o.deliveryMode !== 'scheduled' &&
    typeof o.statusUpdatedAt === 'number' &&
    nowTs - o.statusUpdatedAt > 60 * 60 * 1000;
  // Pedido na fila há mais de 10 minutos sem a loja agir (regra do Luan):
  // entra em "Precisa de atenção" e sai sozinho quando avança/cancela/
  // expira. O relógio de 1 minuto mantém o tempo do card atualizado.
  const isQueuePriority = (o: Order) => isQueuePriorityOrder(o, nowTs);
  // D5: atenção visível mesmo em pedido finalizado/cancelado pago.
  const attentionOrders = ordersToShowInAdmin.filter(
    (o) =>
      (o.needsAdminAttention && !o.attentionResolvedAt) ||
      o.refundPending ||
      isStaleFlashOrder(o) ||
      isQueuePriority(o)
  );

  const openNewProduct = () => {
    setImageError('');
    setNewMediaUrl('');
    setProductDraft(emptyDraft());
  };

  const openEditProduct = (p: Product) => {
    setImageError('');
    setNewMediaUrl('');
    setProductDraft({
      id: p.id,
      name: p.name,
      description: p.description,
      price: String(p.price).replace('.', ','),
      costPrice: typeof p.costPrice === 'number' ? String(p.costPrice).replace('.', ',') : '',
      image: p.image,
      media: p.media ?? [],
      badge: p.badge || '',
      available: p.available,
      previousAvailable: p.available,
      stock: String(p.stock ?? 0),
      previousStock: p.stock ?? 0,
      isCombo: isCombo(p),
      components: Object.fromEntries((p.components ?? []).map((c) => [c.productId, String(c.quantity)])),
    });
  };

  const setDraft = (patch: Partial<ProductDraft>) =>
    setProductDraft((d) => (d ? { ...d, ...patch } : d));

  const inlineCharsUsed = (cover: string, extra: ProductMedia[]) =>
    (cover.startsWith('data:') ? cover.length : 0) +
    extra.reduce((acc, m) => acc + (m.url.startsWith('data:') ? m.url.length : 0), 0);

  const handleGalleryUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImageError('');
    if (!file.type.startsWith('image/')) {
      setImageError('Selecione um arquivo de imagem válido para a foto principal.');
      return;
    }

    setProcessingImage(true);
    try {
      const result = await processMediaFile(file);
      const currentExtra = productDraft?.media ?? [];
      if (inlineCharsUsed(result.url, currentExtra) > INLINE_BUDGET_CHARS) {
        setImageError('A soma das imagens salvas no produto passou do limite. Remova alguma mídia ou use links.');
        return;
      }
      setDraft({ image: result.url });
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Não foi possível processar a imagem.');
    } finally {
      setProcessingImage(false);
    }
  };

  const handleExtraMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0 || !productDraft) return;

    setImageError('');
    setProcessingImage(true);
    try {
      let nextCover = productDraft.image;
      const nextMedia = [...productDraft.media];

      for (const file of files) {
        if (nextMedia.length >= MAX_GALLERY_ITEMS) {
          setImageError(`Limite de ${MAX_GALLERY_ITEMS} mídias extras atingido.`);
          break;
        }
        const item = await processMediaFile(file);
        if (!nextCover && item.type === 'image') {
          if (inlineCharsUsed(item.url, nextMedia) > INLINE_BUDGET_CHARS) {
            setImageError('Limite de tamanho do produto atingido. Remova alguma mídia ou use links.');
            break;
          }
          nextCover = item.url;
        } else {
          const candidate = [...nextMedia, item];
          if (inlineCharsUsed(nextCover, candidate) > INLINE_BUDGET_CHARS) {
            setImageError('Limite de tamanho do produto atingido. Remova alguma mídia ou use links.');
            break;
          }
          nextMedia.push(item);
        }
      }

      setDraft({ image: nextCover, media: nextMedia });
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Erro ao processar arquivo de mídia.');
    } finally {
      setProcessingImage(false);
    }
  };

  const handleAddMediaUrl = async (forcedType?: ProductMedia['type']) => {
    if (!productDraft || processingImage) return;
    const url = newMediaUrl.trim();
    if (!url) return;
    setImageError('');
    if (!/^https?:\/\//i.test(url)) {
      setImageError('Cole um endereço válido começando com https:// ou http://.');
      return;
    }
    if (productDraft.media.length >= MAX_GALLERY_ITEMS) {
      setImageError(`Limite de ${MAX_GALLERY_ITEMS} mídias extras atingido.`);
      return;
    }

    setProcessingImage(true);
    try {
      const { media } = await processExternalMediaUrl(url, forcedType);
      setDraft({ media: [...productDraft.media, media] });
      setNewMediaUrl('');
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Não foi possível anexar esse link.');
    } finally {
      setProcessingImage(false);
    }
  };

  const handleRemoveExtraMedia = (idx: number) => {
    if (!productDraft) return;
    setDraft({ media: productDraft.media.filter((_, i) => i !== idx) });
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productDraft) return;
    const price = parseMoneyBR(productDraft.price) ?? NaN;
    if (!productDraft.name.trim() || Number.isNaN(price) || price < 0) {
      setAdminMessage('Informe um nome e um preço válido.');
      return;
    }
    const rawCost = productDraft.costPrice.trim();
    const parsedCost = rawCost ? (parseMoneyBR(rawCost) ?? NaN) : undefined;
    if (rawCost && (Number.isNaN(parsedCost!) || parsedCost! < 0 || parsedCost! > 1000)) {
      setAdminMessage('Informe um custo de produção válido (ou deixe vazio).');
      return;
    }

    let components: ProductComponent[] | undefined;
    if (productDraft.isCombo) {
      components = Object.entries(productDraft.components)
        .map(([productId, q]) => ({ productId, quantity: Math.floor(Number(q)) }))
        .filter((c) => Number.isFinite(c.quantity) && c.quantity > 0 && c.quantity <= 99);
      if (components.length === 0) {
        setAdminMessage('Escolha pelo menos um dindin e a quantidade dele no combo.');
        return;
      }
    }
    const parsedStock = productDraft.isCombo ? 0 : parseStockInput(productDraft.stock || '0');
    if (parsedStock === null) {
      setAdminMessage('Estoque inválido: informe um número inteiro de 0 ou mais (sem sinal).');
      return;
    }
    const stock = parsedStock;
    setSavingProduct(true);
    setAdminMessage('Salvando produto...');
    try {
      const normalizedPrice = Math.round(price * 100) / 100;
      const normalizedCost =
        typeof parsedCost === 'number' ? Math.round(parsedCost * 100) / 100 : undefined;
      const trimmedName = productDraft.name.trim();
      await saveProduct({
        id: productDraft.id,
        name: trimmedName,
        description: productDraft.description.trim(),
        price: normalizedPrice,
        // undefined = manter custo atual (custos ainda não carregaram);
        // null = limpar de propósito no formulário
        costPrice:
          normalizedCost !== undefined
            ? normalizedCost
            : productDraft.id && costsLoaded
              ? null
              : undefined,
        category: productDraft.isCombo ? 'Combos' : 'Gourmet',
        image: productDraft.image.trim() || DEFAULT_IMAGE,
        media: productDraft.media,
        badge: productDraft.badge.trim() || undefined,
        available: productDraft.available,
        stock,
        components,
        previousStock: productDraft.previousStock,
      });

      if (!productDraft.isCombo) {
        if (!productDraft.id && stock > 0) {
          const entry = await recordManualStockLog({
            direction: 'in',
            reason: 'product_create',
            reasonLabel: 'Entrada — Cadastro inicial de produto',
            items: [
              {
                productId: '',
                productName: trimmedName,
                quantity: stock,
                unitPrice: normalizedPrice,
                lineTotal: Math.round(normalizedPrice * stock * 100) / 100,
              },
            ],
          });
          if (entry) setStockLogs((prev) => [entry, ...prev]);
        } else if (productDraft.id) {
          const prevStock = productDraft.previousStock ?? stock;
          const delta = stock - prevStock;
          if (delta !== 0) {
            const qty = Math.abs(delta);
            const entry = await recordManualStockLog({
              direction: delta > 0 ? 'in' : 'out',
              reason: 'product_edit',
              reasonLabel:
                delta > 0
                  ? 'Entrada manual — Edição de produto'
                  : 'Saída manual — Edição de produto',
              items: [
                {
                  productId: productDraft.id,
                  productName: trimmedName,
                  quantity: qty,
                  unitPrice: normalizedPrice,
                  lineTotal: Math.round(normalizedPrice * qty * 100) / 100,
                },
              ],
            });
            if (entry) setStockLogs((prev) => [entry, ...prev]);
          }
        }
      }

      const canSell = productDraft.isCombo || stock > 0;
      const isNewAvailable = !productDraft.id && productDraft.available && canSell;
      const becameAvailable =
        Boolean(productDraft.id) &&
        productDraft.previousAvailable === false &&
        productDraft.available &&
        canSell;
      const entered =
        !isNewAvailable &&
        !becameAvailable &&
        !productDraft.isCombo &&
        productDraft.available &&
        stock > (productDraft.id ? (productDraft.previousStock ?? stock) : 0);

      if (entered) setPendingRestock((prev) => Array.from(new Set([...prev, trimmedName])));

      let immediateNotified = true;
      if (isNewAvailable) {
        immediateNotified = await sendProductHighlightPush(trimmedName, 'new', productDraft.isCombo);
      } else if (becameAvailable) {
        immediateNotified = await sendProductHighlightPush(
          trimmedName,
          'available',
          productDraft.isCombo
        );
      }

      if (!productDraft.isCombo && productDraft.id && stock < (productDraft.previousStock ?? stock)) {
        void checkLowStockPush([productDraft.id]);
      }
      setProductDraft(null);
      setImageError('');
      setNewMediaUrl('');
      setAdminMessage(
        isNewAvailable || becameAvailable
          ? immediateNotified
            ? 'Produto salvo e clientes notificados!'
            : 'Produto salvo, mas não foi possível enviar a notificação agora.'
          : entered
            ? 'Produto salvo! Toque em "Salvar e avisar clientes" na lista para notificar.'
            : !productDraft.isCombo &&
                productDraft.available &&
                stock === 0 &&
                (!productDraft.id || productDraft.previousAvailable === false)
              ? 'Produto salvo! Adicione unidades em estoque para avisar os clientes que está disponível.'
              : 'Produto salvo!'
      );
    } catch {
      setAdminMessage('Não foi possível salvar. Confira o login, o tamanho da foto e as regras do Firestore.');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = (p: Product) => {
    askConfirm({
      title: 'Excluir produto',
      body: `Remover "${p.name}" do cardápio? Ele some da loja na hora.`,
      confirmLabel: 'Excluir produto',
      danger: true,
      onConfirm: () => doDeleteProduct(p),
    });
  };

  const doDeleteProduct = async (p: Product) => {
    setAdminMessage(`Removendo "${p.name}"...`);
    try {
      await deleteProduct(p.id);
      if (!isCombo(p) && (p.stock ?? 0) > 0) {
        const qty = p.stock ?? 0;
        const entry = await recordManualStockLog({
          direction: 'out',
          reason: 'product_delete',
          reasonLabel: 'Saída — Produto removido do cardápio',
          items: [
            {
              productId: p.id,
              productName: p.name,
              quantity: qty,
              unitPrice: p.price,
              lineTotal: Math.round(p.price * qty * 100) / 100,
            },
          ],
        });
        if (entry) setStockLogs((prev) => [entry, ...prev]);
      }
      setAdminMessage(`Produto "${p.name}" removido do cardápio.`);
    } catch {
      setAdminMessage('Não foi possível remover. Confira o login e as regras do Firestore.');
    }
  };

  const handleAdjustStock = (p: Product, delta: number) => {
    setPendingStock((prev) => {
      const next = (prev[p.id] ?? 0) + delta;
      if ((p.stock ?? 0) + next < 0) return prev;
      const copy = { ...prev, [p.id]: next };
      if (next === 0) delete copy[p.id];
      return copy;
    });
  };

  const handleSaveStock = () => {
    const lines = Object.entries(pendingStock)
      .map(([productId, delta]) => {
        const p = products.find((item) => item.id === productId);
        return p ? `${p.name}: ${delta > 0 ? '+' : ''}${delta}` : null;
      })
      .filter(Boolean) as string[];
    askConfirm({
      title: 'Salvar ajuste de estoque',
      body:
        lines.length > 0
          ? `Aplicar estes ajustes? ${lines.join(' · ')}. Cada ajuste gera registro no log de estoque.`
          : 'Salvar o estoque e avisar os clientes dos itens que voltaram?',
      confirmLabel: 'Salvar estoque',
      onConfirm: () => doSaveStock(),
    });
  };

  const doSaveStock = async () => {
    setSavingStock(true);
    setAdminMessage('Salvando estoque...');
    const restocked = new Set(pendingRestock);
    const decreased: string[] = [];
    let failed = false;
    let logNotPersisted = false;
    for (const [productId, delta] of Object.entries(pendingStock)) {
      const p = products.find((item) => item.id === productId);
      if (p) {
        try {
          await adjustStock(p.id, delta);
        } catch {
          failed = true;
          continue;
        }
        if (delta > 0 && p.available) restocked.add(p.name);
        if (delta < 0) decreased.push(p.id);
        const qty = Math.abs(delta);
        const logResult = await recordManualStockLogResult({
          direction: delta > 0 ? 'in' : 'out',
          reason: 'manual_adjust',
          reasonLabel:
            delta > 0 ? `Entrada manual (+${qty}) no painel` : `Saída manual (-${qty}) no painel`,
          items: [
            {
              productId: p.id,
              productName: p.name,
              quantity: qty,
              unitPrice: p.price,
              lineTotal: Math.round(p.price * qty * 100) / 100,
            },
          ],
        });
        if (logResult) {
          setStockLogs((prev) => [logResult.entry, ...prev]);
          if (!logResult.persisted) logNotPersisted = true;
        } else {
          logNotPersisted = true;
        }
      }
      setPendingStock((prev) => {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      });
    }
    const names = Array.from(restocked);
    const notified = names.length === 0 || (await sendRestockPush(names));
    setPendingRestock(notified ? [] : names);
    await checkLowStockPush(decreased);
    if (!logNotPersisted) void onRefreshStockLogs();
    setAdminMessage(
      failed
        ? 'Alguns itens não foram salvos. Confira o login e tente novamente.'
        : logNotPersisted
          ? 'Estoque salvo, mas o log de estoque NÃO foi gravado no servidor (só aparece nesta tela). Confira o ADMIN_UID na Vercel.'
          : !notified
          ? 'Estoque salvo, mas a notificação falhou. Toque em "Salvar" para tentar de novo.'
          : names.length > 0
            ? 'Estoque salvo e clientes avisados!'
            : 'Estoque salvo!'
    );
    setSavingStock(false);
  };

  const handleSeedProducts = async () => {
    if (productsLoading || productsError) {
      setAdminMessage('Aguarde o cardápio carregar sem erro antes de importar (nada foi sobrescrito).');
      return;
    }
    if (products.length > 0) {
      setAdminMessage('Já existem produtos no cardápio; importação cancelada para não sobrescrever preço/estoque/mídia.');
      return;
    }
    askConfirm({
      title: 'Importar cardápio inicial',
      body: 'Isso cadastra os produtos padrão com preço e estoque iniciais. Só faça com a loja vazia.',
      confirmLabel: 'Importar',
      onConfirm: () => doSeedProducts(),
    });
  };

  const doSeedProducts = async () => {
    try {
      await seedProducts();
      const seedItems = INITIAL_PRODUCTS.filter((p) => !isCombo(p) && (p.stock ?? 0) > 0).map(
        (p) => {
          const qty = p.stock ?? 0;
          return {
            productId: p.id,
            productName: p.name,
            quantity: qty,
            unitPrice: p.price,
            lineTotal: Math.round(p.price * qty * 100) / 100,
          };
        }
      );
      if (seedItems.length > 0) {
        const entry = await recordManualStockLog({
          direction: 'in',
          reason: 'seed_import',
          reasonLabel: 'Entrada — Importação inicial do cardápio',
          items: seedItems,
        });
        if (entry) setStockLogs((prev) => [entry, ...prev]);
      }
      setAdminMessage('Cardápio inicial importado!');
    } catch (err) {
      setAdminMessage(
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível importar. Confira o login e as regras do Firestore.'
      );
    }
  };

  const resetCouponForm = () => {
    setEditingCouponCode(null);
    setEditingCouponActive(true);
    setEditingCouponUsedCount(0);
    setCouponCode('');
    setCouponType('percent');
    setCouponValue('');
    setCouponMinSubtotal('');
    setCouponMaxUses('');
    setCouponOnePerCustomer(false);
    setCouponExpiresAt('');
  };

  const startEditCoupon = (c: Coupon) => {
    setEditingCouponCode(c.code);
    setEditingCouponActive(c.active);
    setEditingCouponUsedCount(Number(c.usedCount || 0));
    setCouponCode(c.code);
    setCouponType(c.type);
    setCouponValue(
      c.type === 'free_shipping' ? '' : String(c.value ?? '').replace('.', ',')
    );
    setCouponMinSubtotal(c.minSubtotal ? String(c.minSubtotal).replace('.', ',') : '');
    setCouponMaxUses(c.maxUses ? String(c.maxUses) : '');
    setCouponOnePerCustomer(Boolean(c.onePerCustomer));
    setCouponExpiresAt(
      c.expiresAt ? new Date(c.expiresAt).toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' }) : ''
    );
    setAdminMessage('');
    window.setTimeout(() => {
      couponFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 30);
  };

  const handleSaveCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = normalizeCouponCode(couponCode);
    const val = parseMoneyBR(couponValue) ?? NaN;
    if (!code) {
      setAdminMessage('Digite o código do cupom (ex: DOCE10).');
      return;
    }
    if (couponType !== 'free_shipping' && (Number.isNaN(val) || val <= 0)) {
      setAdminMessage('Informe um valor válido para o desconto.');
      return;
    }
    if ((couponType === 'percent' || couponType === 'shipping_percent') && val > 100) {
      setAdminMessage('O desconto percentual não pode passar de 100%.');
      return;
    }
    const minSub = couponMinSubtotal.trim()
      ? (parseMoneyBR(couponMinSubtotal) ?? NaN)
      : undefined;
    if (minSub !== undefined && (!Number.isFinite(minSub) || minSub < 0)) {
      setAdminMessage('Informe um pedido mínimo válido (ex.: 1.000,00) ou deixe vazio.');
      return;
    }
    const maxUsesRaw = couponMaxUses.trim();
    const maxUses = maxUsesRaw ? Math.floor(Number(maxUsesRaw)) : undefined;
    if (maxUsesRaw && (!Number.isFinite(maxUses) || (maxUses as number) < 0)) {
      setAdminMessage('Quantidade de cupons inválida: informe um número inteiro ou deixe vazio.');
      return;
    }
    // N9: vazio ou 0 = ilimitado, só com confirmação explícita.
    const unlimited = !maxUsesRaw || maxUses === 0;
    if (unlimited) {
      askConfirm({
        title: 'Cupom ilimitado',
        body: `Salvar o cupom ${code} SEM limite de usos (ilimitado)? Ele valerá até ser pausado/excluído ou vencer.`,
        confirmLabel: 'Salvar ilimitado',
        onConfirm: () => doSaveCoupon({ code, val, minSub, maxUses, unlimited }),
      });
      return;
    }
    await doSaveCoupon({ code, val, minSub, maxUses, unlimited });
  };

  const doSaveCoupon = async (args: {
    code: string;
    val: number;
    minSub: number | undefined;
    maxUses: number | undefined;
    unlimited: boolean;
  }) => {
    const { code, val, minSub, maxUses, unlimited } = args;
    const expiresAt = couponExpiresAt
      ? new Date(`${couponExpiresAt}T23:59:59-03:00`).getTime()
      : editingCouponCode
        ? 0
        : undefined;
    if (couponExpiresAt && !Number.isFinite(expiresAt)) {
      setAdminMessage('Validade do cupom inválida.');
      return;
    }

    const isEdit = Boolean(editingCouponCode);
    setSavingCoupon(true);
    setAdminMessage('Salvando cupom...');
    try {
      await saveCoupon(
        {
          code,
          type: couponType,
          value: couponType === 'free_shipping' ? 0 : Math.round(val * 100) / 100,
          minSubtotal: minSub && Number.isFinite(minSub) && minSub > 0 ? minSub : undefined,
          maxUses: unlimited ? undefined : maxUses,
          expiresAt,
          onePerCustomer: couponOnePerCustomer,
          active: isEdit ? editingCouponActive : true,
        },
        isEdit
          ? {
              isEdit: true,
              previousCode: editingCouponCode || undefined,
              usedCount: editingCouponUsedCount,
            }
          : undefined
      );
      resetCouponForm();
      setAdminMessage(isEdit ? `Cupom ${code} atualizado!` : `Cupom ${code} salvo!`);
    } catch (err) {
      setAdminMessage(
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível salvar o cupom. Confira as regras do Firestore.'
      );
    } finally {
      setSavingCoupon(false);
    }
  };

  // Resumo da contagem de dindins e contabilidade financeira
  const simpleProducts = productsWithCost.filter((p) => !isCombo(p));
  const totalDindinsInStock = simpleProducts.reduce((acc, p) => acc + Math.max(0, p.stock ?? 0), 0);
  const inStockFlavorsCount = simpleProducts.filter((p) => p.available && (p.stock ?? 0) > 0).length;
  const outOfStockFlavorsCount = simpleProducts.filter((p) => !p.available || (p.stock ?? 0) <= 0).length;
  const totalStockValue = simpleProducts.reduce(
    (acc, p) => acc + Math.max(0, p.stock ?? 0) * p.price,
    0
  );
  const totalStockCost = simpleProducts.reduce(
    (acc, p) => acc + Math.max(0, p.stock ?? 0) * Number(p.costPrice || 0),
    0
  );

  const periodCutoff = useMemo(() => {
    const d = new Date(nowTs);
    if (accountingPeriod === 'today') {
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      return start;
    }
    if (accountingPeriod === '7d') {
      return nowTs - 7 * 24 * 60 * 60 * 1000;
    }
    if (accountingPeriod === 'month') {
      return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    }
    return 0;
  }, [accountingPeriod, nowTs]);

  // N8: recebido x a receber x em atenção; combo conta componentes.
  const financialSummary = useMemo(
    () => summarizeAccounting(ordersToShowInAdmin, productsWithCost, periodCutoff),
    [ordersToShowInAdmin, periodCutoff, productsWithCost]
  );

  const periodLogs = useMemo(
    () =>
      mergedStockLogs.filter((l) =>
        periodCutoff === 0 ? true : Number(l.createdAtTimestamp || 0) >= periodCutoff
      ),
    [mergedStockLogs, periodCutoff]
  );

  const totalEnteredUnits = periodLogs
    .filter((l) => l.direction === 'in')
    .reduce((acc, l) => acc + l.totalUnits, 0);
  const totalExitedUnits = periodLogs
    .filter((l) => l.direction === 'out')
    .reduce((acc, l) => acc + l.totalUnits, 0);
  const filteredStockLogs =
    stockLogFilter === 'all'
      ? periodLogs
      : periodLogs.filter((l) => l.direction === stockLogFilter);

  const handleExportCsv = () => {
    // Sanitiza contra injeção de fórmula (=, +, -, @) e escapa aspas (N8).
    const escapeCsv = escapeCsvCell;
    const header = [
      'Data',
      'Tipo',
      'Motivo',
      'Pedido',
      'Cliente',
      'Unidades',
      'Itens',
      'Subtotal_Dindins',
      'Desconto',
      'Frete',
      'Valor_Total',
    ];
    const rows = filteredStockLogs.map((log) => [
      log.createdAt || '',
      log.direction === 'in' ? 'ENTRADA' : 'SAIDA',
      log.reasonLabel,
      log.orderId || '',
      log.customerName || '',
      log.totalUnits,
      log.items.map((it) => `${it.quantity}x ${it.productName}`).join('; '),
      log.itemsSubtotal.toFixed(2).replace('.', ','),
      Number(log.discount || 0).toFixed(2).replace('.', ','),
      log.shippingNote,
      log.totalCost.toFixed(2).replace('.', ','),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(escapeCsv).join(';')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `contabilidade-dindin-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const renderAdminOrder = (order: Order) => {
    const waUrl = formatWhatsAppLink(order.customer.whatsapp, order.id, order.customer.name);
    return (
      <div
        key={order.id}
        id={`admin-order-${order.id}`}
        className={`bg-white rounded-3xl p-4 shadow-sm border space-y-3 ${
          highlightedTargetId === `admin-order-${order.id}`
            ? 'border-amber-400 ring-2 ring-amber-300'
            : order.needsAdminAttention || order.refundPending || isQueuePriority(order)
              ? 'border-red-300 ring-1 ring-red-200'
              : 'border-slate-200'
        }`}
      >
        <div className="flex justify-between items-start gap-2">
          <div className="min-w-0">
            <h3 className="font-bold text-sm">
              {order.id} — {order.customer.name}
            </h3>
            {(order.needsAdminAttention || order.refundPending) && (
              <div className="text-xs font-bold text-red-700 bg-red-50 border border-red-200 rounded-xl px-2 py-1.5 mt-1 space-y-1">
                <p>
                  ⚠️ Precisa de atenção
                  {order.refundPending ? ': reembolso pendente' : ': pagamento/estoque divergente'}
                  {order.attentionReason ? ` (${order.attentionReason})` : ''} · Status:{' '}
                  {order.status} · {isPaidOrder(order) ? 'pago' : 'pagamento não confirmado'} · R${' '}
                  {(
                    (Number(order.attentionAmountCents) > 0
                      ? Number(order.attentionAmountCents)
                      : Number(order.refundPendingAmountCents) > 0
                        ? Number(order.refundPendingAmountCents)
                        : order.kind === 'encomenda' &&
                            Number(order.encomenda?.paidCents) > 0
                          ? Number(order.encomenda?.paidCents)
                          : Math.round(order.total * 100)) / 100
                  )
                    .toFixed(2)
                    .replace('.', ',')}
                </p>
                <p className="font-semibold">
                  Confira o pagamento no InfinitePay e fale com o cliente antes de entregar ou
                  estornar. Não entregue um pedido divergente sem conferir.
                </p>
                <button
                  type="button"
                  onClick={() => void resolveAttention(order)}
                  className="px-3 py-1.5 rounded-full text-xs font-bold bg-red-600 text-white"
                >
                  {order.refundPending ? 'Já reembolsei o cliente' : 'Marcar como resolvido'}
                </button>
              </div>
            )}
            {isQueuePriority(order) && (
              <p className="text-xs font-bold text-red-700 bg-red-50 border border-red-200 rounded-xl px-2 py-1 mt-1">
                ⏰ Na fila há {queueWaitMinutes(order, nowTs)} min — prioridade!{' '}
                {order.status === 'Aguardando Pagamento'
                  ? 'Confirme o pedido em dinheiro ou cancele.'
                  : 'Pedido pago aguardando atendimento: separe para entrega/retirada.'}
              </p>
            )}
            {isStaleFlashOrder(order) && (
              <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-2 py-1 mt-1">
                🛵 Entrega flash a caminho há mais de 1 hora — confira se já entregou e toque em
                “Entregue” (o cliente também pode confirmar em “Recebi meu pedido”).
              </p>
            )}
            {order.deliveredBy === 'customer' && order.status === 'Entregue' && (
              <p className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-2 py-1 mt-1">
                ✅ Cliente confirmou o recebimento (“Recebi meu pedido”).
              </p>
            )}
            {order.manualPaymentConfirmed && (
              <p className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-2 py-1 mt-1">
                ✅ Pagamento confirmado manualmente (Pix direto na chave da loja).
              </p>
            )}
            {order.status === 'Aguardando Pagamento' &&
              order.paymentMethod !== 'cash' &&
              !order.paidVerified && (
                <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-2 py-1 mt-1">
                  💸 Aguardando pagamento — se o cliente pagou direto na sua chave Pix, toque em
                  “Confirmar recebimento do pagamento”.
                </p>
              )}
            {order.cashConfirmationPending && order.status === 'Aguardando Pagamento' && (
              <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-2 py-1 mt-1">
                💵 Pedido em dinheiro aguardando confirmação — toque em “Pedido Recebido” para
                confirmar (senão expira e o estoque volta).
              </p>
            )}
            <p className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
              <span>WhatsApp: {order.customer.whatsapp}</span>
              {waUrl && (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 bg-emerald-100 text-emerald-700 font-bold px-2 py-0.5 rounded-full text-[11px] hover:opacity-90"
                >
                  Chamar no WhatsApp
                </a>
              )}
            </p>
            <p className="text-xs text-slate-600 mt-1">
              📍 {order.customer.street}, {order.customer.number}
              {order.customer.complement ? ` — ${order.customer.complement}` : ''} (
              {order.customer.neighborhood}) — <strong>{order.customer.distanceKm} km</strong>
            </p>
            <p className="text-xs text-slate-600 mt-1 flex flex-wrap items-center gap-1.5">
              {order.kind === 'encomenda' && order.encomenda ? (
                <span className="bg-fuchsia-600 text-white font-extrabold px-2.5 py-0.5 rounded-full text-[11px]">
                  🎉 ENCOMENDA FESTA · {order.encomenda.totalUnits} minis ·{' '}
                  {order.encomenda.eventDate.split('-').reverse().join('/')}
                  {order.encomenda.eventTime ? ` às ${order.encomenda.eventTime}` : ''}
                </span>
              ) : order.deliveryMode === 'pickup' || order.customer.number === 'Retirada' ? (
                <span className="bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded-full text-[11px]">
                  🏪 Retirada no local
                </span>
              ) : order.deliveryMode === 'scheduled' ? (
                <span className="bg-indigo-100 text-indigo-800 font-bold px-2 py-0.5 rounded-full text-[11px]">
                  📅 Entrega Agendada (Noite):{' '}
                  {(order.scheduledDate || order.customer.scheduledDate || '').split('-').reverse().join('/')}{' '}
                  às {order.scheduledTime || order.customer.scheduledTime || '19:00'}
                </span>
              ) : (
                <span className="bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full text-[11px]">
                  ⚡ Entrega Flash (Moto · app terceiro)
                  {order.flashEstimateMin !== undefined && order.flashEstimateMax !== undefined
                    ? ` · Base estimada Uber/99Moto: R$ ${order.flashEstimateMin.toFixed(2).replace('.', ',')}–R$ ${order.flashEstimateMax.toFixed(2).replace('.', ',')}`
                    : ''}
                  {order.trafficRatio && order.trafficRatio > 1.12
                    ? ` · Trânsito +${Math.round((order.trafficRatio - 1) * 100)}%`
                    : ''}
                </span>
              )}
            </p>
            {order.deliveryMode === 'flash' &&
              order.status === 'Saiu para Entrega' &&
              order.deliveryTrackingUrl && (
                <p className="text-xs text-slate-600 mt-1 flex flex-wrap items-center gap-1.5">
                  <a
                    href={order.deliveryTrackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full text-[11px] hover:opacity-90"
                  >
                    🛵 Link de acompanhamento do cliente
                  </a>
                  <button
                    type="button"
                    onClick={() => onEditDeliveryTrackingLink(order)}
                    className="inline-flex items-center gap-1 bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded-full text-[11px] hover:bg-slate-200"
                  >
                    Corrigir link
                  </button>
                </p>
              )}
            {order.kind === 'encomenda' && order.encomenda && (
              <div className="text-xs text-fuchsia-900 bg-fuchsia-50 border border-fuchsia-200 rounded-2xl p-2.5 mt-2 space-y-1">
                <p>
                  <strong>
                    {order.encomenda.payPlan === 'half'
                      ? `Sinal 50%: R$ ${(order.encomenda.dueNowCents / 100).toFixed(2).replace('.', ',')} · Saldo na entrega: R$ ${(order.encomenda.balanceCents / 100).toFixed(2).replace('.', ',')}`
                      : 'Pagamento integral'}
                  </strong>
                  {' · '}
                  {Number(order.encomenda.paidCents) > 0 || order.paidVerified
                    ? 'pago/confirmado'
                    : 'aguardando pagamento/confirmação'}
                </p>
                <p>
                  {order.encomenda.fulfillment === 'flash'
                    ? `Entrega Flash: ${order.encomenda.address || order.customer.street}${
                        order.encomenda.deliveryFeeCents
                          ? ` · frete R$ ${(order.encomenda.deliveryFeeCents / 100).toFixed(2).replace('.', ',')}`
                          : ''
                      }`
                    : 'Retirada no local'}
                </p>
                <p>
                  {order.encomenda.boxOption === 'buy'
                    ? `Caixas personalizadas compradas: ${(order.encomenda.boxes || [])
                        .map((b) => `${b.quantity}x ${b.name}${b.unitPriceCents != null ? ` (R$ ${(b.unitPriceCents / 100).toFixed(2).replace('.', ',')} cada, personalização inclusa)` : ''}`)
                        .join(', ')}${
                        order.encomenda.boxesPricePending ? ' · valor das caixas a confirmar' : ''
                      }${order.encomenda.tagText ? ` · Tag: ${order.encomenda.tagText}` : ''}`
                    : `Não fica com as caixas — ${
                        order.encomenda.boxReturnNotice ||
                        'devolução obrigatória no mesmo estado em que foram entregues.'
                      }`}
                </p>
                {order.encomenda.referenceImage && (
                  <div>
                    <p className="font-bold">📷 Foto de referência da personalização:</p>
                    <img
                      src={order.encomenda.referenceImage}
                      alt="Foto de referência enviada pelo cliente para a personalização das caixas"
                      className="mt-1 max-h-56 w-auto rounded-2xl border border-fuchsia-200"
                    />
                    <a
                      href={order.encomenda.referenceImage}
                      download={`foto-referencia-${order.id}.jpg`}
                      className="inline-block mt-1 font-bold underline text-fuchsia-700"
                    >
                      Baixar a foto de referência
                    </a>
                  </div>
                )}
                {order.encomenda.notes && <p>Obs.: {order.encomenda.notes}</p>}
                <p className="text-fuchsia-700">Sem baixa de estoque · manter congelado na caixa ao entregar.</p>
              </div>
            )}
            <p className="text-xs text-slate-500 mt-1">
              Pagamento: <strong>{paymentLabel(order.paymentMethod)}</strong>
              {order.changeFor ? ` (Troco p/ ${order.changeFor})` : ''}
              {order.couponCode && Number(order.discount) > 0
                ? ` · Cupom ${order.couponCode} (-R$ ${Number(order.discount).toFixed(2).replace('.', ',')})`
                : ''}
            </p>
          </div>
          <span className="font-extrabold text-rose-600 text-sm shrink-0">
            R$ {order.total.toFixed(2).replace('.', ',')}
          </span>
        </div>

        <div className="bg-slate-50 rounded-2xl p-2.5 text-xs space-y-1">
          {order.items.map((item) => {
            // Combo: mantém o nome e mostra logo abaixo o que vem nele,
            // para separar os dindins sem ir olhar a vitrine.
            const comboDescription = orderItemComboDescription(item, products);
            return (
              <div key={item.product.id}>
                <div className="flex justify-between">
                  <span>
                    {item.quantity}x {item.product.name}
                  </span>
                  <span>R$ {(item.product.price * item.quantity).toFixed(2).replace('.', ',')}</span>
                </div>
                {comboDescription && (
                  <p className="text-[11px] text-slate-500 mt-0.5">↳ {comboDescription}</p>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800">
            {order.status === 'Aguardando Pagamento' &&
            (order.paymentMethod === 'cash' || order.cashConfirmationPending)
              ? 'Aguardando confirmação da loja'
              : order.status}
          </span>
          {order.status === 'Aguardando Pagamento' &&
            order.paymentMethod !== 'cash' &&
            !order.paidVerified && (
              <button
                type="button"
                onClick={() => confirmManualPayment(order, 'payment')}
                className="px-3 py-2 rounded-full text-xs font-extrabold bg-emerald-600 text-white hover:bg-emerald-700"
              >
                💸 Confirmar recebimento do pagamento
              </button>
            )}
          {order.kind === 'encomenda' &&
            order.paidVerified &&
            Number(order.encomenda?.balanceCents) > 0 &&
            order.status !== 'Entregue' &&
            order.status !== 'Cancelado' && (
              <button
                type="button"
                onClick={() => confirmManualPayment(order, 'balance')}
                className="px-3 py-2 rounded-full text-xs font-extrabold bg-emerald-600 text-white hover:bg-emerald-700"
              >
                💸 Confirmar recebimento do saldo
              </button>
            )}
          {allowedNextStatuses(order).length === 0 ? (
            <span className="text-[11px] text-slate-400">Sem ações de status (pedido finalizado).</span>
          ) : (
            allowedNextStatuses(order).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() =>
                  status === 'Cancelado'
                    ? askConfirm({
                        title: 'Cancelar pedido',
                        // D4: pedido pago avisa do reembolso já neste modal
                        // (única confirmação — nada de window.confirm depois).
                        body: isPaidOrder(order)
                          ? `Cancelar o pedido PAGO ${order.id} de ${order.customer.name}? O estoque/cupom voltam, mas o valor já pago precisa ser REEMBOLSADO ao cliente (Pix/cartão não estorna sozinho). O pedido ficará marcado para atenção/reembolso.`
                          : `Cancelar o pedido ${order.id} de ${order.customer.name}? O estoque volta para a loja.`,
                        confirmLabel: 'Cancelar pedido',
                        danger: true,
                        onConfirm: () => onUpdateOrderStatus(order.id, status),
                      })
                    : // Erro já aparece na mensagem do painel; o catch evita
                      // rejeição não tratada no console.
                      void onUpdateOrderStatus(order.id, status).catch(() => {})
                }
                className={`px-3 py-2 rounded-full text-xs font-semibold transition-all ${
                  status === 'Cancelado'
                    ? 'bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {status === 'Pedido Recebido' && order.status === 'Aguardando Pagamento'
                  ? 'Confirmar pedido'
                  : status}
              </button>
            ))
          )}
        </div>
      </div>
    );
  };

  // Abas grandes do topo, no estilo das antigas "Painel da loja | Estoque
  // de produção" (pedido do Luan em 2026-12-22): pílula grande, fundo
  // escuro translúcido e borda clara na selecionada; nada de botãozinho
  // pequeno com selecionada verde.
  const adminTabClass = (active: boolean) =>
    `min-h-11 px-5 py-2.5 rounded-full text-sm sm:text-base font-bold shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 border transition-colors ${
      active
        ? 'bg-slate-800 text-white border-slate-800 dark:bg-slate-700/80 dark:border-slate-300'
        : 'bg-white/70 text-slate-600 border-slate-200 hover:bg-white dark:bg-slate-800/60 dark:text-slate-200 dark:border-slate-600 dark:hover:bg-slate-700/80'
    }`;

  return (
    <div className="space-y-4 animate-tab-enter">
      <div ref={adminTablistRef} role="tablist" aria-label="Abas da administração" className="flex flex-nowrap gap-2 overflow-x-auto pb-1 -mx-1 px-1 lg:justify-center">
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'panel'}
          data-admin-tab="panel"
          onClick={() => setAdminSection('panel')}
          className={adminTabClass(adminSection === 'panel')}
        >
          <Store className="w-4 h-4 sm:w-5 sm:h-5" />
          <span>Painel da loja</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'orders'}
          data-admin-tab="orders"
          onClick={() => setAdminSection('orders')}
          className={adminTabClass(adminSection === 'orders')}
        >
          Pedidos ({adminActiveOrders.length})
          {attentionOrders.length > 0 && (
            <span className="ml-1 bg-red-500 text-white text-[10px] font-extrabold px-1.5 py-0.5 rounded-full">
              ⚠️ {attentionOrders.length}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'products'}
          data-admin-tab="products"
          onClick={() => setAdminSection('products')}
          className={adminTabClass(adminSection === 'products')}
        >
          Produtos ({products.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'coupons'}
          data-admin-tab="coupons"
          onClick={() => setAdminSection('coupons')}
          className={adminTabClass(adminSection === 'coupons')}
        >
          <Tag className="w-4 h-4 sm:w-5 sm:h-5" />
          <span>Cupons ({coupons.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'accounting'}
          data-admin-tab="accounting"
          onClick={() => setAdminSection('accounting')}
          className={adminTabClass(adminSection === 'accounting')}
        >
          <ClipboardList className="w-4 h-4 sm:w-5 sm:h-5" />
          <span>Contabilidade</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'moderation'}
          data-admin-tab="moderation"
          onClick={() => setAdminSection('moderation')}
          className={adminTabClass(adminSection === 'moderation')}
        >
          <MessageSquareWarning className="w-4 h-4 sm:w-5 sm:h-5" />
          <span>Moderação</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'production'}
          data-admin-tab="production"
          onClick={() => setAdminSection('production')}
          className={adminTabClass(adminSection === 'production')}
        >
          <Factory className="w-4 h-4 sm:w-5 sm:h-5" />
          <span>Estoque de produção</span>
        </button>
      </div>

{adminMessage && (
        <p
          role={adminMessageKind(adminMessage) === 'error' ? 'alert' : 'status'}
          className={`text-xs text-center font-semibold rounded-2xl px-3 py-2 ${
            adminMessageKind(adminMessage) === 'error'
              ? 'text-rose-700 bg-rose-50 border border-rose-200'
              : adminMessageKind(adminMessage) === 'info'
                ? 'text-slate-600 bg-slate-100 border border-slate-200'
                : 'text-emerald-700 bg-emerald-50 border border-emerald-200'
          }`}
        >
          {adminMessage}
        </p>
      )}

      {/* Trilha do deslize entre as abas do admin: a vizinha renderiza
          ao lado da atual durante o arrasto, recortada na largura da
          tela, igual à vitrine. */}
      <div
        ref={adminTrackRef}
        style={{ touchAction: 'pan-y' }}
        className="relative overflow-x-clip -mx-3 sm:-mx-4 lg:-mx-8 px-3 sm:px-4 lg:px-8"
      >
      {/* Aba Painel da loja: card de controle (loja aberta/fechada, entrega
          agendada, alertas, som e Sair) só aparece aqui, não acima das
          outras abas. */}
      {(adminSection === 'panel' || adminSwipeNeighbor === 'panel') && (
        <div {...adminSlideProps('panel', 'space-y-4')}>
      <div className="bg-slate-800 text-white rounded-3xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-bold text-base flex items-center gap-2">
              <Store className="w-5 h-5 text-amber-400" /> Painel da Loja
            </h2>
            <p className="text-xs text-slate-300 mt-0.5">
              Pedidos, cardápio, cupons e contabilidade em tempo real
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleSound}
              title={soundEnabled ? 'Silenciar alerta sonoro' : 'Ativar alerta sonoro'}
              className={`p-2 rounded-full text-xs ${
                soundEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-slate-300'
              }`}
              aria-label="Alternar som de novos pedidos"
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() =>
                askConfirm({
                  title: 'Sair do painel',
                  body: 'Sair da área do administrador neste aparelho?',
                  confirmLabel: 'Sair',
                  onConfirm: () => onExitAdmin(),
                })
              }
              className="text-xs bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-full font-semibold"
            >
              Sair
            </button>
          </div>
        </div>

        {/* Controle rápido: Loja Aberta / Fechada */}
        <div className="bg-white/10 rounded-2xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold flex items-center gap-1.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  storeSettings.open ? 'bg-emerald-400' : 'bg-rose-400'
                }`}
              />
              {storeSettings.open ? 'Loja ABERTA para pedidos' : 'Loja FECHADA (pedidos pausados)'}
            </span>
            <button
              type="button"
              disabled={savingStoreStatus}
              onClick={() => void handleToggleStoreOpen(!storeSettings.open)}
              className={`px-3 py-1 rounded-full text-xs font-bold transition-all disabled:opacity-50 ${
                storeSettings.open
                  ? 'bg-rose-500 hover:bg-rose-600 text-white'
                  : 'bg-emerald-500 hover:bg-emerald-600 text-white'
              }`}
            >
              {savingStoreStatus
                ? 'Salvando...'
                : storeSettings.open
                  ? 'Fechar loja agora'
                  : 'Abrir loja agora'}
            </button>
          </div>
          {/* Interruptor da entrega agendada (noite) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
            <span className="text-xs font-bold flex items-center gap-1.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  scheduledEnabled ? 'bg-emerald-400' : 'bg-rose-400'
                }`}
              />
              {scheduledEnabled
                ? 'Entrega agendada DISPONÍVEL (noite)'
                : 'Entrega agendada INDISPONÍVEL (desligada por você)'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={scheduledEnabled}
              aria-label="Entrega agendada disponível"
              disabled={savingScheduledToggle}
              onClick={() => void handleToggleScheduled(!scheduledEnabled)}
              className={`px-3 py-1 rounded-full text-xs font-bold transition-all disabled:opacity-50 ${
                scheduledEnabled
                  ? 'bg-rose-500 hover:bg-rose-600 text-white'
                  : 'bg-emerald-500 hover:bg-emerald-600 text-white'
              }`}
            >
              {savingScheduledToggle
                ? 'Salvando...'
                : scheduledEnabled
                  ? 'Desligar entrega agendada'
                  : 'Ligar entrega agendada'}
            </button>
          </div>
          {!scheduledEnabled && (
            <p className="text-[11px] text-slate-200">
              No site, o botão "Entrega Agendada" aparece indisponível e nenhum pedido agendado
              novo é aceito. Entrega flash e retirada continuam normais.
            </p>
          )}
          {!storeSettings.open && (
            <div className="flex gap-2">
              <input
                type="text"
                maxLength={200}
                value={effectiveClosedMsg}
                onChange={(e) => setClosedMsgDraft(e.target.value)}
                placeholder="Aviso exibido aos clientes enquanto estiver fechada"
                className="flex-1 bg-slate-900/60 border border-white/15 rounded-xl px-3 py-1.5 text-xs text-white placeholder-slate-300"
              />
              <button
                type="button"
                disabled={savingStoreStatus}
                onClick={() => void handleToggleStoreOpen(false)}
                className="bg-white/20 hover:bg-white/30 text-white text-xs font-semibold px-3 py-1.5 rounded-xl"
              >
                Salvar aviso
              </button>
            </div>
          )}
        </div>
      </div>

      {(isPushSupported() || (isIos && !isStandalone)) && (
        <div
          className={`rounded-3xl p-3.5 border flex items-center justify-between gap-3 ${
            pushPermission === 'granted'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : pushPermission === 'denied'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="text-xs">
            <p className="font-bold flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 shrink-0" />
              <span>
                {pushPermission === 'granted'
                  ? 'Alertas do administrador ativos'
                  : pushPermission === 'denied'
                    ? 'Notificações bloqueadas no navegador'
                    : 'Ativar alertas do administrador?'}
              </span>
            </p>
            <p className="opacity-95 mt-0.5">
              {pushPermission === 'granted'
                ? 'Apenas este aparelho de administrador receberá avisos de novos pedidos, feedbacks e avaliações.'
                : pushPermission === 'denied'
                  ? 'Libere as notificações nas configurações do navegador para receber alertas.'
                  : isIos && !isStandalone
                    ? 'No iPhone/iPad, instale o aplicativo na Tela de Início para receber alertas.'
                    : 'Receba no aparelho sempre que houver um novo pedido, feedback ou avaliação.'}
            </p>
          </div>
          {pushPermission !== 'granted' && pushPermission !== 'denied' && (
            <button
              type="button"
              disabled={enablingPush}
              onClick={isIos && !isStandalone ? onShowIosInstallHelp : onEnableAdminPush}
              className="bg-rose-500 hover:bg-rose-600 disabled:opacity-50 text-white font-bold text-xs px-3.5 py-2 rounded-full shrink-0"
            >
              {isIos && !isStandalone ? 'Como ativar' : enablingPush ? 'Ativando...' : 'Ativar'}
            </button>
          )}
        </div>
      )}
        </div>
      )}

      {(adminSection === 'production' || adminSwipeNeighbor === 'production') && (
        <div {...adminSlideProps('production', 'space-y-4')}>{productionContent}</div>
      )}

      {(adminSection === 'products' || adminSwipeNeighbor === 'products') && (
        <div {...adminSlideProps('products', 'space-y-3')}>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={openNewProduct}
              className="flex-1 bg-rose-500 text-white font-bold py-2.5 rounded-full text-xs flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" /> Novo produto
            </button>
            {firebaseReady && !productsLoading && products.length === 0 && (
              <button
                type="button"
                onClick={() => void handleSeedProducts()}
                className="flex-1 bg-slate-100 text-slate-600 font-semibold py-2.5 rounded-full text-xs"
              >
                Importar cardápio inicial
              </button>
            )}
          </div>

          {(Object.keys(pendingStock).length > 0 || pendingRestock.length > 0) && (
            <button
              type="button"
              onClick={() => void handleSaveStock()}
              disabled={savingStock}
              className="sticky top-2 z-10 w-full bg-emerald-500 text-white font-bold py-3 rounded-full text-sm shadow-md disabled:opacity-50"
            >
              {savingStock ? 'Salvando...' : 'Salvar e avisar clientes'}
            </button>
          )}

          {productsWithCost.map((p) => (
            <div
              key={p.id}
              className="bg-white rounded-3xl p-3 shadow-sm border border-slate-100 flex items-center gap-3"
            >
              <img
                src={p.image}
                alt=""
                className="w-14 h-14 rounded-2xl object-cover bg-slate-100 shrink-0"
              />
              <div className="flex-1 min-w-0">
                <h3 className="font-bold text-sm text-slate-800 truncate">{p.name}</h3>
                <p className="text-xs text-slate-500">
                  R$ {p.price.toFixed(2).replace('.', ',')}
                  {typeof p.costPrice === 'number' &&
                    ` · Custo R$ ${p.costPrice.toFixed(2).replace('.', ',')}`}
                  {!p.available && ' · Indisponível'}
                  {unitsAvailable(p, products) <= 0 && ' · Esgotado'}
                  {isCombo(p) && ' · Combo'}
                </p>
              </div>
              {isCombo(p) ? (
                <span className="text-xs font-bold text-slate-600 bg-slate-100 rounded-full px-2.5 py-1 whitespace-nowrap">
                  {unitsAvailable(p, products)} combo(s)
                </span>
              ) : (
                <div className="flex items-center gap-1.5 bg-slate-100 rounded-full px-2 py-1">
                  <button
                    type="button"
                    onClick={() => handleAdjustStock(p, -1)}
                    aria-label="Diminuir estoque"
                    className="text-slate-600"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span
                    className={`text-xs font-bold min-w-[20px] text-center ${
                      pendingStock[p.id]
                        ? 'text-emerald-600'
                        : (p.stock ?? 0) <= 0
                          ? 'text-rose-600'
                          : 'text-slate-800'
                    }`}
                    title="Estoque"
                  >
                    {(p.stock ?? 0) + (pendingStock[p.id] ?? 0)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleAdjustStock(p, 1)}
                    aria-label="Aumentar estoque"
                    className="text-slate-600"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => openEditProduct(p)}
                aria-label="Editar"
                className="p-2 rounded-full bg-slate-100 text-slate-600"
              >
                <Pencil className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteProduct(p)}
                aria-label="Remover"
                className="p-2 rounded-full bg-rose-50 text-rose-600"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {(adminSection === 'orders' || adminSwipeNeighbor === 'orders') && (
        <div {...adminSlideProps('orders', 'space-y-4')}>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setOrderFilter('active')}
              className={`px-3 py-2 rounded-full text-xs font-bold ${
                orderFilter === 'active'
                  ? 'bg-slate-800 text-white'
                  : 'bg-white text-slate-600 border border-slate-200'
              }`}
            >
              Em andamento ({adminActiveOrders.length})
            </button>
            <button
              type="button"
              onClick={() => setOrderFilter('attention')}
              className={`px-3 py-2 rounded-full text-xs font-bold ${
                orderFilter === 'attention'
                  ? 'bg-red-600 text-white'
                  : attentionOrders.length > 0
                    ? 'bg-red-50 text-red-700 border border-red-200'
                    : 'bg-white text-slate-600 border border-slate-200'
              }`}
            >
              ⚠️ Precisa de atenção ({attentionOrders.length})
            </button>
          </div>
          {orderFilter === 'attention' ? (
            attentionOrders.length === 0 ? (
              <p className="text-center text-sm text-slate-500 py-6">
                Nenhum pedido precisando de atenção. 🎉
              </p>
            ) : (
              attentionOrders.map(renderAdminOrder)
            )
          ) : adminActiveOrders.length === 0 ? (
            <p className="text-center text-sm text-slate-500 py-6">
              {ordersToShowInAdmin.length === 0
                ? 'Nenhum pedido recebido ainda.'
                : 'Nenhum pedido em andamento.'}
            </p>
          ) : (
            adminActiveOrders.map(renderAdminOrder)
          )}

          {orderFilter === 'active' && adminFinishedOrders.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAdminFinished((v) => !v)}
              className="w-full flex items-center justify-between bg-white rounded-2xl px-4 py-3 border border-slate-200 text-sm font-bold text-slate-700"
            >
              <span>Pedidos finalizados ({adminFinishedOrders.length})</span>
              <ChevronRight
                className={`w-4 h-4 transition-transform ${showAdminFinished ? 'rotate-90' : ''}`}
              />
            </button>
          )}
          {orderFilter === 'active' && showAdminFinished && adminFinishedOrders.map(renderAdminOrder)}
        </div>
      )}

      {(adminSection === 'moderation' || adminSwipeNeighbor === 'moderation') && (
        <div id="admin-moderation-section" {...adminSlideProps('moderation', 'space-y-3')}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setModerationKind('reviews')}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                moderationKind === 'reviews'
                  ? 'bg-emerald-500 text-white'
                  : 'bg-white text-slate-600 border border-slate-200'
              }`}
            >
              Avaliações
            </button>
            <button
              type="button"
              onClick={() => setModerationKind('feedbacks')}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                moderationKind === 'feedbacks'
                  ? 'bg-emerald-500 text-white'
                  : 'bg-white text-slate-600 border border-slate-200'
              }`}
            >
              Feedbacks / relatos
            </button>
            <button
              type="button"
              onClick={() => void loadModeration(moderationKind)}
              disabled={moderationLoading}
              className="px-3 py-1.5 rounded-full text-xs font-semibold bg-white text-slate-600 border border-slate-200 inline-flex items-center gap-1 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Atualizar
            </button>
          </div>
          <p className="text-xs text-slate-500">
            Avaliações e relatos novos ficam <strong>pendentes</strong> e só aparecem no site
            depois de aprovados aqui. Ocultar remove da vitrine sem apagar.
          </p>
          {moderationLoading ? (
            <p className="text-center text-sm text-slate-500 py-6">Carregando…</p>
          ) : moderationItems.length === 0 ? (
            <p className="text-center text-sm text-slate-500 py-6">Nenhum item por aqui ainda.</p>
          ) : (
            moderationItems.map((item) => (
              <div
                key={item.id}
                id={`admin-moderation-${item.id}`}
                className={`bg-white rounded-3xl p-3.5 shadow-sm border space-y-2 ${
                  highlightedTargetId === `admin-moderation-${item.id}`
                    ? 'border-amber-400 ring-2 ring-amber-300'
                    : 'border-slate-100'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sm text-slate-800">{item.name}</span>
                  <span className="text-xs text-slate-500">
                    {moderationKind === 'reviews'
                      ? `${'★'.repeat(Math.max(1, Math.min(5, item.rating)))} (${item.rating}/5)`
                      : `Nota ${item.rating}/10`}
                  </span>
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                      item.status === 'pending'
                        ? 'bg-amber-100 text-amber-700'
                        : item.status === 'approved'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-rose-100 text-rose-700'
                    }`}
                  >
                    {item.status === 'pending'
                      ? 'Pendente'
                      : item.status === 'approved'
                        ? 'Publicado'
                        : 'Oculto'}
                  </span>
                  <span className="text-[11px] text-slate-400 ml-auto">{item.createdAt}</span>
                </div>
                {item.orderId && (
                  <p className="text-[11px] text-slate-400">Pedido {item.orderId}</p>
                )}
                {item.items && item.items.length > 0 && (
                  <p className="text-xs text-slate-500">
                    {item.items
                      .map(
                        (it) =>
                          `${it.quantity}x ${it.productName}${it.componentsSummary ? ` (${it.componentsSummary})` : ''}`
                      )
                      .join(' · ')}
                  </p>
                )}
                {item.issues && item.issues.length > 0 && (
                  <p className="text-xs text-slate-500">{item.issues.join(' · ')}</p>
                )}
                <p className="text-sm text-slate-700 whitespace-pre-wrap break-words">
                  {item.comment || item.description || '(sem texto)'}
                </p>
                {item.attachmentPreview ? (
                  <img
                    src={item.attachmentPreview}
                    alt="Anexo do relato"
                    className="max-h-48 rounded-2xl border border-slate-100"
                  />
                ) : item.hasAttachment ? (
                  <button
                    type="button"
                    onClick={() => void loadAttachment(item)}
                    className="px-3 py-1.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200"
                  >
                    Ver anexo
                  </button>
                ) : null}
                <div className="flex gap-2">
                  {item.status !== 'approved' && (
                    <button
                      type="button"
                      onClick={() => void handleModerate(item, 'approve')}
                      className="px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-500 text-white"
                    >
                      Aprovar e publicar
                    </button>
                  )}
                  {item.status !== 'hidden' && (
                    <button
                      type="button"
                      onClick={() => void handleModerate(item, 'hide')}
                      className="px-3 py-1.5 rounded-full text-xs font-bold bg-rose-50 text-rose-600 border border-rose-100"
                    >
                      Ocultar
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {(adminSection === 'coupons' || adminSwipeNeighbor === 'coupons') && (
        <div {...adminSlideProps('coupons', 'space-y-4')}>
          <form
            ref={couponFormRef}
            onSubmit={handleSaveCoupon}
            className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-extrabold text-sm text-slate-800 flex items-center gap-1.5">
                <Tag className="w-4 h-4 text-rose-500" />
                <span>
                  {editingCouponCode
                    ? `Editando Cupom: ${editingCouponCode}`
                    : 'Criar / Atualizar Cupom'}
                </span>
              </h3>
              {editingCouponCode && (
                <button
                  type="button"
                  onClick={resetCouponForm}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancelar</span>
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                maxLength={24}
                value={couponCode}
                onChange={(e) => setCouponCode(normalizeCouponCode(e.target.value))}
                placeholder="Código (ex: DOCE10)"
                className="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm uppercase"
              />
              <select
                value={couponType}
                onChange={(e) => setCouponType(e.target.value as CouponType)}
                className="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
              >
                <option value="percent">Desconto em % (nos itens)</option>
                <option value="fixed">Desconto fixo (R$ no pedido)</option>
                <option value="shipping_percent">Desconto em % apenas no frete</option>
                <option value="shipping_fixed">Desconto fixo (R$) apenas no frete</option>
                <option value="free_shipping">Frete grátis (100% no frete)</option>
              </select>
              {couponType !== 'free_shipping' && (
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  value={couponValue}
                  onChange={(e) => setCouponValue(e.target.value)}
                  placeholder={
                    couponType === 'percent' || couponType === 'shipping_percent'
                      ? 'Percentual (ex: 50)'
                      : 'Valor R$ (ex: 5,00)'
                  }
                  className="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
                />
              )}
              <input
                type="text"
                inputMode="decimal"
                value={couponMinSubtotal}
                onChange={(e) => setCouponMinSubtotal(e.target.value)}
                placeholder="Pedido mínimo R$ (opcional)"
                className="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
              />
              <div className="min-w-0">
                <input
                  type="text"
                  inputMode="numeric"
                  value={couponMaxUses}
                  onChange={(e) => setCouponMaxUses(e.target.value.replace(/\D/g, ''))}
                  placeholder="Qtd. cupons disponíveis (total na loja)"
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Vazio ou 0 = <strong>ilimitado</strong> (pedimos confirmação ao salvar).
                </p>
              </div>
              <div className="min-w-0">
                <label htmlFor="coupon-expires" className="block text-[11px] font-bold text-slate-600 mb-1">
                  Validade do cupom (opcional)
                </label>
                <input
                  id="coupon-expires"
                  type="date"
                  value={couponExpiresAt}
                  onChange={(e) => setCouponExpiresAt(e.target.value)}
                  className="checkout-date-input w-full min-w-0 max-w-full bg-slate-50 border border-slate-200 rounded-2xl pl-3.5 pr-1 py-2.5 text-sm"
                />
                <p className="text-[11px] text-slate-500 mt-1">Vazio = sem validade.</p>
              </div>
            </div>
            <label className="flex items-start gap-2.5 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={couponOnePerCustomer}
                onChange={(e) => setCouponOnePerCustomer(e.target.checked)}
                className="mt-0.5 accent-rose-500"
              />
              <span>
                <strong>1 uso por cliente</strong>{' '}
                <span className="text-slate-500">
                  (cada cliente/aparelho só pode usar 1 vez; desmarcado permite repetir até acabar a quantidade disponível)
                </span>
              </span>
            </label>
            <button
              type="submit"
              disabled={savingCoupon}
              className="w-full bg-rose-500 hover:bg-rose-600 text-white font-bold py-2.5 rounded-full text-xs disabled:opacity-50"
            >
              {savingCoupon
                ? 'Salvando...'
                : editingCouponCode
                  ? 'Atualizar cupom'
                  : 'Salvar cupom'}
            </button>
          </form>

          {coupons.length === 0 ? (
            <p className="text-center text-xs text-slate-500 py-4">Nenhum cupom cadastrado ainda.</p>
          ) : (
            coupons.map((c) => (
              <div
                key={c.code}
                className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-extrabold text-sm text-slate-800">{c.code}</span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        c.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {c.active ? 'Ativo' : 'Pausado'}
                    </span>
                    {c.onePerCustomer && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                        1x por cliente
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {c.type === 'percent'
                      ? `${c.value}% de desconto nos itens`
                      : c.type === 'fixed'
                        ? `R$ ${c.value.toFixed(2).replace('.', ',')} de desconto no pedido`
                        : c.type === 'shipping_percent'
                          ? `${c.value}% de desconto apenas no frete`
                          : c.type === 'shipping_fixed'
                            ? `R$ ${c.value.toFixed(2).replace('.', ',')} de desconto apenas no frete`
                            : 'Frete grátis'}
                    {c.minSubtotal ? ` · Mín. R$ ${c.minSubtotal.toFixed(2).replace('.', ',')}` : ''}
                    {c.maxUses
                      ? ` · Restam ${Math.max(0, c.maxUses - (c.usedCount || 0))} de ${c.maxUses} cupons`
                      : ` · Ilimitado · Usos: ${c.usedCount || 0}`}
                    {c.expiresAt
                      ? ` · ${c.expiresAt < nowTs ? 'Vencido em' : 'Vale até'} ${new Date(c.expiresAt).toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' })}`
                      : ' · Sem validade'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEditCoupon(c)}
                    aria-label={`Editar cupom ${c.code}`}
                    title="Editar cupom"
                    className="p-2 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const doToggle = () =>
                        toggleCouponActive(c.code, !c.active)
                          .then(() =>
                            setAdminMessage(c.active ? `Cupom ${c.code} pausado.` : `Cupom ${c.code} ativado.`)
                          )
                          .catch((err) =>
                            setAdminMessage(
                              err instanceof Error
                                ? `Não foi possível alterar o cupom: ${err.message}`
                                : 'Não foi possível alterar o cupom.'
                            )
                          );
                      if (c.active) {
                        askConfirm({
                          title: 'Pausar cupom',
                          body: `Pausar o cupom ${c.code}? Ele para de valer na hora para novos pedidos.`,
                          confirmLabel: 'Pausar cupom',
                          onConfirm: doToggle,
                        });
                      } else {
                        void doToggle();
                      }
                    }}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700"
                  >
                    {c.active ? 'Pausar' : 'Ativar'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      askConfirm({
                        title: 'Excluir cupom',
                        body: `Excluir o cupom ${c.code}? Pedidos pendentes com ele podem ficar sem o desconto ao concluir.`,
                        confirmLabel: 'Excluir cupom',
                        danger: true,
                        onConfirm: async () => {
                          setAdminMessage(`Excluindo cupom ${c.code}...`);
                          try {
                            await deleteCoupon(c.code);
                            if (editingCouponCode === c.code) resetCouponForm();
                            setAdminMessage(`Cupom ${c.code} excluído.`);
                          } catch (err) {
                            setAdminMessage(
                              err instanceof Error
                                ? `Não foi possível excluir o cupom: ${err.message}`
                                : 'Não foi possível excluir o cupom.'
                            );
                          }
                        },
                      })
                    }
                    aria-label="Excluir cupom"
                    className="p-2 rounded-full bg-rose-50 text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {(adminSection === 'accounting' || adminSwipeNeighbor === 'accounting') && (
        <div {...adminSlideProps('accounting', 'space-y-4')}>
          {/* Filtro de período + Resumo Financeiro */}
          <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['today', 'Hoje'],
                    ['7d', '7 dias'],
                    ['month', 'Este mês'],
                    ['all', 'Tudo'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setNowTs(Date.now());
                      setAccountingPeriod(key);
                      setVisibleLogCount(20);
                    }}
                    className={`px-3 py-1 rounded-full text-xs font-semibold ${
                      accountingPeriod === key
                        ? 'bg-slate-800 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-3 py-1.5 rounded-full"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar CSV</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-emerald-700">Recebido</p>
                <p className="text-base font-extrabold text-emerald-800">
                  R$ {financialSummary.receivedTotal.toFixed(2).replace('.', ',')}
                </p>
                <p className="text-[10px] text-emerald-700/80">
                  {financialSummary.receivedCount} pedido(s) pagos/entregues ·{' '}
                  {financialSummary.unitsSold} un. (combo conta componentes)
                </p>
              </div>
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-amber-800">A receber</p>
                <p className="text-base font-extrabold text-amber-900">
                  R$ {financialSummary.receivableTotal.toFixed(2).replace('.', ',')}
                </p>
                <p className="text-[10px] text-amber-700">
                  {financialSummary.receivableCount} pedido(s) aguardando pagamento/confirmação
                </p>
              </div>
              <div className="bg-red-50 border border-red-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-red-700">Em atenção</p>
                <p className="text-base font-extrabold text-red-700">
                  R$ {financialSummary.attentionTotal.toFixed(2).replace('.', ',')}
                </p>
                <p className="text-[10px] text-red-600">
                  {financialSummary.attentionCount} pedido(s) divergente(s)/reembolso — fora do recebido
                </p>
              </div>
              <div className="bg-blue-50 border border-slate-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-blue-800">Lucro Estimado (s/ recebido)</p>
                <p className="text-base font-extrabold text-blue-800">
                  R$ {financialSummary.estimatedProfit.toFixed(2).replace('.', ',')}
                </p>
                <p className="text-[10px] text-slate-500">
                  {financialSummary.ordersWithCost > 0
                    ? `Custo prod.: R$ ${financialSummary.totalCost.toFixed(2).replace('.', ',')}`
                    : 'Cadastre custo nos sabores'}
                </p>
              </div>
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-amber-800">Total em Fretes</p>
                <p className="text-base font-extrabold text-amber-900">
                  R$ {financialSummary.totalShipping.toFixed(2).replace('.', ',')}
                </p>
                <p className="text-[10px] text-amber-700">Repasse entrega</p>
              </div>
              <div className="bg-rose-50 border border-rose-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-rose-700">Descontos / Cupons</p>
                <p className="text-base font-extrabold text-rose-700">
                  R$ {financialSummary.totalDiscounts.toFixed(2).replace('.', ',')}
                </p>
                <p className="text-[10px] text-rose-600">Concedidos</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs text-slate-600 pt-1 border-t border-slate-100">
              <span>
                Pix: <strong>R$ {financialSummary.pixTotal.toFixed(2).replace('.', ',')}</strong>
              </span>
              <span>·</span>
              <span>
                Cartão: <strong>R$ {financialSummary.cardTotal.toFixed(2).replace('.', ',')}</strong>
              </span>
              <span>·</span>
              <span>
                Dinheiro: <strong>R$ {financialSummary.cashTotal.toFixed(2).replace('.', ',')}</strong>
              </span>
            </div>
          </div>

          {/* Contagem de Dindins + Botão Log */}
          <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  Contagem Total de Dindins
                </p>
                <div className="flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold text-rose-600">
                    {totalDindinsInStock}
                  </span>
                  <span className="text-xs font-bold text-slate-700">
                    {totalDindinsInStock === 1 ? 'dindin em estoque' : 'dindins em estoque'}
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  {inStockFlavorsCount} sabor(es) disponíveis · {outOfStockFlavorsCount} esgotado(s) ·
                  Venda estimada:{' '}
                  <strong className="text-slate-700">
                    R$ {totalStockValue.toFixed(2).replace('.', ',')}
                  </strong>
                  {totalStockCost > 0 &&
                    ` · Custo em estoque: R$ ${totalStockCost.toFixed(2).replace('.', ',')}`}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  const next = !showAccountingLog;
                  setShowAccountingLog(next);
                  if (next) void onRefreshStockLogs();
                }}
                className={`px-4 py-2.5 rounded-full text-xs font-bold inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                  showAccountingLog
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-slate-800 hover:bg-slate-900 text-white shadow-xs'
                }`}
              >
                <ClipboardList className="w-4 h-4 shrink-0" />
                <span>
                  {showAccountingLog
                    ? `Ocultar Log (${periodLogs.length})`
                    : `Log de Entrada e Saída (${periodLogs.length})`}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-emerald-700">Entradas no período</p>
                <p className="text-base font-extrabold text-emerald-800">+{totalEnteredUnits} un.</p>
              </div>
              <div className="bg-rose-50 border border-rose-200 rounded-2xl p-2.5">
                <p className="text-[11px] font-semibold text-rose-600">Saídas no período</p>
                <p className="text-base font-extrabold text-rose-700">-{totalExitedUnits} un.</p>
              </div>
            </div>
          </div>

          {showAccountingLog && (
            <>
              <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-extrabold text-sm text-slate-800 flex items-center gap-1.5">
                      <ClipboardList className="w-4 h-4 text-rose-500" />
                      <span>Log de Entrada e Saída de Dindin</span>
                    </h3>
                    <p className="text-xs text-slate-500">
                      Histórico de movimentações, custos e frete por operação
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onRefreshStockLogs()}
                    disabled={loadingStockLogs}
                    className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs px-3 py-1.5 rounded-full inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingStockLogs ? 'animate-spin' : ''}`} />
                    <span>{loadingStockLogs ? 'Atualizando...' : 'Atualizar'}</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => { setStockLogFilter('all'); setVisibleLogCount(20); }}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                      stockLogFilter === 'all'
                        ? 'bg-slate-800 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    Todos ({periodLogs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => { setStockLogFilter('in'); setVisibleLogCount(20); }}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                      stockLogFilter === 'in'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    Entradas ({periodLogs.filter((l) => l.direction === 'in').length})
                  </button>
                  <button
                    type="button"
                    onClick={() => { setStockLogFilter('out'); setVisibleLogCount(20); }}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                      stockLogFilter === 'out'
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    Saídas ({periodLogs.filter((l) => l.direction === 'out').length})
                  </button>
                </div>
              </div>

              {loadingStockLogs && periodLogs.length === 0 ? (
                <p className="text-center text-sm text-slate-500 py-6">Carregando log...</p>
              ) : filteredStockLogs.length === 0 ? (
                <p className="text-center text-sm text-slate-500 py-6">
                  Nenhuma movimentação encontrada para este filtro.
                </p>
              ) : (
                filteredStockLogs.slice(0, visibleLogCount).map((log) => {
                  const isEntry = log.direction === 'in';
                  return (
                    <div
                      key={log.id}
                      className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5">
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${
                              isEntry
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {isEntry ? (
                              <ArrowDownLeft className="w-3.5 h-3.5" />
                            ) : (
                              <ArrowUpRight className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {isEntry ? `ENTRADA (+${log.totalUnits})` : `SAÍDA (-${log.totalUnits})`}
                            </span>
                          </span>
                          <h4 className="font-bold text-sm text-slate-800 pt-1">{log.reasonLabel}</h4>
                          <p className="text-[11px] text-slate-400">
                            {log.createdAt || 'Data não informada'}
                            {log.orderId ? ` · Pedido ${log.orderId}` : ''}
                            {log.customerName ? ` · Cliente: ${log.customerName}` : ''}
                            {log.orderStatus ? ` · Status: ${log.orderStatus}` : ''}
                          </p>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="block text-[10px] font-semibold uppercase text-slate-400">
                            Valor total
                          </span>
                          <span
                            className={`font-extrabold text-sm ${
                              isEntry ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                          >
                            R$ {log.totalCost.toFixed(2).replace('.', ',')}
                          </span>
                        </div>
                      </div>

                      <div className="bg-slate-50 rounded-2xl p-2.5 text-xs space-y-1">
                        {log.items.map((item, idx) => (
                          <div
                            key={`${log.id}-${item.productId || item.productName}-${idx}`}
                            className="flex justify-between gap-2"
                          >
                            <span className="text-slate-700">
                              {item.quantity}x {item.productName}
                            </span>
                            <span className="font-semibold text-slate-800 shrink-0">
                              R$ {item.lineTotal.toFixed(2).replace('.', ',')}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs border-t border-slate-100">
                        <span className="text-slate-600">
                          Dindins:{' '}
                          <strong className="text-slate-800">
                            R$ {log.itemsSubtotal.toFixed(2).replace('.', ',')}
                          </strong>
                          {Number(log.discount) > 0 && (
                            <span className="text-emerald-700 font-semibold">
                              {' '}
                              · Desc.: -R$ {Number(log.discount).toFixed(2).replace('.', ',')}
                            </span>
                          )}
                        </span>
                        <span
                          className={`font-semibold ${
                            log.hasShipping ? 'text-amber-700' : 'text-slate-500'
                          }`}
                        >
                          Frete: {log.shippingNote}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
              {filteredStockLogs.length > visibleLogCount && (
                <button
                  type="button"
                  onClick={() => setVisibleLogCount((c) => c + 20)}
                  className="w-full bg-white border border-slate-200 text-slate-700 font-bold py-2.5 rounded-full text-xs"
                >
                  Mostrar mais ({filteredStockLogs.length - visibleLogCount} restantes)
                </button>
              )}
            </>
          )}
        </div>
      )}

      </div>

      {/* Modal de produto (admin) */}
      {productDraft && (
        <div className="fixed inset-0 z-50 safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
          <form
            onSubmit={handleSaveProduct}
            className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-3 shadow-2xl max-h-[90dvh] overflow-y-auto animate-sheet-up"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-base text-slate-800">
                {productDraft.id ? 'Editar produto' : 'Novo produto'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setImageError('');
                  setNewMediaUrl('');
                  setProductDraft(null);
                }}
                aria-label="Fechar"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <input
              type="text"
              required
              maxLength={80}
              placeholder="Nome do sabor"
              value={productDraft.name}
              onChange={(e) => setDraft({ name: e.target.value })}
              className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
            />
            <textarea
              maxLength={300}
              rows={3}
              placeholder="Descrição"
              value={productDraft.description}
              onChange={(e) => setDraft({ description: e.target.value })}
              className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                inputMode="decimal"
                required
                placeholder="Preço (ex: 6,50)"
                value={productDraft.price}
                onChange={(e) => setDraft({ price: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
              />
              <input
                type="text"
                inputMode="decimal"
                placeholder="Custo prod. (opc.)"
                value={productDraft.costPrice}
                onChange={(e) => setDraft({ costPrice: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-2">
              <label className="w-full bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-2.5 px-3.5 rounded-2xl text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors">
                <ImagePlus className="w-4 h-4 text-rose-500" />
                <span>{processingImage ? 'Processando foto...' : 'Escolher foto da galeria'}</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleGalleryUpload(e)}
                  disabled={processingImage}
                  className="hidden"
                />
              </label>

              <input
                type="url"
                maxLength={1000000}
                placeholder="Ou cole um link da foto (https://...)"
                value={productDraft.image.startsWith('data:') ? '' : productDraft.image}
                onChange={(e) => {
                  setImageError('');
                  setDraft({ image: e.target.value });
                }}
                className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
              />

              {productDraft.image && (
                <div className="rounded-2xl overflow-hidden border border-slate-200 h-32 bg-slate-100">
                  <img
                    src={productDraft.image}
                    alt="Prévia do sabor"
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 p-3 space-y-2.5 bg-slate-50">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Vitrine extra (fotos e vídeos)
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {productDraft.media.length}/{MAX_GALLERY_ITEMS}
                  </span>
                </div>

                <label className="w-full bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors">
                  <Film className="w-4 h-4 text-rose-500" />
                  <span>
                    {processingImage
                      ? 'Processando mídia...'
                      : 'Adicionar fotos ou vídeos do aparelho'}
                  </span>
                  <input
                    type="file"
                    accept="image/*,video/*"
                    multiple
                    onChange={(e) => void handleExtraMediaUpload(e)}
                    disabled={processingImage || productDraft.media.length >= MAX_GALLERY_ITEMS}
                    className="hidden"
                  />
                </label>

                <div className="space-y-1.5">
                  <input
                    type="url"
                    placeholder="Ou cole link de foto/vídeo (.mp4, .mov, .webm, https://...)"
                    value={newMediaUrl}
                    onChange={(e) => {
                      setImageError('');
                      setNewMediaUrl(e.target.value);
                    }}
                    className="w-full bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleAddMediaUrl()}
                      disabled={
                        processingImage ||
                        !newMediaUrl.trim() ||
                        productDraft.media.length >= MAX_GALLERY_ITEMS
                      }
                      className="bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white font-bold px-3 py-2 rounded-xl text-xs"
                    >
                      {processingImage ? 'Processando...' : 'Anexar link'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAddMediaUrl('video')}
                      disabled={
                        processingImage ||
                        !newMediaUrl.trim() ||
                        productDraft.media.length >= MAX_GALLERY_ITEMS
                      }
                      className="bg-rose-500 hover:bg-rose-600 disabled:opacity-40 text-white font-bold px-3 py-2 rounded-xl text-xs"
                    >
                      {processingImage ? 'Convertendo MP4...' : 'Anexar Vídeo (MP4 sem áudio)'}
                    </button>
                  </div>
                </div>

                {!storageReady && (
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Dica: para enviar vídeos direto do celular, configure o Firebase Storage; por link externo (.mp4) funciona normalmente.
                  </p>
                )}

                {productDraft.media.length > 0 && (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    {productDraft.media.map((item, idx) => (
                      <div
                        key={`${item.url.slice(0, 32)}-${idx}`}
                        className="relative h-20 rounded-xl overflow-hidden border border-slate-200 bg-slate-100"
                      >
                        {item.type === 'video' ? (
                          <video
                            src={item.url}
                            muted
                            playsInline
                            preload="metadata"
                            onVolumeChange={(e) => {
                              const v = e.currentTarget;
                              if (!v.muted || v.volume > 0) {
                                v.muted = true;
                                v.volume = 0;
                              }
                            }}
                            className="w-full h-full object-cover bg-black"
                          />
                        ) : (
                          <img
                            src={item.url}
                            alt={`Mídia ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        )}
                        <span className="absolute bottom-1 left-1 bg-black/65 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full">
                          {item.type === 'video' ? 'Vídeo' : 'Foto'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveExtraMedia(idx)}
                          aria-label={`Remover mídia ${idx + 1}`}
                          className="absolute top-1 right-1 bg-black/65 hover:bg-black text-white rounded-full p-1"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {imageError && <p className="text-xs text-rose-600 font-medium">{imageError}</p>}
            </div>

            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={productDraft.isCombo}
                onChange={(e) => setDraft({ isCombo: e.target.checked })}
              />
              Este produto é um combo (usa o estoque dos dindins)
            </label>

            {productDraft.isCombo ? (
              <div className="rounded-2xl border border-slate-200 p-3 space-y-2">
                <p className="text-xs font-semibold text-slate-500">
                  Quantas unidades de cada dindin entram em 1 combo? (deixe 0 nos que não entram)
                </p>
                {products
                  .filter((p) => !isCombo(p) && p.id !== productDraft.id)
                  .map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-3">
                      <span className="text-sm text-slate-700 truncate">{p.name}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={productDraft.components[p.id] ?? '0'}
                        onChange={(e) =>
                          setDraft({
                            components: {
                              ...productDraft.components,
                              [p.id]: e.target.value.replace(/\D/g, '').slice(0, 2),
                            },
                          })
                        }
                        className="w-14 text-center bg-slate-50 border border-slate-200 rounded-xl px-2 py-1.5 text-sm text-slate-800"
                        aria-label={`Quantidade de ${p.name} no combo`}
                      />
                    </div>
                  ))}
              </div>
            ) : (
              <label className="block text-xs font-semibold text-slate-500">
                Estoque (unidades disponíveis)
                <input
                  type="text"
                  inputMode="numeric"
                  value={productDraft.stock}
                  onChange={(e) => setDraft({ stock: e.target.value.replace(/[^\d-]/g, '') })}
                  placeholder="0"
                  className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800"
                />
              </label>
            )}
            <input
              type="text"
              maxLength={30}
              placeholder="Selo (opcional, ex: Mais Vendido)"
              value={productDraft.badge}
              onChange={(e) => setDraft({ badge: e.target.value })}
              className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
            />
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={productDraft.available}
                onChange={(e) => setDraft({ available: e.target.checked })}
              />
              Disponível para venda
            </label>
            <button
              type="submit"
              disabled={savingProduct || processingImage}
              className="w-full bg-rose-500 text-white font-bold py-3 rounded-full text-sm disabled:opacity-50"
            >
              {savingProduct ? 'Salvando...' : 'Salvar produto'}
            </button>
          </form>
        </div>
      )}
      {confirmDialog && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 flex items-end sm:items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={confirmDialog.title}
          onClick={() => {
            if (!confirmBusy) setConfirmDialog(null);
          }}
        >
          <div
            className="bg-white rounded-3xl p-5 w-full max-w-sm space-y-3 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-extrabold text-base text-slate-800">{confirmDialog.title}</h3>
            <p className="text-sm text-slate-600">{confirmDialog.body}</p>
            {confirmError && (
              <p
                role="alert"
                className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl px-3 py-2"
              >
                {confirmError}
              </p>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmDialog(null)}
                className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-2.5 rounded-full text-sm disabled:opacity-50"
              >
                Voltar
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => {
                  const dialog = confirmDialog;
                  setConfirmBusy(true);
                  setConfirmError('');
                  void Promise.resolve()
                    .then(() => dialog.onConfirm())
                    .then(() => setConfirmDialog(null))
                    .catch((err) => {
                      // Falhou: o diálogo FICA ABERTO com o erro na tela —
                      // fechar aqui fingia sucesso (cancelamento silencioso
                      // de 2026-12-21). Dá pra tentar de novo ou voltar.
                      const message =
                        err instanceof Error && err.message
                          ? err.message
                          : 'Não foi possível concluir a ação. Tente novamente.';
                      setConfirmError(message);
                      setAdminMessage(message);
                    })
                    .finally(() => setConfirmBusy(false));
                }}
                className={`flex-1 text-white font-bold py-2.5 rounded-full text-sm disabled:opacity-50 ${
                  confirmDialog.danger
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {confirmBusy ? 'Aguarde...' : confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
