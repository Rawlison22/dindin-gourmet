import React, { Suspense, lazy, useState, useEffect, useMemo, useRef } from 'react';
import {
  ShoppingBag,
  Search,
  MapPin,
  Plus,
  Minus,
  Trash2,
  Clock,
  CheckCircle2,
  Package,
  CreditCard,
  QrCode,
  Banknote,
  ChevronRight,
  Store,
  ShieldCheck,
  Sun,
  Moon,
  X,
  ExternalLink,
  AlertTriangle,
  XCircle,
  Bell,
  Download,
  Eye,
  Share,
  RefreshCw,
  Share2,
  Star,
  Tag,
  Calendar,
  Zap,
  Menu,
  Volume2,
  VolumeX,
  BellOff,
} from 'lucide-react';
import type {
  Product,
  CartItem,
  CustomerProfile,
  DeliveryMode,
  Order,
  OrderStatus,
  ProductReview,
  StockLogEntry,
  StoreSettings,
  Coupon,
} from './types';
import { OUT_OF_STOCK_MSG, checkCart, comboIncludes, isCombo, lowStockLabel, unitsAvailable } from './stock';
import { INITIAL_PRODUCTS } from './data/mockProducts';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth, firebaseReady } from './firebase';
import { subscribeProducts } from './services/productService';
import {
  addDaysToDateStr,
  calculateShippingByCep,
  feeForMode,
  formatBRL,
  formatKm,
  getAvailableNightSlots,
  getFortalezaTodayInfo,
  isValidWhatsappBR,
  addressQuoteKey,
  clearedAddressErrors,
  lookupAddressByCepDetailed,
  mergeLookedUpAddress,
  reconcileAddressFieldErrors,
  maskCep,
  maskWhatsappBR,
  matchesSearch,
  NIGHT_DELIVERY_SLOTS,
  parseMoneyBR,
  whatsappDigits,
  type ShippingResult,
} from './services/shippingService';
import {
  updateOrderStatusOnServer,
  subscribeAllOrders,
  fetchMyOrdersFromServer,
  placeOrderOnServer,
  placeEncomendaOnServer,
  cancelOrderOnServer,
  confirmOrderReceivedOnServer,
  sweepExpiredOnServer,
  validateCouponOnServer,
  OrderError,
  type ValidatedCouponResult,
} from './services/orderService';
import { notifyOrder } from './services/notifyService';
import {
  disablePushForGuest,
  enablePushForAdmin,
  enablePushForGuest,
  isPushSupported,
  registerServiceWorker,
  sendPushStatusUpdate,
  syncAdminPushSubscription,
  syncExistingPushSubscription,
  unregisterAdminPushSubscription,
} from './services/pushService';
import {
  isFinalStatus,
  isPaidOrder,
  isValidTransition,
} from './orderStatus';
import {
  hashPayload,
  homeDeliveryBanner,
  newOrderId,
  normalizeCart,
  normalizeOrders,
  normalizePendingAttempt,
  normalizeProfile,
  resolveAttemptOrderId,
  storeClosedOverlayVisible,
  validateChangeFor,
  type PendingOrderAttempt,
} from './normalize';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ProductMediaCarousel } from './components/ProductMediaCarousel';
import {
  clearLegacyGuestIdArtifacts,
  persistProfileLocally,
  resolveDeviceSession,
  syncDeviceSessionProfile,
} from './services/deviceSessionService';
import { fetchStockLogs, mergeStockLogsWithOrders } from './services/stockLogService';
import { DEFAULT_STORE_SETTINGS, subscribeStoreSettings } from './services/storeSettingsService';
import { normalizeCouponCode, subscribeCoupons } from './services/couponService';
import { buildCheckoutPayload } from './services/checkoutPayload';
import {
  parseTrackOrderId,
  requiresTrackingLink,
  trackingRedirectUrl,
  trackingUrlForCustomer,
  validateTrackingUrl,
} from './services/deliveryTracking';
import {
  NOTIF_ENABLED_KEY,
  NOTIF_SOUND_KEY,
  initNotificationSound,
  notificationPrefState,
  playNotificationSound,
  readBoolPref,
  writeBoolPref,
} from './services/customerPrefs';
import {
  parseAdminNotificationTarget,
  parseGuestOrderTarget,
  type AdminNotificationTarget,
} from './services/notificationTarget';
import {
  SWIPE_EDGE_PX,
  neighborTab,
  neighborTranslateX,
  resistedOffset,
  swipeCompleteOffset,
  swipeDecision,
  type ClientTab,
} from './services/tabSwipe';

const FeedbackModal = lazy(() =>
  import('./components/FeedbackModal').then((m) => ({ default: m.FeedbackModal }))
);
const ReviewsModal = lazy(() =>
  import('./components/ReviewsModal').then((m) => ({ default: m.ReviewsModal }))
);
const AdminPanel = lazy(() =>
  import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel }))
);
const ProductionPage = lazy(() =>
  import('./components/ProductionPage').then((m) => ({ default: m.ProductionPage }))
);
const EncomendaPage = lazy(() =>
  import('./components/EncomendaPage').then((m) => ({ default: m.EncomendaPage }))
);

const CART_KEY = 'dindin_cart';
const CONSENT_KEY = 'dindin_cookie_consent';
// Chaves de "lembrar de mim": só persistem com aceite (A16). O tema é
// preferência de exibição e persiste sempre, fora desta lista.
const SAVED_KEYS = [CART_KEY, 'dindin_guest_id', 'dindin_customer_profile', 'dindin_orders'];
type Consent = 'accepted' | 'declined' | null;
type Theme = 'light' | 'dark';

const ADMIN_UID = import.meta.env.VITE_ADMIN_UID as string | undefined;
const expireRequested = new Set<string>(); // evita pedir a mesma expiração várias vezes

const PENDING_ORDER_KEY = 'dindin_pending_order';
// Tentativa pendente da encomenda em chave própria: não bloqueia nem é
// bloqueada pela tentativa do checkout normal.
const PENDING_ENCOMENDA_KEY = 'dindin_pending_encomenda';
const CART_SNAPSHOT_KEY = 'dindin_cart_before_payment';

// Tentativa de checkout pendente (D3): só orderId + hash do payload, sem
// perfil/guestId — é o essencial para não duplicar pedido/pagamento.
function readPendingAttempt(key: string = PENDING_ORDER_KEY): PendingOrderAttempt | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? normalizePendingAttempt(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
function writePendingAttempt(
  attempt: PendingOrderAttempt | null,
  key: string = PENDING_ORDER_KEY
): void {
  try {
    if (attempt) localStorage.setItem(key, JSON.stringify(attempt));
    else localStorage.removeItem(key);
  } catch {
    // ignore quota
  }
}

// Nome da forma de pagamento em português (nunca mostrar "CASH" / "CREDIT_CARD")
const PAYMENT_LABELS: Record<Order['paymentMethod'], string> = {
  pix: 'Pix',
  credit_card: 'Cartão de crédito',
  cash: 'Dinheiro',
};
const paymentLabel = (method: string): string =>
  PAYMENT_LABELS[method as Order['paymentMethod']] ?? method;

function readSavedRaw(key: string, allowed: boolean): unknown {
  if (!allowed) return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// Expirado também é status final: sai da lista ativa e para o polling.
const isFinalGuestOrder = (order: Order): boolean =>
  isFinalStatus(order.status) || order.status === 'Expirado';

// Lista do servidor nunca apaga o histórico local: mescla por id (servidor vence).
function mergeOrders(serverList: Order[], localList: Order[]): Order[] {
  const byId = new Map<string, Order>();
  for (const order of localList) if (order?.id) byId.set(order.id, order);
  for (const order of serverList) if (order?.id) byId.set(order.id, order);
  return [...byId.values()].sort(
    (a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0)
  );
}

function formatOrderWhen(order: Order): string {
  if (!order.createdAtTimestamp) return order.createdAt;
  const when = new Date(order.createdAtTimestamp);
  const time = when.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  if (dayKey(when) === dayKey(today)) return `Hoje às ${time}`;
  if (dayKey(when) === dayKey(yesterday)) return `Ontem às ${time}`;
  return `${when.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${time}`;
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const min = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  // Prazo longo (dinheiro) não vira "120:00" (N14).
  if (hours > 0) return `${hours}h${String(min).padStart(2, '0')}min`;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function detectIos(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function detectInAppBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|WhatsApp|BytedanceWebview|musical_ly|Line\/|MicroMessenger/i.test(ua);
}

function detectAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  return /Android/i.test(window.navigator.userAgent || '');
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true
  );
}

// Número da loja para o botão de WhatsApp do cabeçalho: +55 83 99986-0527
const STORE_WHATSAPP = '5583999860527';
const STORE_WHATSAPP_URL = `https://wa.me/${STORE_WHATSAPP}?text=${encodeURIComponent(
  'Olá! Vim pelo site Sonho Realizado Dindin Gourmet e gostaria de falar com a loja.'
)}`;

function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}

// Separação cliente × administrador (pedido do Luan em 2026-12-21):
// - Entrada do cliente (/): só a loja. Sem botão, aba ou login de admin;
//   painel e produção são chunks separados, carregados só na entrada do
//   administrador — o cliente nunca baixa esse código no carregamento inicial.
// - Entrada do administrador (/admin): login normal de sempre (mesmo
//   e-mail/senha) e tudo da administração junto — painel completo e estoque
//   de produção como seção dentro do admin. Mesmo banco/APIs da loja.
export function App({ adminEntry = false }: { adminEntry?: boolean } = {}) {
  // Aba inicial do admin pode vir da URL (/admin?secao=producao, link antigo
  // /producao): abre direto na aba Estoque de produção do topo único.
  const initialAdminSection: 'orders' | 'production' =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('secao') === 'producao'
      ? 'production'
      : 'orders';
  // Consentimento de cookies
  const [consent, setConsent] = useState<Consent>(() => {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === 'accepted' || v === 'declined' ? v : null;
  });
  const saveAllowed = consent === 'accepted';

  // S1: sem guestId no front — identidade só no cookie HttpOnly assinado.
  const [pushBannerDismissed, setPushBannerDismissed] = useState<boolean>(false);
  const [settingsError, setSettingsError] = useState<boolean>(false);
  const [updateDismissed, setUpdateDismissed] = useState<boolean>(false);
  // Houve pedido nesta sessão (ou retorno do pagamento): buscar os pedidos
  // pelo cookie é essencial para concluir/acompanhar, mesmo sem aceite.
  const [hasOrderSession, setHasOrderSession] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search.replace(/\?/g, '&'));
    return (
      Boolean(params.get('order_id')) ||
      Boolean(parseTrackOrderId(window.location.search)) ||
      Boolean(readPendingAttempt()?.placedOrder)
    );
  });

  // Aba ativa (inicializada a partir da URL caso venha de notificação push ou #admin)
  const [activeTab, setActiveTab] = useState<'shop' | 'cart' | 'orders' | 'admin'>(() => {
    if (adminEntry) return 'admin';
    if (typeof window === 'undefined') return 'shop';
    const params = new URLSearchParams(window.location.search.replace(/\?/g, '&'));
    if (params.get('order_id') || parseTrackOrderId(window.location.search)) return 'orders';
    // Link antigo ?tab=admin/#admin é redirecionado para /admin em main.tsx;
    // na loja do cliente não existe aba de administrador.
    if (params.get('tab') === 'orders') return 'orders';
    return 'shop';
  });

  // PWA & Notificações Push
  const [installPromptEvent, setInstallPromptEvent] = useState<any>(null);
  const [isIos] = useState<boolean>(() => detectIos());
  const [isInAppBrowser] = useState<boolean>(() => detectInAppBrowser());
  const [isAndroid] = useState<boolean>(() => detectAndroid());
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandalone());
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(false);
  const [showIosInstallHelp, setShowIosInstallHelp] = useState<boolean>(false);
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    !isPushSupported() ? 'unsupported' : Notification.permission
  );
  const [enablingPush, setEnablingPush] = useState<boolean>(false);

  // Relógio para atualizar contagem regressiva de expiração do pagamento
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    void registerServiceWorker();
    void clearLegacyGuestIdArtifacts();
    void syncExistingPushSubscription();

    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'orders') {
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };
    const onAppInstalled = () => {
      setInstallPromptEvent(null);
      setIsStandalone(true);
      setShowIosInstallHelp(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);

    // No celular/touch: bloqueia menu de contexto, seleção, cópia e arraste ao clicar e segurar (liberado no PC)
    const isTouchDevice =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: none), (pointer: coarse)').matches;
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      // Campos e textos importantes (código do pedido, valores, endereço)
      // continuam selecionáveis/copiáveis no touch.
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable ||
        Boolean(target.closest('.selectable-text'))
      );
    };
    const blockTouchAction = (e: Event) => {
      if (!isTouchDevice || isEditableTarget(e.target)) return;
      e.preventDefault();
    };
    const blockDrag = (e: DragEvent) => {
      if (isTouchDevice) e.preventDefault();
    };
    if (isTouchDevice) {
      document.addEventListener('contextmenu', blockTouchAction);
      document.addEventListener('selectstart', blockTouchAction);
      document.addEventListener('copy', blockTouchAction);
      document.addEventListener('dragstart', blockDrag);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
      if (isTouchDevice) {
        document.removeEventListener('contextmenu', blockTouchAction);
        document.removeEventListener('selectstart', blockTouchAction);
        document.removeEventListener('copy', blockTouchAction);
        document.removeEventListener('dragstart', blockDrag);
      }
    };
  }, []);

  // Som de notificação personalizado: pré-carrega e destrava na primeira
  // interação (loja do cliente e admin, mesmo App).
  useEffect(() => {
    initNotificationSound();
  }, []);

  // Força tela cheia no Android quando aberto como aplicativo instalado (oculta botões do sistema)
  useEffect(() => {
    if (!isAndroid || !isStandalone) return;
    const enterFullscreen = () => {
      const root = document.documentElement;
      if (!document.fullscreenElement && root.requestFullscreen) {
        void root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      }
    };
    enterFullscreen();
    window.addEventListener('pointerdown', enterFullscreen, { passive: true });
    return () => window.removeEventListener('pointerdown', enterFullscreen);
  }, [isAndroid, isStandalone]);

  // Detecta automaticamente quando uma nova versão do site for publicada
  useEffect(() => {
    let cancelled = false;
    const checkVersion = async () => {
      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { version?: string };
        if (!cancelled && data?.version && data.version !== __APP_VERSION__) {
          setUpdateAvailable(true);
        }
      } catch {
        // silencioso quando offline
      }
    };

    const initialTimer = window.setTimeout(() => void checkVersion(), 3000);
    const interval = window.setInterval(() => void checkVersion(), 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkVersion();
    };
    const onFocus = () => void checkVersion();

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);

    const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
    const hadController = Boolean(sw?.controller);
    const onControllerChange = () => {
      if (!cancelled && hadController) setUpdateAvailable(true);
    };
    sw?.addEventListener('controllerchange', onControllerChange);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      sw?.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  const handleReloadUpdate = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration('/');
        await reg?.update();
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(
          keys.filter((k) => k !== 'dindin-device-v1').map((k) => caches.delete(k))
        );
      }
    } catch {
      // prossegue para recarregar
    }
    window.location.reload();
  };

  const showInstallButton = !isStandalone && (Boolean(installPromptEvent) || isIos);

  const handleInstallApp = async () => {
    if (installPromptEvent) {
      installPromptEvent.prompt();
      await installPromptEvent.userChoice.catch(() => { });
      setInstallPromptEvent(null);
      return;
    }
    if (isIos) {
      setShowIosInstallHelp(true);
    }
  };

  const handleEnablePush = async (mode: 'guest' | 'admin' = 'guest') => {
    if (enablingPush) return 'error' as const;
    setEnablingPush(true);
    try {
      await resolveDeviceSession(saveAllowed);
      const res =
        mode === 'admin' ? await enablePushForAdmin() : await enablePushForGuest();
      if (res === 'granted') {
        setPushPermission('granted');
        showStockNotice(
          mode === 'admin'
            ? 'Notificações do administrador ativadas!'
            : 'Notificações ativadas com sucesso!'
        );
      } else if (res === 'denied') {
        setPushPermission('denied');
        showStockNotice('Permissão bloqueada. Libere as notificações nas configurações do navegador.');
      } else if (res === 'unsupported') {
        setPushPermission('unsupported');
        if (isIos && !isStandalone) {
          setShowIosInstallHelp(true);
        } else {
          showStockNotice('Este navegador não suporta notificações.');
        }
      } else {
        showStockNotice('Não foi possível ativar as notificações agora. Tente novamente.');
      }
      return res;
    } finally {
      setEnablingPush(false);
    }
  };

  // Tema claro/escuro
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('dindin_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  // Menu hambúrguer do cliente + preferências salvas no aparelho
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifSound, setNotifSound] = useState<boolean>(() => readBoolPref(NOTIF_SOUND_KEY, true));
  const [notifEnabled, setNotifEnabled] = useState<boolean>(() =>
    readBoolPref(NOTIF_ENABLED_KEY, true)
  );
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const notifState = notificationPrefState(pushPermission, notifEnabled);

  useEffect(() => {
    if (!drawerOpen) return;
    drawerCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const toggleNotifSound = (on: boolean) => {
    setNotifSound(on);
    writeBoolPref(NOTIF_SOUND_KEY, on);
    if (on) playNotificationSound(true);
  };

  const toggleNotifications = async (on: boolean) => {
    if (on) {
      const res = await handleEnablePush('guest');
      if (res === 'granted') {
        setNotifEnabled(true);
        writeBoolPref(NOTIF_ENABLED_KEY, true);
      }
      // denied/unsupported: estado continua mostrando bloqueado/sem suporte,
      // sem fingir que ligou.
    } else {
      setNotifEnabled(false);
      writeBoolPref(NOTIF_ENABLED_KEY, false);
      await disablePushForGuest();
      showStockNotice('Notificações desligadas neste aparelho.');
    }
  };

  // Login do administrador (Firebase Auth)
  const [adminUser, setAdminUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(!firebaseReady);
  const [adminEmail, setAdminEmail] = useState<string>('');
  const [adminPassword, setAdminPassword] = useState<string>('');
  const [adminLoginError, setAdminLoginError] = useState<string>('');
  const adminUnlocked = !!adminUser && (!ADMIN_UID || adminUser.uid === ADMIN_UID);

  const [stockLogs, setStockLogs] = useState<StockLogEntry[]>([]);
  const [loadingStockLogs, setLoadingStockLogs] = useState<boolean>(false);
  const [adminMessage, setAdminMessage] = useState<string>('');
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(DEFAULT_STORE_SETTINGS);
  const [coupons, setCoupons] = useState<Coupon[]>([]);

  // Estados principais
  const [products, setProducts] = useState<Product[]>(firebaseReady ? [] : INITIAL_PRODUCTS);
  const [productsLoading, setProductsLoading] = useState<boolean>(firebaseReady);
  const [productsError, setProductsError] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchHighlightId, setSearchHighlightId] = useState<string | null>(null);
  const [shopFilter, setShopFilter] = useState<'all' | 'available' | 'Gourmet' | 'Combos'>('all');
  const [cart, setCart] = useState<CartItem[]>(() => normalizeCart(readSavedRaw(CART_KEY, saveAllowed)));
  const [selectedProductId, setSelectedProductId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('produto');
  });

  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [isEncomendaOpen, setIsEncomendaOpen] = useState(
    () => new URLSearchParams(window.location.search).get('encomenda') === '1'
  );
  // Abrir por ?encomenda=1 limpa o parâmetro da URL: recarregar/compartilhar
  // não reabre a encomenda sem querer (outros parâmetros ficam).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('encomenda')) return;
    params.delete('encomenda');
    const query = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
    );
  }, []);
  const [isReviewsOpen, setIsReviewsOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('reviews') === '1' || params.get('tab') === 'reviews';
  });
  const [reviewTargetOrderId, setReviewTargetOrderId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('orderId');
  });
  const [reviewInitialTab, setReviewInitialTab] = useState<'list' | 'rate' | undefined>(() => {
    if (typeof window === 'undefined') return undefined;
    const params = new URLSearchParams(window.location.search);
    return params.get('reviews') === '1' || params.get('tab') === 'reviews' ? 'rate' : undefined;
  });

  // Gesto de arrastar entre as abas do cliente (Início → Carrinho →
  // Pedidos): a página acompanha o dedo e completa/volta conforme
  // distância e velocidade. Só nas páginas principais das abas: com o
  // menu dos três tracinhos, detalhe de dindin ou qualquer modal aberto,
  // o gesto não funciona. Também não começa em campo de formulário,
  // carrossel horizontal nem na borda (gesto de voltar do iOS).
  const mainRef = useRef<HTMLElement | null>(null);
  const swipeTrackRef = useRef<HTMLDivElement | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [swipeAnimating, setSwipeAnimating] = useState(false);
  // Página vizinha renderizada ao lado durante o arrasto (slide): quem
  // arrasta já vê a página que vai entrar, sem tela em branco atrás
  // (pedido do Luan em 2026-12-23).
  const [swipeNeighbor, setSwipeNeighbor] = useState<ClientTab | null>(null);
  const [swipeNeighborTop, setSwipeNeighborTop] = useState(0);
  const swipeAnimTimeoutRef = useRef<number | null>(null);
  // Destino da animação de conclusão/retorno em andamento: se um toque
  // chegar no meio dela, a navegação assenta nesse destino em vez de
  // ser cancelada e voltar para a aba anterior (bug relatado pelo
  // Luan em 2026-12-25: soltar o swipe e tocar rápido revertia a aba).
  const swipePendingRef = useRef<{ target: ClientTab | null } | null>(null);
  const swipeCompletedRef = useRef(false);
  // Aba que deve tocar a animação de entrada (clique na barra); no gesto
  // a própria página já deslizou, então nada de animar de novo no fim.
  const [animateTab, setAnimateTab] = useState<string | null>(activeTab);
  const swipeRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    lastX: number;
    lastTime: number;
    axis: 'pending' | 'horizontal' | 'vertical';
    tab: ClientTab;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);
  // Loja fechada: popup sobrepondo tudo na loja do cliente (sem botão,
  // sem fechar) até reabrir; no admin nunca aparece. O estado vem do
  // onSnapshot de settings/store, então some sozinho ao reabrir.
  const storeClosedOverlay = storeClosedOverlayVisible(storeSettings, adminEntry);
  const swipeBlocked =
    adminEntry ||
    storeClosedOverlay ||
    drawerOpen ||
    !!selectedProductId ||
    isFeedbackOpen ||
    isEncomendaOpen ||
    isReviewsOpen ||
    showIosInstallHelp;
  const swipeStateRef = useRef({ blocked: swipeBlocked, tab: activeTab });
  swipeStateRef.current = { blocked: swipeBlocked, tab: activeTab };

  useEffect(() => {
    if (swipeCompletedRef.current) {
      swipeCompletedRef.current = false;
      setAnimateTab(null);
    } else {
      setAnimateTab(activeTab);
    }
  }, [activeTab]);

  // Estilo de cada página principal dentro da trilha do slide: a atual
  // acompanha o dedo e a vizinha fica encostada ao lado, no mesmo
  // deslocamento, entrando pela direita ou pela esquerda.
  const tabSlideStyle = (tab: ClientTab): React.CSSProperties | undefined => {
    const transition = swipeAnimating
      ? 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)'
      : undefined;
    if (tab === swipeNeighbor && tab !== activeTab) {
      return {
        position: 'absolute',
        top: swipeNeighborTop,
        left: 0,
        right: 0,
        zIndex: 10,
        pointerEvents: 'none',
        minHeight: '70dvh',
        transform: neighborTranslateX(activeTab as ClientTab, tab, swipeOffset),
        transition,
        willChange: 'transform',
      };
    }
    if (tab === activeTab && (swipeNeighbor || swipeOffset)) {
      return {
        position: 'relative',
        zIndex: 1,
        // Durante a animação de conclusão/retorno a página que está
        // saindo (ou voltando) não recebe toque/clique.
        pointerEvents: swipeAnimating ? 'none' : undefined,
        transform: `translateX(${swipeOffset}px)`,
        transition,
        willChange: 'transform',
      };
    }
    return undefined;
  };
  const tabSlideClass = (tab: ClientTab, base: string): string => {
    const enter =
      tab === animateTab && !swipeNeighbor && !swipeOffset ? ' animate-tab-enter' : '';
    const neighbor =
      tab === swipeNeighbor && tab !== activeTab
        ? ' bg-slate-50 px-3 sm:px-4 lg:px-8 pb-6'
        : '';
    return `${base}${enter}${neighbor}`;
  };

  useEffect(() => {
    // Escuta na página inteira (a aba pode ser curta, ex.: carrinho vazio,
    // e o dedo arrasta abaixo do conteúdo); o deslize é só no <main>.
    const el = document;

    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return true;
      if (
        target.closest(
          'input, textarea, select, [contenteditable="true"], [data-no-swipe], header, nav, aside, [role="dialog"]'
        )
      ) {
        return true;
      }
      // Carrossel/galeria com rolagem horizontal própria fica com o gesto.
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
      const { blocked } = swipeStateRef.current;
      let { tab } = swipeStateRef.current;
      if (blocked || e.touches.length !== 1) return;
      if (swipeAnimTimeoutRef.current !== null) {
        // Toque no meio da animação: assenta a navegação no destino já
        // decidido (nunca reverte para a aba anterior) e o clique que
        // esse toque rápido geraria não vale — ele acertaria a página
        // que estava saindo. Um novo arrasto a partir daqui já parte
        // da aba destino.
        window.clearTimeout(swipeAnimTimeoutRef.current);
        swipeAnimTimeoutRef.current = null;
        const pendingTarget = swipePendingRef.current?.target ?? null;
        swipePendingRef.current = null;
        suppressClickUntilRef.current = Date.now() + 450;
        setSwipeAnimating(false);
        setSwipeNeighbor(null);
        setSwipeNeighborTop(0);
        setSwipeOffset(0);
        if (pendingTarget) {
          swipeCompletedRef.current = true;
          setActiveTab(pendingTarget);
          tab = pendingTarget;
        }
      }
      if (tab !== 'shop' && tab !== 'cart' && tab !== 'orders') return;
      const touch = e.touches[0];
      if (touch.clientX < SWIPE_EDGE_PX || touch.clientX > window.innerWidth - SWIPE_EDGE_PX) {
        return;
      }
      if (isInteractiveTarget(e.target)) return;
      swipeRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: e.timeStamp,
        lastX: touch.clientX,
        lastTime: e.timeStamp,
        axis: 'pending',
        tab,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const swipe = swipeRef.current;
      if (!swipe || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - swipe.startX;
      const dy = touch.clientY - swipe.startY;
      if (swipe.axis === 'pending') {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        // Rolagem vertical ganha: o gesto de aba desiste sem travar a página.
        swipe.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'horizontal' : 'vertical';
        if (swipe.axis === 'vertical') {
          swipeRef.current = null;
          return;
        }
      }
      if (swipe.axis !== 'horizontal') return;
      e.preventDefault();
      swipe.lastX = touch.clientX;
      swipe.lastTime = e.timeStamp;
      setSwipeAnimating(false);
      setAnimateTab(null);
      // A vizinha na direção do arrasto já aparece ao lado; se o dedo
      // inverter a direção, troca a vizinha de lado. Nas pontas, sem
      // vizinha, fica só a resistência.
      const neighbor = neighborTab(swipe.tab, dx);
      setSwipeNeighbor(neighbor);
      if (neighbor && mainRef.current) {
        // Alinha o topo da vizinha com a área visível (abaixo do
        // cabeçalho fixo) quando a página atual está rolada para baixo.
        const rect = mainRef.current.getBoundingClientRect();
        const headerHeight = document.querySelector('header')?.clientHeight ?? 0;
        setSwipeNeighborTop(rect.top < 0 ? -rect.top + headerHeight : 0);
      }
      setSwipeOffset(resistedOffset(swipe.tab, dx));
    };

    const finishSwipe = (e: TouchEvent, cancelled: boolean) => {
      const swipe = swipeRef.current;
      swipeRef.current = null;
      if (!swipe || swipe.axis !== 'horizontal') return;
      const touch = e.changedTouches[0];
      const dx = (touch ? touch.clientX : swipe.lastX) - swipe.startX;
      const elapsed = Math.max(1, e.timeStamp - swipe.startTime);
      const velocity = dx / elapsed;
      const target = cancelled
        ? null
        : swipeDecision(swipe.tab, dx, velocity, window.innerWidth);
      // Arrastou de verdade: o clique que o toque geraria ao soltar não vale.
      if (Math.abs(dx) > 12) suppressClickUntilRef.current = Date.now() + 350;
      setSwipeAnimating(true);
      swipePendingRef.current = { target };
      if (!target) {
        // Volta suave mostrando as duas páginas durante o retorno.
        setSwipeOffset(0);
        swipeAnimTimeoutRef.current = window.setTimeout(() => {
          swipeAnimTimeoutRef.current = null;
          swipePendingRef.current = null;
          setSwipeNeighbor(null);
          setSwipeNeighborTop(0);
          setSwipeAnimating(false);
        }, 250);
        return;
      }
      // Completa o slide: a atual sai inteira e a vizinha, que já estava
      // ao lado acompanhando o dedo, ocupa o lugar dela sem salto.
      setSwipeNeighbor(target);
      const pageWidth = swipeTrackRef.current?.clientWidth ?? window.innerWidth;
      setSwipeOffset(swipeCompleteOffset(swipe.tab, target, pageWidth));
      swipeAnimTimeoutRef.current = window.setTimeout(() => {
        swipeAnimTimeoutRef.current = null;
        swipePendingRef.current = null;
        swipeCompletedRef.current = true;
        setActiveTab(target);
        setSwipeNeighbor(null);
        setSwipeNeighborTop(0);
        setSwipeOffset(0);
        setSwipeAnimating(false);
      }, 250);
    };

    const onTouchEnd = (e: TouchEvent) => finishSwipe(e, false);
    const onTouchCancel = (e: TouchEvent) => finishSwipe(e, true);

    // Clique sintético pós-swipe (ou do toque rápido durante a
    // animação) não aciona nada — nem na página que está saindo, nem
    // na barra inferior/cabeçalho fora do <main>.
    const onClickCapture = (e: MouseEvent) => {
      if (Date.now() < suppressClickUntilRef.current) {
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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('produto') || params.has('reviews') || params.has('orderId') || params.get('tab') === 'reviews') {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);
  const [reviewReminderToast, setReviewReminderToast] = useState<string>('');
  const [publicReviewsSummary, setPublicReviewsSummary] = useState<{ count: number; avg: number }>({
    count: 0,
    avg: 0,
  });

  useEffect(() => {
    let cancelled = false;
    fetch('/api/feedback?kind=reviews')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.totalReviews === 'number') {
          setPublicReviewsSummary({
            count: data.totalReviews,
            avg: Number(data.averageRating || 0),
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Perfil salvo do cliente
  const [profile, setProfile] = useState<CustomerProfile>(() =>
    normalizeProfile(readSavedRaw('dindin_customer_profile', saveAllowed))
  );

  useEffect(() => {
    // Sem aceite não sincronizamos perfil nem fingerprint ao abrir o site;
    // a sessão só é resolvida ao concluir um pedido ou ativar notificações.
    if (!saveAllowed) return;
    let active = true;
    void resolveDeviceSession(true).then((session) => {
      if (!active || !session.profile) return;
      setProfile((prev) => {
        const hasLocal = Boolean(prev.name.trim() || prev.whatsapp.trim());
        return hasLocal ? prev : normalizeProfile(session.profile);
      });
    });
    return () => {
      active = false;
    };
  }, [saveAllowed]);

  // Frete, Modalidade (Flash moto / Agendada noite / Retirada), Cupom e Checkout
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>('flash');
  const pickupMode = deliveryMode === 'pickup';
  // Interruptor do painel: dono desligou a entrega agendada (ele é quem
  // entrega à noite). Flash e retirada seguem normais.
  const scheduledUnavailable = storeSettings.scheduledDeliveryEnabled === false;
  const deliveryBanner = homeDeliveryBanner(!scheduledUnavailable);
  const [scheduledDate, setScheduledDate] = useState<string>(() => {
    const { dateStr } = getFortalezaTodayInfo();
    return getAvailableNightSlots(dateStr).length > 0 ? dateStr : addDaysToDateStr(dateStr, 1);
  });
  const [scheduledTime, setScheduledTime] = useState<string>(() => {
    const { dateStr } = getFortalezaTodayInfo();
    const todaySlots = getAvailableNightSlots(dateStr);
    return todaySlots[0] || NIGHT_DELIVERY_SLOTS[0];
  });
  const [shippingQuote, setShippingQuote] = useState<ShippingResult | null>(null);
  const [deliveryFee, setDeliveryFee] = useState<number>(0);
  const [loadingCep, setLoadingCep] = useState<boolean>(false);
  const [cepError, setCepError] = useState<string>('');
  const [cepCalculated, setCepCalculated] = useState<boolean>(false);
  const [mapsRouteUrl, setMapsRouteUrl] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'credit_card' | 'cash'>('pix');
  const [changeFor, setChangeFor] = useState<string>('');
  const [couponInput, setCouponInput] = useState<string>('');
  const [appliedCoupon, setAppliedCoupon] = useState<ValidatedCouponResult | null>(null);
  const [couponError, setCouponError] = useState<string>('');
  const [validatingCoupon, setValidatingCoupon] = useState<boolean>(false);
  const [stockNotice, setStockNotice] = useState<string>('');
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);
  const submittingRef = useRef<boolean>(false);
  const encomendaSubmittingRef = useRef<boolean>(false);
  const [checkoutError, setCheckoutError] = useState<string>('');
  // Erros junto ao campo (A18) e confirmação quando o total do servidor
  // diverge do exibido (A15).
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Erro de endereço nunca sobrevive ao campo preenchido: a exibição é
  // reconciliada contra o perfil atual (autopreenchimento pelo CEP, sugestão
  // aceita, retorno do frete). Sem isso,
  // os erros do "Calcular Frete" com campos vazios continuavam na tela mesmo
  // depois de rua/bairro preenchidos (QA ao vivo pós-PR #4).
  const visibleFieldErrors = reconcileAddressFieldErrors(fieldErrors, profile);
  // F4: recarregar no modal de divergência restaura a decisão pendente
  // (pedido já criado) em vez de permitir finalizar de novo e duplicar.
  const [totalDivergence, setTotalDivergence] = useState<{
    order: Order;
    displayedTotal: number;
  } | null>(() => {
    const pending = readPendingAttempt();
    return pending?.placedOrder && typeof pending.displayedTotal === 'number'
      ? { order: pending.placedOrder, displayedTotal: pending.displayedTotal }
      : null;
  });
  const [divergenceError, setDivergenceError] = useState<string>('');
  const [pendingConflict, setPendingConflict] = useState<string>('');
  const [cancellingOrderId, setCancellingOrderId] = useState<string>('');
  const [confirmingReceivedId, setConfirmingReceivedId] = useState<string>('');
  // Pop-up obrigatório do link de acompanhamento (entrega flash saindo pra
  // entrega, ou correção do link já salvo). Sem link válido, não conclui.
  const [trackingLinkDialog, setTrackingLinkDialog] = useState<{
    orderId: string;
    mode: 'dispatch' | 'edit';
  } | null>(null);
  const [trackingLinkInput, setTrackingLinkInput] = useState('');
  const [trackingLinkError, setTrackingLinkError] = useState('');
  const [savingTrackingLink, setSavingTrackingLink] = useState(false);
  // Token anti-corrida da cotação (A14) + contexto do cupom p/ revalidar.
  const quoteRequestRef = useRef<number>(0);
  const quoteAddressKeyRef = useRef<string>('');
  // Campos de endereço editados à mão: lookup de CEP não sobrescreve (F3).
  const manualAddressRef = useRef<{ street: boolean; neighborhood: boolean; city: boolean }>({
    street: false,
    neighborhood: false,
    city: false,
  });
  const [cepSuggestion, setCepSuggestion] = useState<{
    street: string;
    neighborhood: string;
    city: string;
  } | null>(null);
  const profileRef = useRef(profile);
  const deliveryModeRef = useRef(deliveryMode);
  useEffect(() => {
    profileRef.current = profile;
    deliveryModeRef.current = deliveryMode;
  }, [profile, deliveryMode]);
  const couponContextRef = useRef<string>('');
  const couponTokenRef = useRef<number>(0);

  // Pedidos do cliente e pedidos globais do admin
  const [guestOrders, setGuestOrders] = useState<Order[]>(() =>
    normalizeOrders(readSavedRaw('dindin_orders', saveAllowed))
  );
  // Clique na notificação "saiu pra entrega" (?track=<pedido>): depois de
  // buscar os pedidos do dono, redireciona UMA vez para o link da corrida.
  const [pendingTrackOrderId, setPendingTrackOrderId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : parseTrackOrderId(window.location.search)
  );
  const [myOrdersFetched, setMyOrdersFetched] = useState(false);
  const trackRedirectDoneRef = useRef(false);
  // Destino do clique em notificação do admin (pedido/moderação). Fica na
  // sessão para sobreviver ao login se a sessão do admin tiver caído.
  const [adminNotificationTarget, setAdminNotificationTarget] =
    useState<AdminNotificationTarget | null>(() => {
      if (typeof window === 'undefined') return null;
      const fromUrl = parseAdminNotificationTarget(window.location.search);
      if (fromUrl) {
        try {
          sessionStorage.setItem('dindin_admin_notification_target', JSON.stringify(fromUrl));
        } catch {
          // ignore
        }
        return fromUrl;
      }
      try {
        const saved = sessionStorage.getItem('dindin_admin_notification_target');
        return saved ? (JSON.parse(saved) as AdminNotificationTarget) : null;
      } catch {
        return null;
      }
    });
  const [guestOrderTarget, setGuestOrderTarget] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : parseGuestOrderTarget(window.location.search)
  );
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [showGuestFinished, setShowGuestFinished] = useState<boolean>(false);

  useEffect(() => {
    const timer = setInterval(() => {
      const currentNow = Date.now();
      setNow(currentNow);
      setGuestOrders((prev) => {
        const expired = prev.filter(
          (o) => o.status === 'Aguardando Pagamento' && o.expiresAt && currentNow > o.expiresAt
        );
        if (expired.length === 0) return prev;
        if (firebaseReady) {
          expired.forEach((o) => {
            if (expireRequested.has(o.id)) return;
            expireRequested.add(o.id);
            void cancelOrderOnServer(o.id, 'expire').catch(() => expireRequested.delete(o.id));
          });
        }
        return prev.map((o) =>
          o.status === 'Aguardando Pagamento' && o.expiresAt && currentNow > o.expiresAt
            ? { ...o, status: 'Expirado' }
            : o
        );
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!saveAllowed) return;
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // ignore quota
    }
  }, [cart, saveAllowed]);

  useEffect(() => {
    if (!saveAllowed) return;
    try {
      localStorage.setItem('dindin_orders', JSON.stringify(guestOrders));
    } catch {
      // ignore quota
    }
  }, [guestOrders, saveAllowed]);

  useEffect(() => {
    // S1: perfil só persiste/sincroniza com consentimento.
    if (!saveAllowed) return;
    const timer = window.setTimeout(() => {
      void syncDeviceSessionProfile(profile, true);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [profile, saveAllowed]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    // Tema é preferência de exibição: persiste sempre, com ou sem aceite.
    try {
      localStorage.setItem('dindin_theme', theme);
    } catch {
      // ignore quota
    }
  }, [theme]);

  // Ao abrir o site: libera o estoque de pedidos Pix/cartão vencidos e não pagos
  useEffect(() => {
    if (firebaseReady) void sweepExpiredOnServer();
  }, []);


  // Retorno da InfinitePay após pagamento (N14): voltar sem pagar preserva
  // o carrinho (snapshot de sessão feito antes de redirecionar).
  useEffect(() => {
    const restoreCartSnapshot = () => {
      try {
        const raw = sessionStorage.getItem(CART_SNAPSHOT_KEY);
        if (!raw) return;
        const snapshot = normalizeCart(JSON.parse(raw));
        if (snapshot.length > 0) {
          setCart((prev) => (prev.length > 0 ? prev : snapshot));
        }
      } catch {
        // ignore
      }
    };
    const params = new URLSearchParams(window.location.search.replace(/\?/g, '&'));
    const returnedOrderId = params.get('order_id');
    const isPaid = params.get('paid') === '1';
    if (returnedOrderId) {
      if (isPaid) {
        try {
          sessionStorage.removeItem(CART_SNAPSHOT_KEY);
        } catch {
          // ignore
        }
        if (firebaseReady) {
          void notifyOrder(returnedOrderId, {
            transactionNsu: params.get('transaction_nsu') || '',
            slug: params.get('slug') || params.get('invoice_slug') || '',
          });
        }
      } else {
        restoreCartSnapshot();
      }
      window.history.replaceState({}, document.title, window.location.pathname);
    }
    // Botão voltar (bfcache): carrinho limpo antes do redirect é restaurado.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) restoreCartSnapshot();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConsent = (choice: 'accepted' | 'declined') => {
    localStorage.setItem(CONSENT_KEY, choice);
    if (choice === 'declined') {
      // Apaga o que estava guardado neste aparelho (carrinho, pedidos, perfil
      // e identificador). O tema escolhido continua valendo. Carrinho e
      // pedidos da sessão atual seguem na tela, só não ficam salvos.
      SAVED_KEYS.forEach((k) => localStorage.removeItem(k));
      void persistProfileLocally(null, false);
      void clearLegacyGuestIdArtifacts();
      void syncDeviceSessionProfile(null, false);
    } else {
      // Recupera o que já estava salvo neste aparelho (ex.: de antes desta
      // versão) para o aceite não apagar carrinho/pedidos/perfil existentes.
      const savedCart = normalizeCart(readSavedRaw(CART_KEY, true));
      if (cart.length === 0 && savedCart.length > 0) setCart(savedCart);
      const savedOrders = normalizeOrders(readSavedRaw('dindin_orders', true));
      if (savedOrders.length > 0) {
        setGuestOrders((prev) => mergeOrders(prev, savedOrders));
      }
      const savedProfileRaw = readSavedRaw('dindin_customer_profile', true);
      const savedProfile = savedProfileRaw ? normalizeProfile(savedProfileRaw) : null;
      if (savedProfile && !profile.name.trim() && !profile.whatsapp.trim()) {
        setProfile(savedProfile);
      }
      // Ao aceitar, resolve a sessão e sincroniza o perfil; os efeitos de
      // persistência passam a guardar carrinho/pedidos/perfil.
      void resolveDeviceSession(true).then(() => {
        void syncDeviceSessionProfile(profile, true);
      });
    }
    setConsent(choice);
  };

  const reopenConsent = () => {
    localStorage.removeItem(CONSENT_KEY);
    setConsent(null);
  };

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, (user) => {
      setAdminUser(user);
      setAuthReady(true);
    });
  }, []);

  // Status da loja (Aberta / Fechada) em tempo real
  useEffect(() => {
    if (!firebaseReady) return;
    return subscribeStoreSettings(
      (settings) => {
        setStoreSettings(settings);
        setSettingsError(false);
      },
      () => setSettingsError(true)
    );
  }, []);

  // Overlay de loja fechada: trava a rolagem do app atrás, prende o foco
  // no aviso e não fecha por Esc/Tab — só some quando a loja reabrir
  // (o onSnapshot acima atualiza storeSettings em tempo real).
  const closedOverlayRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!storeClosedOverlay) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closedOverlayRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key === 'Escape') {
        e.preventDefault();
        closedOverlayRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [storeClosedOverlay]);

  // Cardápio em tempo real (também sincroniza preços atualizados no carrinho salvo)
  useEffect(() => {
    if (!firebaseReady) return;
    return subscribeProducts(
      (list) => {
        setProducts(list);
        setProductsLoading(false);
        setProductsError('');
        setCart((prev) => {
          if (prev.length === 0) return prev;
          let changed = false;
          const next = prev
            .map((item) => {
              const fresh = list.find((p) => p.id === item.product.id);
              if (!fresh) return item;
              if (
                fresh.price !== item.product.price ||
                fresh.name !== item.product.name ||
                fresh.available !== item.product.available
              ) {
                changed = true;
                return { ...item, product: fresh };
              }
              return item;
            });
          return changed ? next : prev;
        });
      },
      () => {
        setProductsError('Não foi possível carregar o cardápio. Tente novamente em instantes.');
        setProductsLoading(false);
      }
    );
  }, []);

  // Produto excluído do cardápio não vira item fantasma bloqueando o checkout:
  // sai do carrinho com aviso (erro/carregamento do cardápio não apaga nada).
  useEffect(() => {
    if (productsLoading || products.length === 0 || cart.length === 0) return;
    const removed = cart.filter((item) => !products.some((prod) => prod.id === item.product.id));
    if (removed.length === 0) return;
    setCart((prev) => prev.filter((item) => products.some((prod) => prod.id === item.product.id)));
    showStockNotice(
      `Item removido do carrinho porque saiu do cardápio: ${removed
        .map((item) => item.product.name)
        .join(', ')}.`
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, productsLoading]);

  // Busca pedidos do próprio dispositivo via cookie assinado de sessão.
  // Só com aceite ou quando há pedido nesta sessão (essencial p/ acompanhar).
  const canFetchMyOrders = saveAllowed || hasOrderSession;
  useEffect(() => {
    if (!firebaseReady || !canFetchMyOrders) return;
    let active = true;
    const refresh = () => {
      void fetchMyOrdersFromServer().then((list) => {
        // Resposta vazia/parcial do servidor não apaga o histórico da tela.
        if (active && list) {
          setGuestOrders((prev) => mergeOrders(list, prev));
          setMyOrdersFetched(true);
        }
      });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [canFetchMyOrders]);

  // Redirecionamento do clique na notificação: só decide depois da busca
  // dos pedidos do dono (cookie assinado). Sem link / não-flash / outro
  // status / pedido de outra pessoa: fica na tela normal, sem redirecionar.
  // A URL é limpa antes de sair para voltar/atualizar não repetir (sem loop).
  useEffect(() => {
    if (!pendingTrackOrderId || !myOrdersFetched || trackRedirectDoneRef.current) return;
    trackRedirectDoneRef.current = true;
    const target = trackingRedirectUrl(guestOrders, pendingTrackOrderId);
    setPendingTrackOrderId(null);
    window.history.replaceState({}, document.title, window.location.pathname);
    if (target) window.location.assign(target);
  }, [pendingTrackOrderId, myOrdersFetched, guestOrders]);

  // Clique em notificação de status: rola até aquele pedido e destaca.
  useEffect(() => {
    if (!guestOrderTarget) return;
    const el = document.getElementById(`guest-order-${guestOrderTarget}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = window.setTimeout(() => setGuestOrderTarget(null), 6000);
    return () => window.clearTimeout(timer);
  }, [guestOrderTarget, guestOrders, activeTab]);

  const hasActiveGuestOrders = guestOrders.some((o) => !isFinalGuestOrder(o));
  useEffect(() => {
    if (!firebaseReady || !canFetchMyOrders) return;
    if (!hasActiveGuestOrders && activeTab !== 'orders') return;
    const timer = window.setInterval(() => {
      void fetchMyOrdersFromServer().then((list) => {
        if (list) setGuestOrders((prev) => mergeOrders(list, prev));
      });
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [canFetchMyOrders, hasActiveGuestOrders, activeTab]);

  const loadStockLogs = async () => {
    if (!firebaseReady || !adminUnlocked) return;
    setLoadingStockLogs(true);
    try {
      const list = await fetchStockLogs();
      setStockLogs(list);
    } finally {
      setLoadingStockLogs(false);
    }
  };

  // Todos os pedidos, cupons e logs para o Admin
  useEffect(() => {
    if (!firebaseReady || !adminUnlocked) return;
    let active = true;
    void resolveDeviceSession(saveAllowed).then(() => {
      if (active) void syncAdminPushSubscription();
    });
    void fetchStockLogs().then((list) => {
      if (active) setStockLogs(list);
    });
    const unsubOrders = subscribeAllOrders((list) => {
      setAllOrders(list);
    });
    const unsubCoupons = subscribeCoupons((list) => {
      setCoupons(list);
    });
    return () => {
      active = false;
      unsubOrders();
      unsubCoupons();
    };
  }, [adminUnlocked, saveAllowed]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminLoginError('');
    if (!auth) {
      setAdminLoginError('Firebase ainda não configurado (confira o arquivo .env).');
      return;
    }
    try {
      const cred = await signInWithEmailAndPassword(auth, adminEmail.trim(), adminPassword);
      if (ADMIN_UID && cred.user.uid !== ADMIN_UID) {
        await signOut(auth);
        setAdminLoginError('Esta conta não é a do administrador.');
        return;
      }
      setAdminPassword('');
    } catch {
      setAdminLoginError('E-mail ou senha incorretos.');
    }
  };

  const exitAdmin = async () => {
    await unregisterAdminPushSubscription();
    if (auth) void signOut(auth);
    // Sair do admin volta para a tela de login da entrada /admin
    // (a loja do cliente é outro endereço, sem rastro de admin).
  };

  // Estoque (vem do Firestore em tempo real)
  const stockOf = (productId: string): number => {
    const product = products.find((p) => p.id === productId);
    return product ? unitsAvailable(product, products) : 0;
  };

  // O que o carrinho ficaria se mudássemos a quantidade deste item (para conferir ANTES de mudar)
  const cartLinesWith = (productId: string, delta: number) => {
    const lines = cart.map((i) => ({ productId: i.product.id, quantity: i.quantity }));
    const idx = lines.findIndex((l) => l.productId === productId);
    if (idx >= 0) lines[idx] = { ...lines[idx], quantity: lines[idx].quantity + delta };
    else lines.push({ productId, quantity: delta });
    return lines.filter((l) => l.quantity > 0);
  };

  const showStockNotice = (message: string) => {
    setStockNotice(message);
    window.setTimeout(() => setStockNotice(''), 4500);
  };

  const formatProductPresentationLines = (product: Product): string[] => {
    if (isCombo(product) && product.components && product.components.length > 0) {
      return product.components.map(
        (c) => `• ${c.quantity}x ${products.find((p) => p.id === c.productId)?.name ?? 'item'}`
      );
    }
    return [`• 1x ${product.name}`];
  };

  const buildShareImageFile = async (product: Product): Promise<File | null> => {
    const rawUrl =
      product.image?.trim() ||
      product.media?.find((item) => item.type === 'image' && item.url?.trim())?.url?.trim() ||
      '';
    if (!rawUrl) return null;

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(rawUrl, { signal: controller.signal });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) return null;
      const ext = blob.type.split('/')[1]?.split(';')[0]?.replace('jpeg', 'jpg') || 'jpg';
      const slug = (product.name || 'dindin')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'dindin';
      return new File([blob], `${slug}.${ext}`, { type: blob.type });
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  };

  const formatShareDescription = (raw?: string, max = 140): string => {
    const normalized = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!normalized) return '';
    if (normalized.length <= max) return normalized;
    const cut = normalized.slice(0, max - 1);
    const lastSpace = cut.lastIndexOf(' ');
    return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
  };

  const handleShare = async (product?: Product) => {
    const shareUrl = product
      ? `${window.location.origin}/?produto=${encodeURIComponent(product.id)}`
      : window.location.origin;
    const shareTitle = product
      ? `${product.name} — Dindins Gourmet | Sonho Realizado`
      : 'Dindins Gourmet | Sonho Realizado';

    const compactDesc = product ? formatShareDescription(product.description) : '';
    const itemLines = product ? formatProductPresentationLines(product) : [];
    const shareText = product
      ? [
          '🍨 Dindins Gourmet | Sonho Realizado',
          '',
          `✨ ${product.name}`,
          `💰 Valor: R$ ${product.price.toFixed(2).replace('.', ',')}`,
          '',
          '📦 O que vem:',
          ...itemLines,
          ...(compactDesc ? ['', `📝 ${compactDesc}`] : []),
          '',
          '👇 Peça o seu pelo site:',
        ].join('\n')
      : [
          '🍨 Dindins Gourmet | Sonho Realizado',
          '',
          'Sabores artesanais preparados com carinho!',
          '',
          '👇 Confira o cardápio completo e faça seu pedido:',
        ].join('\n');

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      if (product) {
        try {
          const imageFile = await buildShareImageFile(product);
          if (imageFile && typeof navigator.canShare === 'function' && navigator.canShare({ files: [imageFile] })) {
            await navigator.share({
              title: shareTitle,
              text: `${shareText}\n${shareUrl}`,
              files: [imageFile],
            });
            showStockNotice(product ? 'Sabor compartilhado!' : 'Loja compartilhada!');
            return;
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }

      try {
        await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
        showStockNotice(product ? 'Sabor compartilhado!' : 'Loja compartilhada!');
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    // Sem compartilhamento nativo: copia com fallback e sempre dá feedback.
    const textToCopy = `${shareText}\n${shareUrl}`;
    let copied = false;
    try {
      await navigator.clipboard.writeText(textToCopy);
      copied = true;
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = textToCopy;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        textarea.remove();
      } catch {
        copied = false;
      }
    }
    showStockNotice(
      copied
        ? product
          ? 'Detalhes e link do sabor copiados! Agora é só colar e compartilhar.'
          : 'Link da loja copiado! Agora é só colar e compartilhar.'
        : `Não foi possível copiar automaticamente. Compartilhe este link: ${shareUrl}`
    );
  };

  // Funções do Carrinho
  const addToCart = (product: Product) => {
    const check = checkCart(cartLinesWith(product.id, 1), products);
    if (check.ok === false) {
      showStockNotice(check.message);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((item) => item.product.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.product.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { product, quantity: 1 }];
    });
  };

  const updateQuantity = (productId: string, delta: number) => {
    if (delta > 0) {
      const check = checkCart(cartLinesWith(productId, delta), products);
      if (check.ok === false) {
        showStockNotice(check.message);
        return;
      }
    }
    setCart((prev) =>
      prev
        .map((item) =>
          item.product.id === productId ? { ...item, quantity: item.quantity + delta } : item
        )
        .filter((item) => item.quantity > 0)
    );
  };

  const getProductQty = (productId: string) => {
    return cart.find((item) => item.product.id === productId)?.quantity || 0;
  };

  // "+" no limite de estoque fica desabilitado visualmente (QA ao vivo).
  const canAddOne = (productId: string): boolean =>
    !productsLoading && checkCart(cartLinesWith(productId, 1), products).ok;

  const cartProblem = submittingOrder || productsLoading
    ? ({ ok: true } as const)
    : checkCart(
        cart.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
        products
      );
  const subtotal = cart.reduce((acc, item) => acc + item.product.price * item.quantity, 0);
  const totalItems = cart.reduce((acc, item) => acc + item.quantity, 0);
  const effectiveShippingFee = pickupMode ? 0 : deliveryFee;
  // F2: durante o recálculo a cotação antiga não é finalizável.
  const shippingPending = !pickupMode && (!cepCalculated || loadingCep);
  const computedCouponDiscount = useMemo(() => {
    if (!appliedCoupon) return 0;
    let raw = 0;
    if (appliedCoupon.type === 'percent') {
      raw = Math.round(subtotal * appliedCoupon.value) / 100;
    } else if (appliedCoupon.type === 'fixed') {
      raw = appliedCoupon.value;
    } else if (appliedCoupon.type === 'free_shipping') {
      raw = effectiveShippingFee;
    } else if (appliedCoupon.type === 'shipping_percent') {
      raw = Math.min(effectiveShippingFee, Math.round(effectiveShippingFee * appliedCoupon.value) / 100);
    } else if (appliedCoupon.type === 'shipping_fixed') {
      raw = Math.min(effectiveShippingFee, appliedCoupon.value);
    }
    const gross = subtotal + effectiveShippingFee;
    const minTotal = paymentMethod === 'cash' ? 0 : 1;
    return Math.min(Math.max(0, raw), Math.max(0, gross - minTotal));
  }, [appliedCoupon, subtotal, effectiveShippingFee, paymentMethod]);
  const total = Math.max(0, subtotal + effectiveShippingFee - computedCouponDiscount);

  const nowMinute = Math.floor(now / 60_000);
  const availableNightSlots = useMemo(
    () => getAvailableNightSlots(scheduledDate),
    // Revalida conforme o relógio anda: slot que passou some da lista (N14).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scheduledDate, nowMinute]
  );
  const fortalezaToday = getFortalezaTodayInfo().dateStr;
  const maxScheduleDate = addDaysToDateStr(fortalezaToday, 14);

  const clearFieldError = (field: string) =>
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });

  // Qualquer edição de CEP/número/endereço/modalidade invalida a cotação
  // anterior e descarta resposta em andamento (A11/A14).
  const invalidateQuote = () => {
    quoteRequestRef.current += 1;
    quoteAddressKeyRef.current = '';
    setCepCalculated(false);
    setShippingQuote(null);
    setDeliveryFee(0);
    setMapsRouteUrl('');
    setLoadingCep(false);
  };

  const currentAddressKey = (prof: CustomerProfile = profile) =>
    addressQuoteKey({
      cep: prof.cep,
      number: prof.number,
      street: prof.street,
      neighborhood: prof.neighborhood,
      city: prof.city,
    });

  // Aplica endereço vindo do CEP/servidor sem sobrescrever edição manual:
  // divergência vira sugestão com aviso e botão para aceitar (F3).
  const applyLookedUpAddress = (addr: { street: string; neighborhood: string; city: string }) => {
    const manual = manualAddressRef.current;
    const { next, differs } = mergeLookedUpAddress(profileRef.current, addr, manual);
    if (differs) setCepSuggestion(addr);
    setProfile((prev) => ({ ...prev, ...mergeLookedUpAddress(prev, addr, manual).next }));
    // Campo preenchido pelo CEP não continua marcado inválido (QA desktop).
    // Limpa pelo resultado do merge E pelo endereço retornado; a reconciliação
    // contra o perfil (visibleFieldErrors) é a garantia final.
    setFieldErrors((prev) => clearedAddressErrors(clearedAddressErrors(prev, next), addr));
  };

  // Consulta de CEP com aviso claro: inexistente orienta conferir/preencher
  // manualmente; falha de consulta também não deixa a pessoa no escuro.
  const lookupCepAndApply = async (digits: string) => {
    const result = await lookupAddressByCepDetailed(digits);
    if (profileRef.current.cep.replace(/\D/g, '') !== digits) return;
    if (result.status === 'ok') {
      applyLookedUpAddress(result.address);
    } else if (result.status === 'not_found') {
      setCepError(
        'CEP não encontrado. Confira os números ou preencha rua e bairro manualmente abaixo.'
      );
    } else {
      setCepError(
        'Não foi possível consultar o CEP agora. Você pode preencher rua e bairro manualmente abaixo.'
      );
    }
  };

  const handleSelectDeliveryMode = (mode: DeliveryMode) => {
    if (mode === 'scheduled' && scheduledUnavailable) return;
    if (mode === deliveryMode) return;
    setDeliveryMode(mode);
    setCepError('');
    setCheckoutError('');
    // F5: cotação válida do mesmo endereço é reusada (traz os dois preços);
    // só invalida se não há cotação ou o endereço mudou desde a cotação.
    const reusable =
      shippingQuote && quoteAddressKeyRef.current === currentAddressKey() ? shippingQuote : null;
    if (reusable) {
      quoteRequestRef.current += 1;
      setLoadingCep(false);
      setDeliveryFee(feeForMode(reusable, mode));
      setCepCalculated(mode !== 'pickup');
    } else if (mode === 'pickup' && shippingQuote) {
      // Mantém a cotação guardada para voltar à entrega sem recotar à toa,
      // mas ela só volta a valer se o endereço continuar o mesmo.
      quoteRequestRef.current += 1;
      setLoadingCep(false);
      setCepCalculated(false);
    } else {
      invalidateQuote();
    }
    if (mode === 'scheduled') {
      const slots = getAvailableNightSlots(scheduledDate);
      if (slots.length === 0) {
        const tomorrow = addDaysToDateStr(fortalezaToday, 1);
        setScheduledDate(tomorrow);
        setScheduledTime(NIGHT_DELIVERY_SLOTS[0]);
      } else if (!slots.includes(scheduledTime)) {
        setScheduledTime(slots[0]);
      }
    }
    if (
      mode === 'pickup' &&
      appliedCoupon &&
      (appliedCoupon.type === 'free_shipping' ||
        appliedCoupon.type === 'shipping_percent' ||
        appliedCoupon.type === 'shipping_fixed')
    ) {
      setAppliedCoupon(null);
      couponContextRef.current = '';
      setCouponError('Cupom de frete removido porque você selecionou retirada no local.');
    }
  };

  // Se a loja desligar a agendada com ela já selecionada, volta para a
  // Flash (reaproveitando a cotação do mesmo endereço) e avisa — nunca
  // conclui como agendada. O servidor também recusa, por segurança.
  useEffect(() => {
    if (scheduledUnavailable && deliveryMode === 'scheduled') {
      handleSelectDeliveryMode('flash');
      setCheckoutError(
        'A entrega agendada está indisponível no momento. Escolha a Entrega Flash ou a retirada no local.'
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduledUnavailable, deliveryMode]);

  // Cálculo de Frete (exige número da casa/apto antes de calcular distância no mapa)
  const handleCalculateCep = async () => {
    if (pickupMode || loadingCep) return;
    setCepError('');
    const cleanCep = profile.cep.replace(/\D/g, '');
    const errors: Record<string, string> = {};
    if (cleanCep.length !== 8) errors.cep = 'CEP inválido. Digite os 8 números.';
    if (!profile.number.trim()) errors.number = 'Informe o número da casa ou apartamento.';
    if (!profile.street.trim()) errors.street = 'Informe a rua (confira o CEP ou digite).';
    if (!profile.neighborhood.trim()) errors.neighborhood = 'Informe o bairro.';
    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, ...errors }));
      setCepError('Confira os campos do endereço destacados.');
      invalidateQuote();
      return;
    }
    const mode = deliveryMode === 'scheduled' ? 'scheduled' : 'flash';
    const snapshot = currentAddressKey();
    const previousQuote = shippingQuote;
    const previousKey = quoteAddressKeyRef.current;
    const token = ++quoteRequestRef.current;
    // F2: enquanto recalcula, a cotação antiga não finaliza o pedido.
    setCepCalculated(false);
    setLoadingCep(true);
    try {
      const result = await calculateShippingByCep({
        cep: profile.cep,
        number: profile.number,
        deliveryMode: mode,
        street: profile.street,
        neighborhood: profile.neighborhood,
        city: profile.city,
      });
      // Resposta velha (endereço mudou no meio): descarta (A14). Trocar de
      // modalidade no meio não invalida: a cotação traz os dois preços.
      if (token !== quoteRequestRef.current || currentAddressKey(profileRef.current) !== snapshot) {
        return;
      }
      const manual = manualAddressRef.current;
      const current = profileRef.current;
      const merged = {
        street: manual.street && current.street ? current.street : result.street || current.street,
        neighborhood:
          manual.neighborhood && current.neighborhood
            ? current.neighborhood
            : result.neighborhood || current.neighborhood,
        city: manual.city && current.city ? current.city : result.city || current.city,
      };
      applyLookedUpAddress(result);
      setProfile((prev) => ({ ...prev, distanceKm: result.distanceKm }));
      setShippingQuote(result);
      quoteAddressKeyRef.current = addressQuoteKey({
        cep: current.cep,
        number: current.number,
        ...merged,
      });
      setDeliveryFee(feeForMode(result, deliveryModeRef.current));
      setMapsRouteUrl(result.mapsUrl || '');
      setCepCalculated(deliveryModeRef.current !== 'pickup');
    } catch (err: any) {
      if (token !== quoteRequestRef.current) return;
      if (previousQuote && previousKey === snapshot) {
        // Recálculo do mesmo endereço falhou: cotação anterior continua válida.
        setShippingQuote(previousQuote);
        quoteAddressKeyRef.current = previousKey;
        setDeliveryFee(feeForMode(previousQuote, deliveryModeRef.current));
        setCepCalculated(deliveryModeRef.current !== 'pickup');
        setCepError('Não foi possível recalcular agora; mantivemos a cotação anterior deste endereço.');
      } else {
        setCepError(err.message || 'Erro ao calcular frete.');
        setCepCalculated(false);
        setShippingQuote(null);
        quoteAddressKeyRef.current = '';
        setDeliveryFee(0);
        setMapsRouteUrl('');
      }
    } finally {
      if (token === quoteRequestRef.current) setLoadingCep(false);
    }
  };

  const couponContextKey = () =>
    [
      subtotal.toFixed(2),
      effectiveShippingFee.toFixed(2),
      deliveryMode,
      whatsappDigits(profile.whatsapp),
      paymentMethod,
      cepCalculated ? 'calc' : 'pending',
    ].join('|');

  const handleApplyCoupon = async () => {
    const code = normalizeCouponCode(couponInput);
    setCouponError('');
    if (!code) {
      setCouponError('Digite o código do cupom.');
      return;
    }
    if (validatingCoupon) return;
    setValidatingCoupon(true);
    try {
      const validated = await validateCouponOnServer({
        code,
        subtotal,
        deliveryFee: effectiveShippingFee,
        paymentMethod,
        whatsapp: profile.whatsapp,
      });
      setAppliedCoupon(validated);
      setCouponInput(validated.code);
      couponContextRef.current = couponContextKey();
      showStockNotice(`Cupom ${validated.code} aplicado!`);
    } catch (err) {
      setAppliedCoupon(null);
      couponContextRef.current = '';
      setCouponError(err instanceof Error ? err.message : 'Cupom inválido.');
    } finally {
      setValidatingCoupon(false);
    }
  };

  // Cupom revalida quando subtotal, modalidade, frete ou WhatsApp mudam.
  useEffect(() => {
    if (!appliedCoupon || submittingOrder || cart.length === 0) return;
    const context = couponContextKey();
    if (!couponContextRef.current) {
      couponContextRef.current = context;
      return;
    }
    if (context === couponContextRef.current) return;
    const isShippingCoupon =
      appliedCoupon.type === 'free_shipping' ||
      appliedCoupon.type === 'shipping_percent' ||
      appliedCoupon.type === 'shipping_fixed';
    // Cupom de frete espera a nova cotação; revalida assim que ela chegar.
    if (isShippingCoupon && shippingPending) return;
    const digits = whatsappDigits(profile.whatsapp);
    if (digits.length > 0 && digits.length < 11) return; // WhatsApp ainda sendo digitado
    const token = ++couponTokenRef.current;
    const timer = window.setTimeout(() => {
      void validateCouponOnServer({
        code: appliedCoupon.code,
        subtotal,
        deliveryFee: effectiveShippingFee,
        paymentMethod,
        whatsapp: profile.whatsapp,
      })
        .then((validated) => {
          if (token !== couponTokenRef.current) return;
          couponContextRef.current = context;
          setAppliedCoupon(validated);
        })
        .catch((err) => {
          if (token !== couponTokenRef.current) return;
          couponContextRef.current = '';
          setAppliedCoupon(null);
          setCouponError(
            err instanceof Error
              ? `Cupom removido: ${err.message}`
              : 'Cupom removido porque não vale mais para este pedido.'
          );
        });
    }, 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedCoupon, subtotal, effectiveShippingFee, deliveryMode, profile.whatsapp, paymentMethod, cepCalculated]);

  const handleReorder = (order: Order) => {
    if (
      cart.length > 0 &&
      !window.confirm('Pedir novamente substitui os itens atuais do carrinho. Continuar?')
    ) {
      return;
    }
    const nextCart: CartItem[] = [];
    const unavailableNames: string[] = [];
    for (const line of order.items || []) {
      const currentProduct = products.find((prod) => prod.id === line.product?.id);
      if (!currentProduct || !currentProduct.available) {
        unavailableNames.push(line.product?.name || 'Item');
        continue;
      }
      // Adiciona unidade a unidade conferindo o estoque real (inclusive
      // componentes de combo), sem passar do disponível.
      let added = 0;
      const wanted = Math.max(1, Math.floor(line.quantity) || 1);
      while (added < wanted) {
        const trial = nextCart.map((i) => ({ productId: i.product.id, quantity: i.quantity }));
        const idx = trial.findIndex((i) => i.productId === currentProduct.id);
        if (idx >= 0) trial[idx] = { ...trial[idx], quantity: trial[idx].quantity + 1 };
        else trial.push({ productId: currentProduct.id, quantity: 1 });
        if (!checkCart(trial, products).ok) break;
        const existing = nextCart.find((i) => i.product.id === currentProduct.id);
        if (existing) existing.quantity += 1;
        else nextCart.push({ product: currentProduct, quantity: 1 });
        added += 1;
      }
      if (added === 0) unavailableNames.push(currentProduct.name);
      else if (added < wanted) unavailableNames.push(`${currentProduct.name} (máx. ${added})`);
    }
    if (nextCart.length === 0) {
      showStockNotice('Os sabores deste pedido estão esgotados no momento.');
      return;
    }
    setCart(nextCart);
    setActiveTab('cart');
    if (unavailableNames.length > 0) {
      showStockNotice(`Alguns itens ajustados/indisponíveis: ${unavailableNames.join(', ')}`);
    } else {
      showStockNotice('Itens adicionados ao seu carrinho!');
    }
  };

  // Fecha um pedido já criado no servidor: limpa pendência/carrinho/cupom e
  // segue para o pagamento ou para a aba de pedidos.
  const finishPlacedOrder = (order: Order) => {
    writePendingAttempt(null);
    setPendingConflict('');
    if (order.checkoutUrl) {
      // Snapshot de sessão: voltar da InfinitePay sem pagar preserva o
      // carrinho (N14); pagando, o retorno limpa o snapshot.
      try {
        sessionStorage.setItem(CART_SNAPSHOT_KEY, JSON.stringify(cart));
      } catch {
        // ignore
      }
    }
    setCart([]);
    setAppliedCoupon(null);
    setCouponInput('');
    couponContextRef.current = '';
    setChangeFor('');
    setTotalDivergence(null);
    if (order.checkoutUrl) {
      window.location.href = order.checkoutUrl;
      return;
    }
    setActiveTab('orders');
  };

  // F1: Enter em campo de texto nunca finaliza — só o botão Finalizar.
  // Enter no cupom aplica o cupom; Enter no CEP busca o endereço.
  const handleCheckoutKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
    if (target.tagName !== 'INPUT') return;
    e.preventDefault();
    if (target.id === 'checkout-coupon') {
      void handleApplyCoupon();
    } else if (target.id === 'checkout-cep') {
      const digits = profile.cep.replace(/\D/g, '');
      if (digits.length === 8) {
        void lookupCepAndApply(digits);
      } else {
        setFieldErrors((prev) => ({ ...prev, cep: 'CEP inválido. Digite os 8 números.' }));
      }
    }
  };

  // Finalizar Pedido (Dinheiro direto | Pix/Cartão via InfinitePay — 3 botões separados)
  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setCheckoutError('');
    setPendingConflict('');

    if (!storeSettings.open) {
      setCheckoutError(storeSettings.closedMessage || 'A loja está fechada no momento.');
      return;
    }
    if (productsLoading) {
      setCheckoutError('Aguarde o cardápio carregar para finalizar.');
      return;
    }
    if (loadingCep) {
      setCheckoutError('Aguarde o cálculo do frete terminar para finalizar.');
      return;
    }

    const errors: Record<string, string> = {};
    if (profile.name.trim().length < 3) errors.name = 'Informe seu nome.';
    if (!isValidWhatsappBR(profile.whatsapp)) {
      errors.whatsapp = 'WhatsApp inválido: informe DDD + 9 dígitos (ex.: (83) 99999-9999).';
    }
    if (!pickupMode) {
      if (profile.cep.replace(/\D/g, '').length !== 8) errors.cep = 'CEP inválido. Digite os 8 números.';
      if (!profile.number.trim()) errors.number = 'Informe o número da casa ou apartamento.';
      if (!profile.street.trim()) errors.street = 'Informe a rua.';
      if (!profile.neighborhood.trim()) errors.neighborhood = 'Informe o bairro.';
      if (!profile.city.trim()) errors.city = 'Informe a cidade.';
    }
    let changeForValue: number | null = null;
    if (paymentMethod === 'cash' && changeFor.trim()) {
      changeForValue = parseMoneyBR(changeFor);
      if (changeForValue === null) {
        errors.changeFor = 'Valor de troco inválido. Use só números (ex.: 50,00).';
      } else {
        // Troco valida contra o TOTAL com frete, não o subtotal.
        const changeError = validateChangeFor(changeForValue, total, shippingPending, formatBRL);
        if (changeError) errors.changeFor = changeError;
      }
    }
    setFieldErrors(errors);
    const firstErrorField = Object.keys(errors)[0];
    if (firstErrorField) {
      setCheckoutError('Confira os campos destacados acima.');
      window.setTimeout(() => {
        const el = document.getElementById(`checkout-${firstErrorField}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus({ preventScroll: true });
      }, 50);
      return;
    }

    if (!pickupMode && !cepCalculated) {
      setCheckoutError(
        'Calcule o frete (CEP + número) para ver o total final, ou selecione "Retirada".'
      );
      return;
    }

    if (deliveryMode === 'scheduled' && scheduledUnavailable) {
      setCheckoutError(
        'A entrega agendada está indisponível no momento. Escolha a Entrega Flash ou a retirada no local, ou fale com a loja.'
      );
      return;
    }
    if (deliveryMode === 'scheduled') {
      // Revalida com o relógio atual: slot que passou é recusado (N14).
      const freshSlots = getAvailableNightSlots(scheduledDate);
      if (!scheduledDate || !freshSlots.includes(scheduledTime)) {
        setCheckoutError(
          'Esse horário de entrega já passou ou não está mais disponível. Escolha outro dia/horário noturno (a partir das 19:00) acima.'
        );
        return;
      }
    }

    if (cartProblem.ok === false) {
      setCheckoutError(cartProblem.message);
      return;
    }
    if (!firebaseReady) {
      setCheckoutError('Loja indisponível no momento. Tente novamente em instantes.');
      return;
    }

    const displayedTotal = total;
    // Payload montado pela função pura compartilhada com os testes de
    // contrato (src/services/checkoutPayload.ts) — nunca montar à mão aqui.
    const payloadWithoutId = buildCheckoutPayload({
      profile,
      deliveryMode,
      scheduledDate,
      scheduledTime,
      items: cart.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
      deliveryFee,
      distanceKm: shippingQuote?.distanceKm ?? profile.distanceKm,
      paymentMethod,
      changeFor:
        paymentMethod === 'cash' && changeForValue !== null
          ? formatBRL(changeForValue)
          : undefined,
      couponCode: appliedCoupon?.code,
    });
    const customerData = payloadWithoutId.customer;

    // D3: orderId pendente + hash do payload persistidos até concluir.
    // Retry com mesmo payload reusa o ID (replay idempotente no servidor);
    // payload diferente com tentativa sem confirmação não duplica em silêncio.
    const hash = hashPayload(payloadWithoutId);
    const pending = readPendingAttempt();
    if (pending?.placedOrder) {
      setTotalDivergence({
        order: pending.placedOrder,
        displayedTotal: pending.displayedTotal ?? displayedTotal,
      });
      return;
    }
    const resolved = resolveAttemptOrderId(pending, hash, newOrderId);
    if (resolved.conflict) {
      setPendingConflict(
        `Há uma tentativa anterior (${resolved.orderId}) sem confirmação e o pedido mudou desde então. Confira em Pedidos antes de tentar de novo: se o pedido já estiver lá, não finalize outra vez.`
      );
      setCheckoutError('Confira a tentativa anterior em Pedidos antes de finalizar.');
      return;
    }
    const orderId = resolved.orderId;
    writePendingAttempt({ orderId, hash, createdAt: pending?.createdAt ?? Date.now() });

    submittingRef.current = true;
    setSubmittingOrder(true);
    try {
      // Sessão essencial para concluir o pedido (cookie assinado no servidor).
      await resolveDeviceSession(saveAllowed);

      let placed: Order | null = null;
      let attemptOrderId = orderId;
      for (let attempt = 0; attempt < 2 && !placed; attempt++) {
        try {
          placed = await placeOrderOnServer({
            orderId: attemptOrderId,
            idempotencyKey: `${attemptOrderId}-${hash}`,
            ...payloadWithoutId,
          });
        } catch (err) {
          if (err instanceof OrderError && err.code === 'id_conflict' && attempt === 0) {
            attemptOrderId = newOrderId();
            writePendingAttempt({ orderId: attemptOrderId, hash, createdAt: Date.now() });
            continue;
          }
          throw err;
        }
      }
      if (!placed) throw new Error('Não foi possível registrar o pedido. Tente novamente.');
      const newOrder: Order = placed;
      setHasOrderSession(true);

      if (consent === 'accepted') {
        void syncDeviceSessionProfile(customerData, true);
      }

      if (newOrder.status === 'Pedido Recebido') void notifyOrder(newOrder.id);
      setGuestOrders((prev) => mergeOrders([newOrder], prev));

      if (Number.isFinite(newOrder.total) && Math.abs(newOrder.total - displayedTotal) > 0.01) {
        writePendingAttempt({
          orderId: newOrder.id,
          hash,
          createdAt: Date.now(),
          // Snapshot sem dados pessoais: pendência não guarda perfil (S1).
          placedOrder: { ...newOrder, customer: normalizeProfile(null) },
          displayedTotal,
        });
        setDivergenceError('');
        setTotalDivergence({ order: newOrder, displayedTotal });
        return;
      }

      finishPlacedOrder(newOrder);
    } catch (err) {
      const orderErr = err instanceof OrderError ? err : null;
      if (orderErr && !orderErr.uncertain && orderErr.code !== 'id_conflict') {
        writePendingAttempt(null);
      }
      setCheckoutError(
        err instanceof Error
          ? err.message
          : 'Não foi possível finalizar o pedido. Tente novamente.'
      );
    } finally {
      submittingRef.current = false;
      setSubmittingOrder(false);
    }
  };

  // Encomenda de festa/evento: cria no servidor sem debitar estoque; só
  // Pix ou cartão, segue para o link InfinitePay do devido agora (50%/100%).
  const handleSubmitEncomenda = async (payloadWithoutId: Record<string, unknown>) => {
    if (encomendaSubmittingRef.current) {
      throw new Error('A encomenda já está sendo enviada. Aguarde um instante.');
    }
    if (!firebaseReady) throw new Error('Loja indisponível no momento. Tente novamente em instantes.');
    // Tentativa pendente + idempotência iguais ao checkout normal: retry
    // após erro incerto reusa orderId/chave e o servidor devolve a mesma
    // encomenda, sem duplicar. Payload mudou com tentativa sem confirmação
    // não duplica em silêncio: pede conferência em Meus Pedidos.
    const hash = hashPayload(payloadWithoutId);
    const pending = readPendingAttempt(PENDING_ENCOMENDA_KEY);
    const resolved = resolveAttemptOrderId(pending, hash, newOrderId);
    if (resolved.conflict) {
      throw new Error(
        `Há uma tentativa anterior (${resolved.orderId}) sem confirmação e a encomenda mudou desde então. Confira em Meus Pedidos antes de tentar de novo: se ela já estiver lá, não envie outra vez.`
      );
    }
    writePendingAttempt(
      { orderId: resolved.orderId, hash, createdAt: pending?.createdAt ?? Date.now() },
      PENDING_ENCOMENDA_KEY
    );
    encomendaSubmittingRef.current = true;
    try {
      await resolveDeviceSession(saveAllowed);
      let placed: Order | null = null;
      let attemptOrderId = resolved.orderId;
      for (let attempt = 0; attempt < 2 && !placed; attempt++) {
        try {
          placed = await placeEncomendaOnServer({
            orderId: attemptOrderId,
            idempotencyKey: `${attemptOrderId}-${hash}`,
            ...payloadWithoutId,
          });
        } catch (err) {
          if (err instanceof OrderError && err.code === 'id_conflict' && attempt === 0) {
            attemptOrderId = newOrderId();
            writePendingAttempt(
              { orderId: attemptOrderId, hash, createdAt: Date.now() },
              PENDING_ENCOMENDA_KEY
            );
            continue;
          }
          throw err;
        }
      }
      if (!placed) throw new Error('Não foi possível registrar a encomenda. Tente novamente.');
      writePendingAttempt(null, PENDING_ENCOMENDA_KEY);
      setHasOrderSession(true);
      setGuestOrders((prev) => mergeOrders([placed as Order], prev));
      setIsEncomendaOpen(false);
      if (placed.checkoutUrl) {
        window.location.href = placed.checkoutUrl;
        return;
      }
      setActiveTab('orders');
    } catch (err) {
      // Erro definitivo (validação/loja fechada) libera a tentativa; erro
      // incerto mantém orderId/chave para o reenvio idempotente.
      const orderErr = err instanceof OrderError ? err : null;
      if (orderErr && !orderErr.uncertain && orderErr.code !== 'id_conflict') {
        writePendingAttempt(null, PENDING_ENCOMENDA_KEY);
      }
      throw err;
    } finally {
      encomendaSubmittingRef.current = false;
    }
  };

  // Cancelar pedido aguardando pagamento (devolve os itens ao estoque).
  // A posse é provada pelo cookie de sessão no servidor.
  const handleCancelOrder = async (order: Order) => {
    if (cancellingOrderId) return;
    if (!window.confirm(`Deseja cancelar o pedido ${order.id}? Você poderá fazer um novo em seguida.`)) {
      return;
    }
    setCancellingOrderId(order.id);
    try {
      await cancelOrderOnServer(order.id, 'cancel');
      setGuestOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, status: 'Cancelado' } : o))
      );
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Não foi possível cancelar o pedido.');
    } finally {
      setCancellingOrderId('');
    }
  };

  // "Recebi meu pedido": confirmação simples + servidor confere dono/estado.
  // Erro aparece na tela (nada de falha silenciosa); sucesso vira Entregue
  // na lista e o convite para avaliar aparece nos finalizados.
  const handleConfirmReceived = async (order: Order) => {
    if (confirmingReceivedId) return;
    if (!window.confirm(`Você já recebeu o pedido ${order.id}? Ele será marcado como entregue.`)) {
      return;
    }
    setConfirmingReceivedId(order.id);
    try {
      await confirmOrderReceivedOnServer(order.id);
      setGuestOrders((prev) =>
        prev.map((o) =>
          o.id === order.id
            ? { ...o, status: 'Entregue' as OrderStatus, deliveredBy: 'customer' as const }
            : o
        )
      );
    } catch (err) {
      window.alert(
        err instanceof Error ? err.message : 'Não foi possível confirmar o recebimento.'
      );
    } finally {
      setConfirmingReceivedId('');
    }
  };

  const updateOrderStatus = async (
    orderId: string,
    newStatus: OrderStatus,
    trackingUrl?: string
  ) => {
    // Falha aqui NUNCA é silenciosa: mostra o erro no painel e relança para
    // quem chamou (modal de confirmação/pop-up do link) não fechar fingindo
    // sucesso. Era assim que o cancelamento "confirmava" e nada acontecia.
    const fail = (message: string): never => {
      setAdminMessage(message);
      throw new Error(message);
    };
    const current = [...allOrders, ...guestOrders].find((o) => o.id === orderId);
    if (!current) {
      return fail('Pedido não encontrado na lista. Atualize o painel e tente de novo.');
    }
    if (current.status === newStatus) return;
    // N7: só transições válidas (nada de Entregue -> Saiu ou não pago -> Entregue).
    if (!isValidTransition(current, newStatus)) {
      fail(
        `Transição inválida: pedido em "${current.status}" não pode ir para "${newStatus}".`
      );
    }
    // Entrega flash saindo pra entrega: pop-up obrigatório do link de
    // acompanhamento (Uber/99). Sem link válido, o status não muda — o
    // servidor confere de novo em /api/order-status.
    if (requiresTrackingLink(current, newStatus) && trackingUrl === undefined) {
      setTrackingLinkInput(current.deliveryTrackingUrl || '');
      setTrackingLinkError('');
      setTrackingLinkDialog({ orderId, mode: 'dispatch' });
      return;
    }
    // Cancelar: a confirmação é o modal do painel (AdminPanel), que já
    // avisa do reembolso quando o pedido está pago (D4). NÃO pedir um
    // segundo window.confirm aqui: no navegador do dono ele não aparece e
    // retorna falso em silêncio — o modal fechava e o pedido continuava
    // "Aguardando confirmação", sem erro nenhum (2026-12-21).

    const prevAll = allOrders;
    const prevGuest = guestOrders;
    const applyStatus = (status: OrderStatus, link?: string) => {
      const patch = (o: Order): Order => {
        if (o.id !== orderId) return o;
        const next: Order = {
          ...o,
          status,
          ...(link ? { deliveryTrackingUrl: link } : {}),
        };
        // Espelho local do servidor: Entregue quita o saldo da encomenda.
        if (o.kind === 'encomenda' && o.encomenda) {
          if (status === 'Entregue') {
            next.encomenda = {
              ...o.encomenda,
              paidCents: o.encomenda.totalCents,
              balanceCents: 0,
            };
            next.cashConfirmationPending = false;
          }
        }
        return next;
      };
      setAllOrders((prev) => prev.map(patch));
      setGuestOrders((prev) => prev.map(patch));
    };

    try {
      if (newStatus === 'Cancelado' && firebaseReady) {
        // Cancelar passa pelo servidor: devolve itens/cupom e marca reembolso.
        await cancelOrderOnServer(orderId, 'admin');
        applyStatus('Cancelado');
        setAdminMessage(
          isPaidOrder(current)
            ? 'Pedido pago cancelado. Confira o reembolso pendente no filtro "Precisa de atenção".'
            : 'Pedido cancelado e itens devolvidos ao estoque.'
        );
      } else if (firebaseReady) {
        // Status pelo servidor (admin autenticado): garante a regra do link
        // da flash e as transições válidas mesmo com painel desatualizado.
        const result = await updateOrderStatusOnServer(orderId, newStatus, trackingUrl);
        applyStatus(newStatus, result.deliveryTrackingUrl);
        setAdminMessage(
          requiresTrackingLink(current, newStatus)
            ? `Pedido ${orderId}: saiu pra entrega com link de acompanhamento para o cliente.`
            : `Pedido ${orderId}: status atualizado para "${newStatus}".`
        );
      } else {
        applyStatus(newStatus, trackingUrl);
        setAdminMessage(`Pedido ${orderId}: status atualizado para "${newStatus}".`);
      }
    } catch (err) {
      // Rollback visual + erro mostrado (nada de catch vazio); push não sai.
      // Relança: o modal/pop-up que chamou fica aberto com o erro, em vez
      // de fechar como se tivesse dado certo.
      setAllOrders(prevAll);
      setGuestOrders(prevGuest);
      fail(
        err instanceof Error
          ? `Não foi possível atualizar o pedido: ${err.message}`
          : 'Não foi possível atualizar o pedido. Tente novamente.'
      );
    }
    // Push ao cliente só depois da escrita confirmada (N7).
    void sendPushStatusUpdate(orderId, newStatus);
  };

  // Corrigir o link de acompanhamento já salvo (colou errado): reabre o
  // mesmo pop-up, sem mudar o status do pedido.
  const openEditTrackingLink = (order: Order) => {
    setTrackingLinkInput(order.deliveryTrackingUrl || '');
    setTrackingLinkError('');
    setTrackingLinkDialog({ orderId: order.id, mode: 'edit' });
  };

  const confirmTrackingLink = async () => {
    if (!trackingLinkDialog || savingTrackingLink) return;
    const validated = validateTrackingUrl(trackingLinkInput);
    if (!validated.ok) {
      // Erro claro dentro do pop-up, sem fechar nem travar o painel.
      setTrackingLinkError(validated.error);
      return;
    }
    const { orderId, mode } = trackingLinkDialog;
    setSavingTrackingLink(true);
    setTrackingLinkError('');
    try {
      if (mode === 'dispatch') {
        await updateOrderStatus(orderId, 'Saiu para Entrega', validated.url);
      } else if (firebaseReady) {
        const result = await updateOrderStatusOnServer(
          orderId,
          'Saiu para Entrega',
          validated.url
        );
        const patch = (o: Order): Order =>
          o.id === orderId
            ? { ...o, deliveryTrackingUrl: result.deliveryTrackingUrl || validated.url }
            : o;
        setAllOrders((prev) => prev.map(patch));
        setGuestOrders((prev) => prev.map(patch));
        setAdminMessage(`Link de acompanhamento do pedido ${orderId} atualizado.`);
      }
      setTrackingLinkDialog(null);
      setTrackingLinkInput('');
    } catch (err) {
      setTrackingLinkError(
        err instanceof Error ? err.message : 'Não foi possível salvar o link. Tente novamente.'
      );
    } finally {
      setSavingTrackingLink(false);
    }
  };

  useEffect(() => {
    if (!selectedProductId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedProductId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedProductId]);

  // Escape fecha modais simples (N14); divergência exige decisão explícita.
  useEffect(() => {
    if (!showIosInstallHelp && !updateAvailable) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setShowIosInstallHelp(false);
      setUpdateDismissed(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showIosInstallHelp, updateAvailable]);

  const filteredProducts = useMemo(() => {
    return products
      .filter((p) => {
        if (!p.available) return false;
        if (!matchesSearch(searchQuery, p.name, p.description, p.category)) return false;
        if (shopFilter === 'available') return unitsAvailable(p, products) > 0;
        if (shopFilter === 'Combos') return isCombo(p) || p.category === 'Combos';
        if (shopFilter === 'Gourmet') return !isCombo(p) && p.category !== 'Combos';
        return true;
      })
      .sort((a, b) => {
        const aInStock = unitsAvailable(a, products) > 0 ? 0 : 1;
        const bInStock = unitsAvailable(b, products) > 0 ? 0 : 1;
        return aInStock - bInStock;
      });
  }, [products, searchQuery, shopFilter]);

  // Confirmar a busca (Enter/botão pesquisar do teclado) direciona ao
  // resultado: fecha o teclado e rola até o primeiro card encontrado,
  // destacando-o. Sem resultado, rola até a mensagem de não encontrado.
  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const first = filteredProducts[0];
    window.setTimeout(() => {
      if (first) {
        setSearchHighlightId(first.id);
        document
          .getElementById(`produto-card-${first.id}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        window.setTimeout(() => setSearchHighlightId(null), 2500);
      } else {
        document
          .getElementById('busca-sem-resultado')
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  };

  const selectedProduct = selectedProductId
    ? products.find((p) => p.id === selectedProductId) ?? null
    : null;

  const ordersToShowInAdmin = firebaseReady ? allOrders : guestOrders;
  const activeGuestOrders = guestOrders.filter((o) => !isFinalGuestOrder(o));
  const finishedGuestOrders = useMemo(
    () => guestOrders.filter((o) => isFinalGuestOrder(o)),
    [guestOrders]
  );
  const pendingReviewOrders = useMemo(
    () =>
      finishedGuestOrders.filter(
        (o) =>
          o.status === 'Entregue' &&
          o.reviewed !== true &&
          // Encomenda/mini não entra no lembrete de avaliação de sabor.
          o.kind !== 'encomenda' &&
          !o.items.some((i) => i.product.id.startsWith('mini-'))
      ),
    [finishedGuestOrders]
  );

  const openReviewsCenter = (orderId?: string | null, preferredTab?: 'list' | 'rate') => {
    setReviewTargetOrderId(orderId ?? null);
    setReviewInitialTab(preferredTab);
    setReviewReminderToast('');
    setIsReviewsOpen(true);
  };

  const handleOrderReviewed = (orderId: string, review: ProductReview) => {
    setGuestOrders((prev) =>
      prev.map((o) => (o.id === orderId ? { ...o, reviewed: true, reviewedAt: Date.now() } : o))
    );
    setAllOrders((prev) =>
      prev.map((o) => (o.id === orderId ? { ...o, reviewed: true, reviewedAt: Date.now() } : o))
    );
    setPublicReviewsSummary((prev) => {
      const nextCount = prev.count + 1;
      const nextAvg = Number(
        ((prev.avg * prev.count + review.rating) / nextCount).toFixed(1)
      );
      return { count: nextCount, avg: nextAvg };
    });
    setReviewReminderToast('');
  };

  const pendingReviewOrdersRef = useRef<Order[]>(pendingReviewOrders);
  useEffect(() => {
    pendingReviewOrdersRef.current = pendingReviewOrders;
  }, [pendingReviewOrders]);

  // Lembretes aleatórios e insistentes dentro do app enquanto houver pedido entregue não avaliado
  useEffect(() => {
    if (pendingReviewOrders.length === 0 || isReviewsOpen) {
      return;
    }

    const REMINDER_LINES = [
      (flavor: string) => `Já provou seu ${flavor}? Toque aqui para deixar suas 5 estrelas ⭐`,
      (flavor: string) => `Ei! Ainda estamos esperando sua avaliação de ${flavor} 🍨⭐`,
      (flavor: string) => `Que nota de 1 a 5 estrelas você dá para ${flavor}? Avalie agora!`,
      (flavor: string) => `Não esqueça de avaliar ${flavor}! Seu comentário ajuda outros clientes ⭐`,
      (flavor: string) => `Conta pra gente o que achou de ${flavor}! Leva só 10 segundos ⭐`,
    ];

    let cancelled = false;
    let hideTimer: number | undefined;
    let nextTimer: number | undefined;

    const triggerReminder = () => {
      const currentPending = pendingReviewOrdersRef.current;
      if (cancelled || currentPending.length === 0) return;
      const target = currentPending[Math.floor(Math.random() * currentPending.length)];
      const flavor =
        target.items.map((it) => it.product.name).slice(0, 2).join(' e ') || 'seus dindins';
      const msg = REMINDER_LINES[Math.floor(Math.random() * REMINDER_LINES.length)](flavor);
      setReviewReminderToast(msg);
      playNotificationSound(notifSound);

      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        notifEnabled &&
        'serviceWorker' in navigator
      ) {
        void navigator.serviceWorker.ready
          .then((reg) =>
            reg.showNotification('Avalie seu pedido! ⭐', {
              body: msg,
              lang: 'pt-BR',
              icon: '/icon-192.png',
              badge: '/favicon-32.png',
              tag: `review-local-${target.id}`,
              renotify: true,
              data: { url: `/?reviews=1&orderId=${encodeURIComponent(target.id)}` },
            } as NotificationOptions)
          )
          .catch(() => {});
      }

      hideTimer = window.setTimeout(() => {
        if (!cancelled) setReviewReminderToast('');
      }, 9000);

      const nextDelay = 30_000 + Math.floor(Math.random() * 45_000);
      nextTimer = window.setTimeout(triggerReminder, nextDelay);
    };

    const initialDelay = 12_000 + Math.floor(Math.random() * 18_000);
    nextTimer = window.setTimeout(triggerReminder, initialDelay);

    return () => {
      cancelled = true;
      if (nextTimer) window.clearTimeout(nextTimer);
      if (hideTimer) window.clearTimeout(hideTimer);
    };
  }, [pendingReviewOrders.length, isReviewsOpen, notifEnabled, notifSound]);

  const mergedStockLogs = useMemo(
    () => mergeStockLogsWithOrders(stockLogs, ordersToShowInAdmin),
    [stockLogs, ordersToShowInAdmin]
  );

  const showPushPromptBanner =
    !pushBannerDismissed && notifEnabled && (pushPermission === 'default' || (isIos && !isStandalone));

  const renderPushBanner = () => {
    if (!showPushPromptBanner) return null;
    const needsIosInstall = isIos && !isStandalone;
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-3xl p-3.5 flex items-center justify-between gap-3">
        <div className="text-xs text-rose-900">
          <p className="font-bold">Receber alertas do pedido no aparelho?</p>
          <p className="text-rose-700">
            {needsIosInstall
              ? 'No iPhone/iPad, instale o aplicativo na Tela de Início para ativar as notificações.'
              : 'Avisamos em tempo real quando seu pedido for confirmado e sair para entrega.'}
          </p>
        </div>
        <button
          type="button"
          disabled={enablingPush}
          onClick={needsIosInstall ? () => setShowIosInstallHelp(true) : () => void handleEnablePush('guest')}
          className="bg-rose-500 hover:bg-rose-600 disabled:opacity-50 text-white font-bold text-xs px-3.5 py-2 rounded-full shrink-0 flex items-center gap-1.5"
        >
          <Bell className="w-3.5 h-3.5" />
          <span>{needsIosInstall ? 'Como ativar' : enablingPush ? 'Ativando...' : 'Ativar'}</span>
        </button>
        <button
          type="button"
          onClick={() => setPushBannerDismissed(true)}
          aria-label="Fechar aviso de notificações"
          className="p-2 -m-1 rounded-full text-rose-400 hover:bg-rose-100 shrink-0 self-start"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  };

  return (
    <div className="safe-page bg-slate-50 text-slate-800">
      {/* Header Estilo Marketplace */}
      <header className="sticky top-0 z-30 safe-header bg-gradient-to-r from-rose-500 via-pink-500 to-orange-500 text-white shadow-md rounded-b-3xl">
        <div className="max-w-4xl lg:max-w-7xl mx-auto px-3 sm:px-4 lg:px-8 pt-3 sm:pt-4 lg:pt-6 pb-4 sm:pb-5 lg:pb-7">
          <div className="flex items-start justify-between gap-2.5 mb-3">
            <div
              onClick={() => { if (!adminEntry) setActiveTab('shop'); }}
              className="flex items-center gap-2 sm:gap-2.5 cursor-pointer min-w-0 flex-1 group"
            >
              <img
                src="/logo-sonho-realizado.png"
                alt="Sonho Realizado"
                width={63}
                height={48}
                className="h-10 sm:h-12 lg:h-16 w-auto shrink-0 drop-shadow-md transition-transform duration-300 group-hover:scale-105 group-active:scale-95"
              />
              <div className="min-w-0 flex-1">
                <h1 className="font-extrabold text-sm sm:text-lg lg:text-3xl leading-tight tracking-tight break-words">
                  <span className="sr-only"></span>Dindins Gourmet | Sonho Realizado
                </h1>
                <p className="text-[11px] sm:text-xs lg:text-sm text-pink-100 flex items-start gap-1 mt-0.5 leading-snug break-words">
                  <MapPin className="w-3 h-3 shrink-0 mt-0.5" />
                  <span className="min-w-0">Saída: Cond. Bosque Tropical, Muçumago, João Pessoa/PB</span>
                </p>
              </div>
            </div>

            <div className="flex flex-col items-end sm:items-center gap-1.5 shrink-0">
              <div className="grid grid-cols-2 sm:flex items-center gap-1.5 sm:gap-2">
                {/* Compartilhar loja */}
                <button
                  type="button"
                  onClick={() => void handleShare()}
                  className="bg-white/15 hover:bg-white/25 backdrop-blur-md p-2 rounded-full border border-white/20 hover:-translate-y-0.5 active:scale-90 transition-all duration-200"
                  aria-label="Compartilhar loja"
                  title="Compartilhar loja"
                >
                  <Share2 className="w-4 h-4" />
                </button>

                {adminEntry ? (
                  <button
                    type="button"
                    onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                    className="bg-white/15 hover:bg-white/25 backdrop-blur-md p-2 rounded-full border border-white/20 hover:-translate-y-0.5 active:scale-90 transition-all duration-200"
                    aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
                  >
                    {theme === 'dark' ? (
                      <Sun className="w-4 h-4 text-yellow-200" />
                    ) : (
                      <Moon className="w-4 h-4" />
                    )}
                  </button>
                ) : (
                  /* Menu do cliente (três tracinhos): abre a aba lateral de
                     configurações — tema, som, notificações e WhatsApp. */
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(true)}
                    aria-label="Abrir configurações"
                    aria-haspopup="dialog"
                    aria-expanded={drawerOpen}
                    className="bg-white/15 hover:bg-white/25 backdrop-blur-md p-2 rounded-full border border-white/20 hover:-translate-y-0.5 active:scale-90 transition-all duration-200"
                  >
                    <Menu className="w-4 h-4" />
                  </button>
                )}
              </div>

              {adminEntry && (
                <a
                  href="/"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Abrir a loja do cliente em nova aba"
                  className="bg-white/15 hover:bg-white/25 backdrop-blur-md border border-white/20 text-white font-bold text-[11px] sm:text-xs px-2.5 py-1 rounded-full flex items-center justify-center gap-1 whitespace-nowrap active:scale-95 transition-all duration-200"
                >
                  <Eye className="w-3.5 h-3.5 shrink-0" />
                  <span>Ver a vitrine</span>
                </a>
              )}

              {showInstallButton && (
                <button
                  type="button"
                  onClick={handleInstallApp}
                  className="bg-white text-rose-600 font-bold text-[11px] sm:text-xs px-2.5 py-1 rounded-full shadow-xs flex items-center justify-center gap-1 whitespace-nowrap hover:shadow-md active:scale-95 transition-all duration-200"
                  title="Instalar aplicativo no celular"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Instalar aplicativo</span>
                </button>
              )}
            </div>
          </div>

          {/* Barra de Busca Arredondada */}
          {activeTab === 'shop' && (
            <form className="relative animate-fade-in" onSubmit={handleSearchSubmit} role="search">
              <button
                type="submit"
                aria-label="Pesquisar"
                className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-slate-400 hover:text-slate-600 transition-colors z-10"
              >
                <Search className="w-4 h-4" />
              </button>
              <label htmlFor="shop-search" className="sr-only">
                Buscar sabor de dindin
              </label>
              <input
                id="shop-search"
                type="search"
                enterKeyHint="search"
                autoComplete="off"
                placeholder="Buscar sabor de dindin..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-white text-slate-800 placeholder-slate-400 pl-10 pr-10 py-2.5 lg:py-3.5 rounded-full text-sm lg:text-base shadow-inner focus:outline-none focus:ring-2 focus:ring-yellow-300 transition-shadow duration-200"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Limpar busca"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </form>
          )}
        </div>
      </header>

      {/* Conteúdo Principal */}
      <main
        ref={mainRef}
        onClickCapture={(e) => {
          if (Date.now() < suppressClickUntilRef.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        style={{
          touchAction: 'pan-y',
        }}
        className="max-w-4xl lg:max-w-7xl mx-auto px-3 sm:px-4 lg:px-8 pt-4 lg:pt-7"
      >
        {/* Trilha do slide entre as abas do cliente: durante o arrasto a
            página vizinha renderiza ao lado da atual (ver tabSlideStyle),
            recortada na largura da tela, sem tela em branco atrás. */}
        <div
          ref={swipeTrackRef}
          className="relative overflow-x-clip -mx-3 sm:-mx-4 lg:-mx-8 px-3 sm:px-4 lg:px-8"
        >
        {/* ABA 1: LOJA / CATÁLOGO (Sem abas de categorias) */}
  {
    (activeTab === 'shop' || swipeNeighbor === 'shop') && (
      <div
        key="tab-shop"
        aria-hidden={swipeNeighbor === 'shop' && activeTab !== 'shop'}
        style={tabSlideStyle('shop')}
        className={tabSlideClass('shop', 'space-y-4 sm:space-y-5')}
      >
        {settingsError && storeSettings.open && (
          <div className="bg-amber-50 border border-amber-200 rounded-3xl p-3.5 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800 leading-relaxed">
              Não conseguimos confirmar agora se a loja está aberta. Você pode montar o carrinho;
              se a loja estiver fechada, avisamos ao finalizar.
            </p>
          </div>
        )}

        {/* Banner Promocional Frete 1 km — segue o interruptor da agendada:
            desligada, nada de anunciar frete grátis da agendada. */}
        <div className="bg-gradient-to-r from-amber-100 to-orange-100 border border-orange-200 rounded-3xl p-3.5 sm:p-4 lg:p-7 flex items-center justify-between gap-3 lg:gap-8 shadow-sm hover:shadow-md transition-shadow duration-300">
          <div className="min-w-0 flex-1">
            <span className="inline-block bg-orange-500 text-white text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full mb-1">
              {deliveryBanner.badge}
            </span>
            <h2 className="font-bold text-slate-800 text-xs sm:text-base lg:text-2xl leading-snug break-words">
              {deliveryBanner.title}
            </h2>
            <p className="text-[11px] sm:text-xs lg:text-base text-slate-600 mt-0.5 lg:mt-1.5 leading-snug">
              {deliveryBanner.detail}
            </p>
          </div>
          <div
            className="relative w-14 h-12 sm:w-16 sm:h-13 lg:w-36 lg:h-28 shrink-0 overflow-hidden flex flex-col items-center justify-end"
            aria-hidden="true"
          >
            {/* Moto de entregador com bauzinho em movimento */}
            <svg
              viewBox="0 0 64 46"
              fill="none"
              className="w-12 h-9 sm:w-14 sm:h-10 lg:w-32 lg:h-24 text-orange-600 animate-moto-ride"
            >
              {/* Traços rápidos de vento atrás */}
              <line x1="2" y1="14" x2="10" y2="14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.5" />
              <line x1="4" y1="20" x2="11" y2="20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.35" />

              {/* Baú térmico de entregas */}
              <rect x="11" y="13" width="14" height="12" rx="3" fill="currentColor" />
              <path d="M14 17.5h8" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />

              {/* Entregador com capacete */}
              <circle cx="34" cy="9.5" r="4.8" fill="currentColor" />
              <path d="M35.5 8.2h3.2a1.5 1.5 0 0 1 0 3h-3.2" fill="#fff" opacity="0.9" />
              <path
                d="M27.5 23.5l3.5-8.5c.8-1.6 2.5-2.2 4.2-1.5l3 1.3 4.3 2.7"
                stroke="currentColor"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Chassi e guidão da moto */}
              <path
                d="M18 31h18l6-11h4M23 25h11l4 6M42 20l5 12"
                stroke="currentColor"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* Banco */}
              <path d="M24 23.5h8" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />

              {/* Rodas */}
              <circle cx="17.5" cy="33" r="6.5" stroke="currentColor" strokeWidth="3" fill="#fff7ed" />
              <circle cx="17.5" cy="33" r="2" fill="currentColor" />
              <circle cx="47.5" cy="33" r="6.5" stroke="currentColor" strokeWidth="3" fill="#fff7ed" />
              <circle cx="47.5" cy="33" r="2" fill="currentColor" />
            </svg>

            {/* Traços de estrada deslizando embaixo da moto */}
            <div className="relative w-full h-1.5 -mt-0.5 overflow-hidden">
              <span className="absolute top-0 left-1/2 w-4 h-0.5 rounded-full bg-orange-500/80 animate-road-dash-1" />
              <span className="absolute top-1 left-1/2 w-3 h-0.5 rounded-full bg-orange-400/70 animate-road-dash-2" />
              <span className="absolute top-0 left-1/2 w-5 h-0.5 rounded-full bg-orange-500/60 animate-road-dash-3" />
            </div>
          </div>
        </div>

        {/* Encomenda para festa/evento: botão grande + card de serviço */}
        <button
          type="button"
          onClick={() => setIsEncomendaOpen(true)}
          className="w-full text-left rounded-3xl bg-gradient-to-r from-indigo-950 via-fuchsia-900 to-rose-600 text-white p-4 sm:p-5 lg:p-7 shadow-lg shadow-fuchsia-200 dark:shadow-none hover:shadow-xl active:scale-[0.99] transition-all"
        >
          <span className="inline-block bg-white/15 text-[10px] font-bold uppercase tracking-wide px-2.5 py-0.5 rounded-full">
            🎉 Serviços / Encomendas
          </span>
          <span className="block font-extrabold text-lg sm:text-2xl lg:text-3xl leading-tight mt-2">
            Quero Encomendar para Festa ou Evento
          </span>
          <span className="block text-xs sm:text-sm text-white/85 mt-1 leading-snug">
            Mini dindins (~5 cm) a partir de R$ 2,00. Confirme com 50% agora e o restante na
            entrega.
          </span>
          <span className="inline-flex items-center gap-1.5 bg-white text-fuchsia-700 font-extrabold text-sm px-5 py-2.5 rounded-full mt-3 shadow">
            Montar minha encomenda <ChevronRight className="w-4 h-4" />
          </span>
        </button>

        {renderPushBanner()}

        {/* Chamada insistente quando o cliente já recebeu o pedido e ainda não avaliou */}
        {pendingReviewOrders.length > 0 && (
          <div className="bg-gradient-to-r from-amber-50 to-rose-50 border border-amber-200 rounded-3xl p-4 flex items-center justify-between gap-3 shadow-xs">
            <div className="min-w-0 flex-1">
              <p className="font-extrabold text-xs sm:text-sm text-amber-900 flex items-center gap-1.5">
                <Star className="w-4 h-4 fill-amber-400 text-amber-500 shrink-0" />
                <span>Seu pedido foi entregue! Avalie seus dindins</span>
              </p>
              <p className="text-[11px] sm:text-xs text-amber-700 mt-0.5 leading-snug">
                Você tem {pendingReviewOrders.length}{' '}
                {pendingReviewOrders.length === 1
                  ? 'pedido aguardando suas 5 estrelas e comentário.'
                  : 'pedidos aguardando suas 5 estrelas e comentário.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openReviewsCenter(pendingReviewOrders[0].id, 'rate')}
              className="shrink-0 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs px-4 py-2 rounded-full shadow-xs active:scale-95 transition-all"
            >
              Avaliar agora
            </button>
          </div>
        )}

        {/* Botões em grade (lado a lado) para Central de Avaliações e Central de Erros */}
        <div className="w-full grid grid-cols-2 gap-2.5 sm:gap-3 pt-1">
          <button
            type="button"
            onClick={() => openReviewsCenter(pendingReviewOrders[0]?.id ?? null)}
            className="w-full h-full flex flex-col items-center justify-center text-center leading-snug bg-white hover:bg-amber-50 text-amber-700 border border-amber-200 font-bold text-[11px] sm:text-xs px-3 sm:px-5 py-2.5 rounded-2xl shadow-xs active:scale-95 transition-all"
          >
            <span className="flex items-center justify-center gap-1 sm:gap-1.5 flex-wrap">
              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500 shrink-0" />
              <span>Central de Avaliações</span>
              {pendingReviewOrders.length > 0 && (
                <span className="bg-rose-500 text-white text-[10px] font-extrabold px-1.5 py-0.2 rounded-full">
                  {pendingReviewOrders.length}
                </span>
              )}
            </span>
            <span className="text-[10px] font-semibold text-amber-600 mt-0.5 leading-tight">
              {publicReviewsSummary.count > 0
                ? `★ ${publicReviewsSummary.avg.toFixed(1)} • ${publicReviewsSummary.count} ${publicReviewsSummary.count === 1 ? 'avaliação' : 'avaliações'}`
                : 'Veja e avalie pedidos'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setIsFeedbackOpen(true)}
            className="w-full h-full flex flex-col items-center justify-center text-center leading-snug bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 font-bold text-[11px] sm:text-xs px-3 sm:px-5 py-2.5 rounded-2xl shadow-xs active:scale-95 transition-all"
          >
            <span className="block w-full text-center">
              Tem algo de errado?
              <br />
              Informe aqui.
            </span>
          </button>
        </div>

        {/* Filtros rápidos do cardápio (deslizáveis no celular) */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 sm:flex-wrap">
          {(
            [
              { id: 'all', label: 'Todos' },
              { id: 'available', label: 'Disponíveis' },
              { id: 'Gourmet', label: 'Gourmet' },
              { id: 'Combos', label: 'Combos' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setShopFilter(f.id)}
              className={`shrink-0 px-4 py-1.5 rounded-full text-xs font-bold transition-all duration-200 active:scale-95 ${
                shopFilter === f.id
                  ? 'bg-rose-500 text-white shadow-sm shadow-rose-200 scale-[1.02]'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50 hover:border-slate-300'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {productsLoading && (
          <p className="text-center text-sm text-slate-500 py-6">Carregando cardápio...</p>
        )}
        {productsError && (
          <div className="text-center py-6 space-y-3">
            <p className="text-sm text-rose-600">{productsError}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="bg-rose-500 text-white font-semibold px-5 py-2 rounded-full text-xs"
            >
              Tentar de novo
            </button>
          </div>
        )}
        {!productsLoading && !productsError && filteredProducts.length === 0 && (
          <div id="busca-sem-resultado" className="text-center py-6 space-y-3 scroll-mt-40">
            <p className="text-sm text-slate-500">
              {searchQuery
                ? `Nenhum dindin encontrado para "${searchQuery}".`
                : 'Nenhum dindin encontrado.'}
            </p>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="bg-rose-500 text-white font-semibold px-5 py-2 rounded-full text-xs"
              >
                Limpar busca
              </button>
            )}
          </div>
        )}

        {/* Grid de Produtos */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 lg:gap-6">
          {filteredProducts.map((product, idx) => {
            const qty = getProductQty(product.id);
            const stock = stockOf(product.id);
            const soldOut = stock <= 0;
            return (
              <div
                key={product.id}
                id={`produto-card-${product.id}`}
                style={{ '--i': idx } as React.CSSProperties}
                className={`bg-white rounded-3xl overflow-hidden shadow-sm border flex flex-col justify-between hover:-translate-y-1 hover:shadow-lg transition-all duration-300 ease-out animate-card-enter scroll-mt-40 ${searchHighlightId === product.id ? 'border-rose-500 ring-4 ring-rose-300' : 'border-slate-100'}`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedProductId(product.id)}
                  aria-label={`Ver detalhes de ${product.name}`}
                  className="w-full text-left flex-1 flex flex-col cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 rounded-t-3xl"
                >
                  <div className="relative h-36 sm:h-40 lg:h-52 w-full bg-slate-100 overflow-hidden">
                    <img
                      src={product.image}
                      alt={product.name}
                      className={`w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out ${soldOut ? 'grayscale opacity-60' : ''}`}
                    />
                    {soldOut && (
                      <span className="absolute bottom-2.5 left-2.5 bg-slate-800 text-white text-[10px] font-bold px-2.5 py-0.5 rounded-full shadow">
                        Esgotado
                      </span>
                    )}
                    {!soldOut && stock <= 5 && (
                      <span className="absolute bottom-2.5 left-2.5 bg-amber-500 text-white text-[10px] font-bold px-2.5 py-0.5 rounded-full shadow">
                        {lowStockLabel(stock)}
                      </span>
                    )}
                    {product.badge && (
                      <span className="absolute top-2.5 left-2.5 bg-rose-500 text-white text-[10px] font-bold px-2.5 py-0.5 rounded-full shadow">
                        {product.badge}
                      </span>
                    )}
                  </div>
                  <div className="p-2.5 sm:p-3 w-full min-w-0">
                    <h3 className="font-bold text-slate-800 text-xs sm:text-sm line-clamp-2 sm:line-clamp-1 leading-snug break-words">
                      {product.name}
                    </h3>
                    <p className="text-[11px] sm:text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed break-words">
                      {product.description}
                    </p>
                    {isCombo(product) && (
                      <p className="text-[10px] sm:text-[11px] text-rose-600 font-semibold mt-1 line-clamp-2 break-words">
                        {`Inclui: ${comboIncludes(product, products)}`}
                      </p>
                    )}
                  </div>
                </button>

                <div className="px-2.5 sm:px-3 pb-3 pt-1 flex items-center justify-between gap-1.5">
                  <span className="font-extrabold text-rose-600 text-sm sm:text-base whitespace-nowrap">
                    R$ {product.price.toFixed(2).replace('.', ',')}
                  </span>

                  {soldOut ? (
                    <button
                      type="button"
                      disabled
                      title="Esgotado"
                      className="bg-slate-200 text-slate-500 text-[11px] sm:text-xs font-bold px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full transition-colors"
                      aria-label="Esgotado"
                    >
                      Esgotado
                    </button>
                  ) : qty === 0 ? (
                    <button
                      onClick={() => addToCart(product)}
                      className="bg-rose-500 hover:bg-rose-600 hover:scale-105 active:scale-90 text-white p-2 rounded-full shadow-sm transition-all duration-200"
                      aria-label="Adicionar"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5 sm:gap-2 bg-rose-50 border border-rose-200 rounded-full px-2 py-1 animate-pop-badge">
                      <button
                        onClick={() => updateQuantity(product.id, -1)}
                        className="text-rose-600 hover:bg-rose-200 active:scale-90 rounded-full p-0.5 transition-all duration-150"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-xs font-bold text-rose-700 min-w-[14px] text-center">
                        {qty}
                      </span>
                      <button
                        type="button"
                        disabled={!canAddOne(product.id)}
                        title={canAddOne(product.id) ? 'Adicionar uma unidade' : 'Limite de estoque atingido'}
                        aria-label={canAddOne(product.id) ? 'Adicionar uma unidade' : 'Limite de estoque atingido'}
                        onClick={() => updateQuantity(product.id, 1)}
                        className="text-rose-600 hover:bg-rose-200 active:scale-90 rounded-full p-1.5 -m-1 transition-all duration-150 disabled:opacity-30 disabled:grayscale disabled:cursor-not-allowed disabled:hover:bg-transparent"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    )
  }

  {/* ABA 2: CARRINHO E CHECKOUT */ }
  {
    (activeTab === 'cart' || swipeNeighbor === 'cart') && (
      <div
        key="tab-cart"
        aria-hidden={swipeNeighbor === 'cart' && activeTab !== 'cart'}
        style={tabSlideStyle('cart')}
        className={tabSlideClass('cart', 'space-y-4')}
      >
        <h2 className="font-extrabold text-lg text-slate-800 flex items-center gap-2">
          <ShoppingBag className="w-5 h-5 text-rose-500" /> Seu Carrinho
        </h2>

        {cart.length === 0 ? (
          <div className="bg-white rounded-3xl p-8 text-center border border-slate-100 shadow-sm">
            <p className="text-slate-500 text-sm mb-4">Seu carrinho está vazio no momento.</p>
            <button
              onClick={() => setActiveTab('shop')}
              className="bg-rose-500 text-white font-semibold px-6 py-2.5 rounded-full text-sm shadow-md"
            >
              Escolher Sabores
            </button>
          </div>
        ) : (
          <form onSubmit={handleCheckout} onKeyDown={handleCheckoutKeyDown} noValidate className="checkout-form space-y-4 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-6">
            {/* Lista de Itens */}
            <div className="bg-white rounded-3xl p-4 lg:p-6 shadow-sm border border-slate-100 space-y-3 lg:col-start-1 lg:mb-6">
              {cart.map((item) => (
                <div
                  key={item.product.id}
                  className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100 last:border-none last:pb-0"
                >
                  <img
                    src={item.product.image}
                    alt={item.product.name}
                    className="w-14 h-14 rounded-2xl object-cover"
                  />
                  <div className="flex-1">
                    <h4 className="font-bold text-sm text-slate-800">{item.product.name}</h4>
                    <span className="text-xs font-semibold text-rose-500">
                      R$ {(item.product.price * item.quantity).toFixed(2).replace('.', ',')}
                    </span>
                    {!submittingOrder && !productsLoading && item.quantity > stockOf(item.product.id) && (
                      <span className="block text-xs text-rose-600 font-semibold mt-0.5">
                        {stockOf(item.product.id) <= 0
                          ? OUT_OF_STOCK_MSG
                          : `Restam apenas ${stockOf(item.product.id)} em estoque.`}{' '}
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) => prev.filter((i) => i.product.id !== item.product.id))
                          }
                          className="underline font-bold"
                        >
                          Remover
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 bg-slate-100 rounded-full px-2.5 py-1">
                    <button
                      type="button"
                      disabled={submittingOrder}
                      onClick={() => updateQuantity(item.product.id, -1)}
                      className="text-slate-600 disabled:opacity-40"
                    >
                      {item.quantity === 1 ? (
                        <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      ) : (
                        <Minus className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <span className="text-xs font-bold">{item.quantity}</span>
                    <button
                      type="button"
                      disabled={submittingOrder || !canAddOne(item.product.id)}
                      title={canAddOne(item.product.id) ? 'Adicionar uma unidade' : 'Limite de estoque atingido'}
                      aria-label={canAddOne(item.product.id) ? 'Adicionar uma unidade' : 'Limite de estoque atingido'}
                      onClick={() => updateQuantity(item.product.id, 1)}
                      className="text-slate-600 p-1.5 -m-1 disabled:opacity-30 disabled:grayscale disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Dados do Cliente e Entrega */}
            <div className="bg-white rounded-3xl p-4 lg:p-6 shadow-sm border border-slate-100 space-y-3 lg:col-start-1 lg:mb-6">
              <h3 className="font-bold text-sm text-slate-800 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-rose-500" />{' '}
                {pickupMode ? 'Identificação para Retirada' : 'Entrega & Identificação Rápida'}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="checkout-name" className="sr-only">
                    Seu nome completo
                  </label>
                  <input
                    id="checkout-name"
                    type="text"
                    aria-required="true"
                    autoComplete="name"
                    placeholder="Seu Nome Completo"
                    value={profile.name}
                    aria-invalid={Boolean(visibleFieldErrors.name)}
                    onChange={(e) => {
                      clearFieldError('name');
                      setProfile({ ...profile, name: e.target.value });
                    }}
                    className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 ${
                      visibleFieldErrors.name ? 'border-rose-400' : 'border-slate-200'
                    }`}
                  />
                  {visibleFieldErrors.name && (
                    <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                      {visibleFieldErrors.name}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="checkout-whatsapp" className="sr-only">
                    WhatsApp com DDD
                  </label>
                  <input
                    id="checkout-whatsapp"
                    type="tel"
                    aria-required="true"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="WhatsApp (83) 99999-9999"
                    value={maskWhatsappBR(profile.whatsapp)}
                    aria-invalid={Boolean(visibleFieldErrors.whatsapp)}
                    onChange={(e) => {
                      clearFieldError('whatsapp');
                      setProfile({ ...profile, whatsapp: maskWhatsappBR(e.target.value) });
                    }}
                    className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 ${
                      visibleFieldErrors.whatsapp ? 'border-rose-400' : 'border-slate-200'
                    }`}
                  />
                  {visibleFieldErrors.whatsapp && (
                    <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                      {visibleFieldErrors.whatsapp}
                    </p>
                  )}
                </div>
              </div>

              {/* Opção de modalidade: Flash (Moto), Agendada (Noite) ou Retirada.
                  Grade em UMA linha (3 caixas lado a lado) também no celular —
                  em lista o pessoal se confundia (pedido do Luan, 2027-01-02). */}
              <div className="space-y-1.5">
                <p className="text-xs font-bold text-slate-700">Como deseja receber?</p>
                <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    disabled={loadingCep}
                    aria-pressed={deliveryMode === 'flash'}
                    onClick={() => handleSelectDeliveryMode('flash')}
                    className={`py-2.5 px-2 sm:px-3 rounded-2xl border-2 text-left transition-all flex flex-col items-start justify-start gap-1 h-full ${
                      deliveryMode === 'flash'
                        ? 'border-amber-500 bg-amber-50 text-amber-900 shadow-sm ring-2 ring-amber-200'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Zap className="w-5 h-5 text-amber-500 shrink-0" />
                    <span className="text-[11px] sm:text-xs font-extrabold leading-tight">Entrega Flash (Moto)</span>
                    <span className="text-[10px] leading-tight opacity-85">
                      {scheduledUnavailable
                        ? 'Qualquer hora · a partir de R$ 5,00'
                        : 'Qualquer hora · a partir de R$ 5,00 (taxa da agendada + R$ 5,00)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={loadingCep || scheduledUnavailable}
                    aria-disabled={scheduledUnavailable}
                    aria-pressed={deliveryMode === 'scheduled'}
                    onClick={() => handleSelectDeliveryMode('scheduled')}
                    className={`py-2.5 px-2 sm:px-3 rounded-2xl border-2 text-left transition-all flex flex-col items-start justify-start gap-1 h-full ${
                      scheduledUnavailable
                        ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed opacity-70'
                        : deliveryMode === 'scheduled'
                          ? 'border-rose-500 bg-rose-50 text-rose-800 shadow-sm ring-2 ring-rose-200'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Calendar className="w-5 h-5 text-rose-500 shrink-0" />
                    <span className="text-[11px] sm:text-xs font-extrabold leading-tight">Entrega Agendada</span>
                    <span className="text-[10px] leading-tight opacity-85">
                      {scheduledUnavailable
                        ? 'Indisponível no momento. Fale com a loja.'
                        : 'Noite a partir das 19h · grátis até 1 km, depois R$ 2,00/km'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={loadingCep}
                    aria-pressed={deliveryMode === 'pickup'}
                    onClick={() => handleSelectDeliveryMode('pickup')}
                    className={`py-2.5 px-2 sm:px-3 rounded-2xl border-2 text-left transition-all flex flex-col items-start justify-start gap-1 h-full ${
                      deliveryMode === 'pickup'
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-800 shadow-sm ring-2 ring-emerald-200'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Store className="w-5 h-5 text-emerald-600 shrink-0" />
                    <span className="text-[11px] sm:text-xs font-extrabold leading-tight">Retirada</span>
                    <span className="text-[10px] leading-tight opacity-85">
                      Bosque Tropical · sem taxa de entrega
                    </span>
                  </button>
                </div>
              </div>

              {pickupMode ? (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-emerald-800">
                      Retirada no local — sem taxa de entrega
                    </span>
                    <span className="font-extrabold text-emerald-700">SEM TAXA</span>
                  </div>
                  <p className="text-xs text-emerald-700">
                    Cond. Bosque Tropical, Muçumago, João Pessoa/PB. Apenas nome e WhatsApp são obrigatórios.
                  </p>
                </div>
              ) : (
                <>
                  {/* Agendamento de dia e horário noturno (>= 19h) */}
                  {deliveryMode === 'scheduled' && (
                    <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-rose-800 flex items-center gap-1.5">
                          <Calendar className="w-4 h-4 shrink-0" />
                          <span>Escolha o dia e horário da entrega (à noite, a partir das 19h)</span>
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="min-w-0">
                          <label htmlFor="checkout-scheduled-date" className="block text-[11px] font-bold text-rose-700 mb-1">Dia da entrega</label>
                          <input
                            id="checkout-scheduled-date"
                            type="date"
                            min={fortalezaToday}
                            max={maxScheduleDate}
                            value={scheduledDate}
                            onChange={(e) => {
                              const nextDate = e.target.value;
                              setScheduledDate(nextDate);
                              const nextSlots = getAvailableNightSlots(nextDate);
                              if (nextSlots.length > 0 && !nextSlots.includes(scheduledTime)) {
                                setScheduledTime(nextSlots[0]);
                              }
                            }}
                            className="checkout-date-input w-full min-w-0 max-w-full bg-white border border-rose-200 rounded-xl pl-3 pr-1 py-2 text-sm text-slate-800 focus:outline-none focus:border-rose-400"
                          />
                        </div>
                        <div className="min-w-0">
                          <label className="block text-[11px] font-bold text-rose-700 mb-1">Horário (a partir das 19h)</label>
                          {availableNightSlots.length > 0 ? (
                            <select
                              value={scheduledTime}
                              onChange={(e) => setScheduledTime(e.target.value)}
                              className="w-full bg-white border border-rose-200 rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-none focus:border-rose-400"
                            >
                              {availableNightSlots.map((slot) => (
                                <option key={slot} value={slot}>
                                  {slot} (Entrega própria)
                                </option>
                              ))}
                            </select>
                          ) : (
                            <p className="text-[11px] font-semibold text-rose-700 bg-white border border-rose-200 rounded-xl px-3 py-2">
                              Horários de hoje encerrados. Selecione outro dia.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* CEP + número + endereço editável (pré-preenchido pelo CEP) */}
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="sm:col-span-2">
                        <label htmlFor="checkout-cep" className="sr-only">
                          CEP
                        </label>
                        <input
                          id="checkout-cep"
                          type="text"
                          aria-required={!pickupMode}
                          inputMode="numeric"
                          autoComplete="postal-code"
                          disabled={loadingCep}
                          maxLength={9}
                          placeholder="CEP (ex: 58064-000)"
                          value={maskCep(profile.cep)}
                          aria-invalid={Boolean(visibleFieldErrors.cep)}
                          onChange={(e) => {
                            const nextCep = maskCep(e.target.value);
                            const digits = nextCep.replace(/\D/g, '');
                            clearFieldError('cep');
                            // profileRef síncrono: a consulta do CEP confere
                            // profileRef.current.cep ao retornar; sem isso,
                            // resposta rápida podia ser descartada como
                            // "CEP mudou" antes do efeito sincronizar a ref.
                            profileRef.current = { ...profileRef.current, cep: nextCep };
                            setProfile((prev) => ({ ...prev, cep: nextCep }));
                            invalidateQuote();
                            setCepError('');
                            setCepSuggestion(null);
                            if (digits.length === 8) {
                              void lookupCepAndApply(digits);
                            }
                          }}
                          className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 disabled:opacity-60 ${
                            visibleFieldErrors.cep ? 'border-rose-400' : 'border-slate-200'
                          }`}
                        />
                        {visibleFieldErrors.cep && (
                          <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                            {visibleFieldErrors.cep}
                          </p>
                        )}
                      </div>
                      <div>
                        <label htmlFor="checkout-number" className="sr-only">
                          Número da casa ou apartamento
                        </label>
                        <input
                          id="checkout-number"
                          type="text"
                          aria-required={!pickupMode}
                          autoComplete="off"
                          disabled={loadingCep}
                          placeholder="Número Casa/Apto *"
                          value={profile.number}
                          aria-invalid={Boolean(visibleFieldErrors.number)}
                          onChange={(e) => {
                            clearFieldError('number');
                            setProfile((prev) => ({ ...prev, number: e.target.value }));
                            invalidateQuote();
                            setCepError('');
                          }}
                          className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 disabled:opacity-60 ${
                            visibleFieldErrors.number ? 'border-rose-400' : 'border-slate-200'
                          }`}
                        />
                        {visibleFieldErrors.number && (
                          <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                            {visibleFieldErrors.number}
                          </p>
                        )}
                      </div>
                    </div>

                    <div>
                      <label htmlFor="checkout-street" className="sr-only">
                        Rua
                      </label>
                      <input
                        id="checkout-street"
                        type="text"
                        aria-required={!pickupMode}
                        autoComplete="street-address"
                        disabled={loadingCep}
                        placeholder="Rua *"
                        value={profile.street}
                        aria-invalid={Boolean(visibleFieldErrors.street)}
                        onChange={(e) => {
                          clearFieldError('street');
                          manualAddressRef.current.street = true;
                          setCepSuggestion(null);
                          setProfile((prev) => ({ ...prev, street: e.target.value }));
                          invalidateQuote();
                        }}
                        className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 disabled:opacity-60 ${
                          visibleFieldErrors.street ? 'border-rose-400' : 'border-slate-200'
                        }`}
                      />
                      {visibleFieldErrors.street && (
                        <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                          {visibleFieldErrors.street}
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="checkout-neighborhood" className="sr-only">
                          Bairro
                        </label>
                        <input
                          id="checkout-neighborhood"
                          type="text"
                          aria-required={!pickupMode}
                          autoComplete="address-level3"
                          disabled={loadingCep}
                          placeholder="Bairro *"
                          value={profile.neighborhood}
                          aria-invalid={Boolean(visibleFieldErrors.neighborhood)}
                          onChange={(e) => {
                            clearFieldError('neighborhood');
                            manualAddressRef.current.neighborhood = true;
                            setCepSuggestion(null);
                            setProfile((prev) => ({ ...prev, neighborhood: e.target.value }));
                            invalidateQuote();
                          }}
                          className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 disabled:opacity-60 ${
                            visibleFieldErrors.neighborhood ? 'border-rose-400' : 'border-slate-200'
                          }`}
                        />
                        {visibleFieldErrors.neighborhood && (
                          <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                            {visibleFieldErrors.neighborhood}
                          </p>
                        )}
                      </div>
                      <div>
                        <label htmlFor="checkout-city" className="sr-only">
                          Cidade
                        </label>
                        <input
                          id="checkout-city"
                          type="text"
                          aria-required={!pickupMode}
                          autoComplete="address-level2"
                          disabled={loadingCep}
                          placeholder="Cidade - UF *"
                          value={profile.city}
                          aria-invalid={Boolean(visibleFieldErrors.city)}
                          onChange={(e) => {
                            clearFieldError('city');
                            manualAddressRef.current.city = true;
                            setCepSuggestion(null);
                            setProfile((prev) => ({ ...prev, city: e.target.value }));
                            invalidateQuote();
                          }}
                          className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 disabled:opacity-60 ${
                            visibleFieldErrors.city ? 'border-rose-400' : 'border-slate-200'
                          }`}
                        />
                        {visibleFieldErrors.city && (
                          <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                            {visibleFieldErrors.city}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <label htmlFor="checkout-complement" className="sr-only">
                        Complemento do endereço (opcional)
                      </label>
                      <input
                        id="checkout-complement"
                        type="text"
                        autoComplete="address-line2"
                        maxLength={80}
                        placeholder="Complemento (opcional) — apto, bloco, ponto de referência"
                        value={profile.complement || ''}
                        onChange={(e) =>
                          setProfile((prev) => ({ ...prev, complement: e.target.value }))
                        }
                        className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-xs focus:outline-none focus:border-rose-400"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCalculateCep()}
                        disabled={loadingCep}
                        className="bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white font-semibold px-4 py-2.5 rounded-2xl text-xs transition-colors shrink-0"
                      >
                        {loadingCep ? 'Calculando...' : 'Calcular Frete'}
                      </button>
                    </div>
                    {!cepCalculated && (
                      <p className="text-[11px] text-slate-500">
                        Confira rua e bairro (preenchidos pelo CEP) e toque em Calcular Frete para
                        ver a taxa e o total final.
                      </p>
                    )}
                  </div>

                  {cepError && (
                    <p role="alert" className="text-xs text-rose-500 font-medium">
                      {cepError}
                    </p>
                  )}
                  {cepSuggestion && (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-900 space-y-2">
                      <p>
                        O CEP sugere <strong>{cepSuggestion.street || 'rua não informada'}</strong>
                        {cepSuggestion.neighborhood ? `, ${cepSuggestion.neighborhood}` : ''} — mas
                        mantivemos o endereço que você digitou. Confira antes de calcular o frete.
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            manualAddressRef.current = { street: false, neighborhood: false, city: false };
                            const accepted = {
                              street: cepSuggestion.street || profileRef.current.street,
                              neighborhood:
                                cepSuggestion.neighborhood || profileRef.current.neighborhood,
                              city: cepSuggestion.city || profileRef.current.city,
                            };
                            setProfile((prev) => ({ ...prev, ...accepted }));
                            setFieldErrors((prev) => clearedAddressErrors(prev, accepted));
                            setCepSuggestion(null);
                            invalidateQuote();
                          }}
                          className="bg-amber-500 text-white font-bold px-3 py-1.5 rounded-full"
                        >
                          Usar endereço do CEP
                        </button>
                        <button
                          type="button"
                          onClick={() => setCepSuggestion(null)}
                          className="bg-white border border-amber-200 font-semibold px-3 py-1.5 rounded-full"
                        >
                          Manter o meu
                        </button>
                      </div>
                    </div>
                  )}

                  {cepCalculated && (
                    <div
                      className={`rounded-2xl p-3 space-y-1.5 border ${
                        deliveryMode === 'flash'
                          ? 'bg-amber-50 border-amber-200'
                          : 'bg-emerald-50 border-emerald-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span
                          className={`font-bold ${
                            deliveryMode === 'flash' ? 'text-amber-900' : 'text-emerald-800'
                          }`}
                        >
                          Distância: {formatKm(shippingQuote?.distanceKm ?? profile.distanceKm)} (moto)
                          {shippingQuote?.durationMin ? ` · ~${shippingQuote.durationMin} min` : ''}
                        </span>
                        <span
                          className={`font-extrabold shrink-0 ${
                            deliveryMode === 'flash' ? 'text-amber-900' : 'text-emerald-700'
                          }`}
                        >
                          {deliveryMode === 'scheduled' && deliveryFee === 0
                            ? 'FRETE GRÁTIS'
                            : `Taxa: ${formatBRL(deliveryFee)}`}
                        </span>
                      </div>
                      <p
                        className={`text-xs selectable-text ${
                          deliveryMode === 'flash' ? 'text-amber-800' : 'text-emerald-700'
                        }`}
                      >
                        {profile.street}, {profile.number}
                        {profile.complement ? ` (${profile.complement})` : ''} — {profile.neighborhood} - {profile.city}
                      </p>

                      {deliveryMode === 'flash' && shippingQuote && (
                        <p className="pt-1 border-t border-amber-200/80 text-[11px] font-semibold text-amber-900">
                          ⚡ Entrega Flash de moto a qualquer hora.{' '}
                          <span className="font-normal opacity-85">
                            {scheduledUnavailable ? (
                              'A entrega agendada está indisponível no momento.'
                            ) : (
                              <>
                                Na entrega agendada (noite, a partir das 19h) sai{' '}
                                {shippingQuote.normalFee === 0
                                  ? 'grátis (até 1 km)'
                                  : formatBRL(shippingQuote.normalFee)}
                                .
                              </>
                            )}
                          </span>
                        </p>
                      )}

                      {deliveryMode === 'scheduled' && (
                        <p className="pt-1 border-t border-emerald-200/80 text-[11px] font-semibold text-emerald-800">
                          📅 Entrega agendada para{' '}
                          {scheduledDate.split('-').reverse().join('/')} às {scheduledTime}.
                        </p>
                      )}

                      {mapsRouteUrl && (
                        <a
                          href={mapsRouteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`inline-flex items-center gap-1 text-[11px] font-bold underline ${
                            deliveryMode === 'flash' ? 'text-amber-900' : 'text-emerald-800'
                          }`}
                        >
                          <span>Ver rota no Google Maps</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Forma de Pagamento (InfinitePay Pix & Cartão + Dinheiro) */}
            <div className="bg-white rounded-3xl p-4 lg:p-6 shadow-sm border border-slate-100 space-y-3 lg:col-start-1 lg:mb-6">
              <h3 className="font-bold text-sm text-slate-800 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-rose-500" /> Pagamento
              </h3>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('pix')}
                  className={`p-3 rounded-2xl border text-center flex flex-col items-center gap-1.5 transition-all ${paymentMethod === 'pix'
                    ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                    : 'border-slate-200 text-slate-600'
                    }`}
                >
                  <QrCode className="w-5 h-5" />
                  <span className="text-xs">Pix pelo site</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMethod('credit_card')}
                  className={`p-3 rounded-2xl border text-center flex flex-col items-center gap-1.5 transition-all ${paymentMethod === 'credit_card'
                    ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                    : 'border-slate-200 text-slate-600'
                    }`}
                >
                  <CreditCard className="w-5 h-5" />
                  <span className="text-xs">Cartão</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMethod('cash')}
                  className={`p-3 rounded-2xl border text-center flex flex-col items-center gap-1.5 transition-all ${paymentMethod === 'cash'
                    ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                    : 'border-slate-200 text-slate-600'
                    }`}
                >
                  <Banknote className="w-5 h-5" />
                  <span className="text-xs">Dinheiro</span>
                </button>
              </div>

              {paymentMethod === 'cash' && (
                <div>
                  <label htmlFor="checkout-changeFor" className="sr-only">
                    Precisa de troco para quanto?
                  </label>
                  <input
                    id="checkout-changeFor"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Precisa de troco para quanto? (Ex: R$ 50,00)"
                    value={changeFor}
                    aria-invalid={Boolean(visibleFieldErrors.changeFor)}
                    onChange={(e) => {
                      clearFieldError('changeFor');
                      setChangeFor(e.target.value);
                    }}
                    className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 ${
                      visibleFieldErrors.changeFor ? 'border-rose-400' : 'border-slate-200'
                    }`}
                  />
                  {visibleFieldErrors.changeFor && (
                    <p role="alert" className="text-[11px] text-rose-600 font-semibold mt-1">
                      {visibleFieldErrors.changeFor}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-500 mt-1">
                    {shippingPending
                      ? 'O troco é conferido contra o total final, já com o frete — calcule o frete para ver o valor.'
                      : `Total com frete: ${formatBRL(total)}. Informe um valor igual ou maior, ou deixe vazio se não precisar de troco.`}
                  </p>
                  <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs p-3 rounded-2xl mt-2 leading-relaxed">
                    Pagamento em dinheiro na {pickupMode ? 'retirada' : 'entrega'}. Ao finalizar, o
                    pedido fica <strong>aguardando confirmação da loja</strong> por um prazo curto
                    (anti-abuso, mostrado em Pedidos): se a loja não confirmar nesse prazo, o pedido
                    expira e os itens voltam ao estoque, sem cobrança.
                  </div>
                </div>
              )}

              {(paymentMethod === 'pix' || paymentMethod === 'credit_card') && (
                <div className="bg-emerald-50 text-emerald-800 text-xs p-3 rounded-2xl">
                  Você será redirecionado ao ambiente seguro da <strong>InfinitePay</strong>. Seu pedido ficará salvo na aba <strong>Pedidos</strong> por 15 minutos caso precise alternar para o aplicativo do seu banco.
                </div>
              )}
            </div>

            {!storeSettings.open && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Loja fechada no momento</p>
                  <p>{storeSettings.closedMessage}</p>
                </div>
              </div>
            )}

            {/* Cupom de Desconto */}
            <div className="bg-white rounded-3xl p-4 lg:p-6 shadow-sm border border-slate-100 space-y-2 lg:col-start-1 lg:mb-6">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-sm text-slate-800 flex items-center gap-1.5">
                  <Tag className="w-4 h-4 text-rose-500" /> Cupom de desconto
                </h3>
                {appliedCoupon && (
                  <button
                    type="button"
                    onClick={() => {
                      setAppliedCoupon(null);
                      setCouponInput('');
                      setCouponError('');
                      couponContextRef.current = '';
                    }}
                    className="text-xs font-bold text-rose-600 hover:underline"
                  >
                    Remover
                  </button>
                )}
              </div>
              {appliedCoupon ? (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl px-3 py-2 text-xs text-emerald-800 flex items-center justify-between gap-2">
                  <span className="font-bold">Cupom {appliedCoupon.code} aplicado</span>
                  <span className="font-extrabold">
                    {appliedCoupon.type === 'free_shipping'
                      ? 'Frete grátis'
                      : appliedCoupon.type === 'shipping_percent' || appliedCoupon.type === 'shipping_fixed'
                        ? `- R$ ${computedCouponDiscount.toFixed(2).replace('.', ',')} (no frete)`
                        : `- R$ ${computedCouponDiscount.toFixed(2).replace('.', ',')}`}
                  </span>
                </div>
              ) : (
                <div className="flex gap-2">
                  <label htmlFor="checkout-coupon" className="sr-only">
                    Código do cupom
                  </label>
                  <input
                    id="checkout-coupon"
                    type="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    placeholder="Digite o código do seu cupom"
                    value={couponInput}
                    onChange={(e) => {
                      setCouponError('');
                      setCouponInput(normalizeCouponCode(e.target.value));
                    }}
                    onKeyDown={(e) => {
                      // Enter aqui aplica o cupom; nunca finaliza o pedido (A13).
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleApplyCoupon();
                      }
                    }}
                    className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2 text-sm uppercase focus:outline-none focus:border-rose-400"
                  />
                  <button
                    type="button"
                    disabled={validatingCoupon || !couponInput.trim()}
                    onClick={() => void handleApplyCoupon()}
                    className="bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white font-bold px-4 py-2 rounded-2xl text-xs shrink-0"
                  >
                    {validatingCoupon ? 'Validando...' : 'Aplicar'}
                  </button>
                </div>
              )}
              {couponError && (
                <p role="alert" className="text-xs text-rose-600 font-semibold">
                  {couponError}
                </p>
              )}
              {appliedCoupon && shippingPending && (
                <p className="text-[11px] text-slate-500">
                  Cupom aplicado; o desconto final é conferido após calcular o frete.
                </p>
              )}
            </div>

            {!submittingOrder && cartProblem.ok === false && (
              <p role="alert" className="text-xs text-rose-600 font-semibold text-center">
                {cartProblem.message}
              </p>
            )}
            {pendingConflict && (
              <div role="alert" className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-900 space-y-2">
                <p>{pendingConflict}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab('orders')}
                    className="bg-amber-500 text-white font-bold px-3 py-1.5 rounded-full"
                  >
                    Conferir em Pedidos
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      writePendingAttempt(null);
                      setPendingConflict('');
                      setCheckoutError('');
                      showStockNotice('Tentativa anterior descartada. Você já pode finalizar de novo.');
                    }}
                    className="bg-white border border-amber-200 font-semibold px-3 py-1.5 rounded-full"
                  >
                    Já conferi, não está lá — nova tentativa
                  </button>
                </div>
              </div>
            )}
            {checkoutError && (
              <p role="alert" className="text-xs text-rose-600 font-semibold text-center">
                {checkoutError}
              </p>
            )}

            {/* Resumo Final */}
            <div className="bg-white rounded-3xl p-4 lg:p-6 shadow-sm border border-slate-100 space-y-2 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-48">
              <div className="flex justify-between text-xs text-slate-500">
                <span>
                  {`Subtotal (${totalItems} ${totalItems === 1 ? 'item' : 'itens'})`}
                </span>
                <span>{formatBRL(subtotal)}</span>
              </div>
              <div className="flex justify-between gap-3 text-xs text-slate-500">
                <span>
                  {pickupMode
                    ? 'Modalidade: Retirada no local'
                    : shippingPending
                      ? deliveryMode === 'scheduled'
                        ? `Entrega Agendada (${scheduledDate.split('-').reverse().join('/')} ${scheduledTime})`
                        : 'Entrega Flash Moto'
                      : deliveryMode === 'scheduled'
                        ? `Entrega Agendada (${formatKm(shippingQuote?.distanceKm ?? profile.distanceKm)} · ${scheduledDate.split('-').reverse().join('/')} ${scheduledTime})`
                        : `Entrega Flash Moto (${formatKm(shippingQuote?.distanceKm ?? profile.distanceKm)})`}
                </span>
                <span className="shrink-0 font-semibold">
                  {pickupMode
                    ? 'Grátis'
                    : shippingPending
                      ? 'a calcular'
                      : appliedCoupon?.type === 'free_shipping'
                        ? 'Grátis (cupom)'
                        : deliveryMode === 'scheduled' && effectiveShippingFee === 0
                          ? 'Grátis'
                          : formatBRL(effectiveShippingFee)}
                </span>
              </div>
              {computedCouponDiscount > 0 && appliedCoupon?.type !== 'free_shipping' && (
                <div className="flex justify-between text-xs text-emerald-700 font-semibold">
                  <span>
                    {appliedCoupon?.type === 'shipping_percent' ||
                    appliedCoupon?.type === 'shipping_fixed'
                      ? `Desconto no frete (${appliedCoupon?.code})`
                      : `Desconto (${appliedCoupon?.code})`}
                  </span>
                  <span>- {formatBRL(computedCouponDiscount)}</span>
                </div>
              )}
              <div className="flex justify-between font-extrabold text-base text-slate-800 pt-2 border-t border-slate-100">
                <span>{shippingPending ? 'Total parcial (sem frete)' : 'Total a Pagar'}</span>
                <span className="text-rose-600 selectable-text">{formatBRL(total)}</span>
              </div>
              {shippingPending && (
                <p className="text-[11px] text-slate-500">
                  O frete ainda não foi calculado: toque em Calcular Frete para ver o total final
                  antes de finalizar.
                </p>
              )}

              <button
                type="submit"
                disabled={submittingOrder || loadingCep || !cartProblem.ok || !storeSettings.open}
                className="w-full mt-3 bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 disabled:opacity-50 text-white font-bold py-3.5 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-2 text-sm"
              >
                <span>
                  {!storeSettings.open
                    ? 'Loja fechada no momento'
                    : submittingOrder
                      ? paymentMethod === 'cash'
                        ? 'Registrando pedido...'
                        : 'Gerando pagamento...'
                      : loadingCep
                        ? 'Calculando frete...'
                        : shippingPending
                          ? 'Calcule o frete para finalizar'
                          : paymentMethod === 'cash'
                            ? 'Finalizar pedido em dinheiro'
                            : 'Ir para Pagamento InfinitePay'}
                </span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}
      </div>
    )
  }

  {/* ABA 3: MEUS PEDIDOS E ACOMPANHAMENTO */ }
  {
    (activeTab === 'orders' || swipeNeighbor === 'orders') && (
      <div
        key="tab-orders"
        aria-hidden={swipeNeighbor === 'orders' && activeTab !== 'orders'}
        style={tabSlideStyle('orders')}
        className={tabSlideClass('orders', 'space-y-4')}
      >
        <h2 className="font-extrabold text-lg text-slate-800 flex items-center gap-2">
          <Clock className="w-5 h-5 text-rose-500" /> Meus Pedidos
        </h2>

        {renderPushBanner()}

        {pendingReviewOrders.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-3xl p-4 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-extrabold text-xs sm:text-sm text-amber-900 flex items-center gap-1.5">
                <Star className="w-4 h-4 fill-amber-400 text-amber-500 shrink-0" />
                <span>Avalie seus sabores entregues!</span>
              </p>
              <p className="text-[11px] sm:text-xs text-amber-700 mt-0.5 leading-snug">
                Já consumiu seu dindin? Sua opinião com 5 estrelas e comentário ajuda toda a loja.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openReviewsCenter(pendingReviewOrders[0].id, 'rate')}
              className="shrink-0 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs px-4 py-2 rounded-full active:scale-95 transition-all"
            >
              Avaliar pedido
            </button>
          </div>
        )}

        {activeGuestOrders.length === 0 ? (
          <div className="bg-white rounded-3xl p-8 text-center border border-slate-100">
            <p className="text-slate-500 text-sm">
              {finishedGuestOrders.length === 0
                ? 'Você ainda não realizou nenhum pedido.'
                : 'Você não tem pedidos em andamento.'}
            </p>
          </div>
        ) : (
          activeGuestOrders.map((order) => {
            const isPickupOrder =
              order.deliveryMode === 'pickup' ||
              order.customer?.pickup === true ||
              order.customer?.number === 'Retirada' ||
              order.status === 'Pronto para Retirada';
            const steps: OrderStatus[] = isPickupOrder
              ? ['Pedido Recebido', 'Pronto para Retirada', 'Entregue']
              : ['Pedido Recebido', 'Separado para Entrega', 'Saiu para Entrega', 'Entregue'];
            const rawStepIndex = steps.indexOf(order.status);
            const currentStepIndex =
              rawStepIndex >= 0
                ? rawStepIndex
                : order.status === 'Separado para Entrega'
                  ? 1
                  : 0;
            const isWaitingPayment = order.status === 'Aguardando Pagamento';
            const isCashWaiting =
              isWaitingPayment && (order.paymentMethod === 'cash' || order.cashConfirmationPending);
            const statusLabel = isCashWaiting ? 'Aguardando confirmação da loja' : order.status;
            const isExpired = order.status === 'Expirado';
            const remainingMs = order.expiresAt ? Math.max(0, order.expiresAt - now) : 0;

            return (
              <div
                key={order.id}
                id={`guest-order-${order.id}`}
                className={`bg-white rounded-3xl p-4 shadow-sm border space-y-4 ${
                  guestOrderTarget === order.id
                    ? 'border-amber-400 ring-2 ring-amber-300'
                    : 'border-slate-100'
                }`}
              >
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <span className="font-extrabold text-sm text-slate-800 selectable-text">
                      {order.id}
                    </span>
                    <p className="text-xs text-slate-400">
                      {formatOrderWhen(order)}
                      {order.deliveryMode === 'scheduled' && order.scheduledDate
                        ? ` · 📅 Agendada ${order.scheduledDate.split('-').reverse().join('/')} ${order.scheduledTime || ''}`
                        : order.deliveryMode === 'flash'
                          ? ' · ⚡ Flash Moto'
                          : ''}
                    </p>
                  </div>
                  <span
                    className={`font-bold text-xs px-3 py-1 rounded-full ${isWaitingPayment
                      ? 'bg-amber-100 text-amber-800'
                      : isExpired
                        ? 'bg-slate-200 text-slate-600'
                        : 'bg-rose-100 text-rose-700'
                      }`}
                  >
                    {statusLabel}
                  </span>
                </div>

                {order.kind === 'encomenda' && order.encomenda && (
                  <div className="rounded-2xl bg-fuchsia-50 border border-fuchsia-200 p-3.5 text-xs text-fuchsia-900 space-y-1">
                    <p className="font-extrabold text-sm">🎉 Encomenda para festa/evento</p>
                    <p>
                      {order.encomenda.totalUnits} mini dindins · festa em{' '}
                      {order.encomenda.eventDate.split('-').reverse().join('/')}
                      {order.encomenda.eventTime ? ` às ${order.encomenda.eventTime}` : ''} ·{' '}
                      {order.encomenda.fulfillment === 'flash' ? 'entrega flash' : 'retirada no local'}
                    </p>
                    <p>
                      {order.encomenda.payPlan === 'half'
                        ? `Sinal de 50%: R$ ${(order.encomenda.dueNowCents / 100).toFixed(2).replace('.', ',')} · restante na entrega: R$ ${(order.encomenda.balanceCents / 100).toFixed(2).replace('.', ',')}`
                        : 'Pagamento integral'}
                      {order.encomenda.tagText ? ` · Tagzinha: ${order.encomenda.tagText}` : ''}
                    </p>
                    <p className="text-fuchsia-700">Ao chegar, mantenha congelado na caixa. 🧊</p>
                  </div>
                )}

                {/* Aviso de Pagamento Pendente + Timer + Reabrir Checkout + Cancelar */}
                {isWaitingPayment && (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        {isCashWaiting
                          ? 'Aguardando confirmação da loja (dinheiro)'
                          : 'Aguardando confirmação do pagamento'}
                      </span>
                      <span className="font-mono font-extrabold text-amber-900 bg-amber-200/70 px-2.5 py-0.5 rounded-full">
                        Expira em {formatRemaining(remainingMs)}
                      </span>
                    </div>

                    {isCashWaiting && (
                      <p className="text-xs text-amber-800 leading-relaxed">
                        Você paga em dinheiro na {isPickupOrder ? 'retirada' : 'entrega'}
                        {order.changeFor ? ` (troco para ${order.changeFor})` : ''}. A loja precisa
                        confirmar o pedido dentro do prazo ao lado (anti-abuso); se não confirmar, o
                        pedido expira e os itens voltam ao estoque, sem cobrança.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {!isCashWaiting && order.checkoutUrl && (
                        <a
                          href={order.checkoutUrl}
                          className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-full text-xs flex items-center justify-center gap-1.5"
                        >
                          <span>Abrir Pagamento InfinitePay</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={cancellingOrderId === order.id}
                        onClick={() => void handleCancelOrder(order)}
                        className="bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 disabled:opacity-50 font-semibold py-2.5 px-4 rounded-full text-xs flex items-center justify-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{cancellingOrderId === order.id ? 'Cancelando...' : 'Cancelar Pedido'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Pedido Expirado */}
                {isExpired && (
                  <div className="bg-slate-100 rounded-2xl p-3 flex items-center justify-between text-xs">
                    <span className="text-slate-600">
                      O tempo limite para pagamento deste pedido expirou.
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCancelOrder(order)}
                      className="text-rose-600 font-bold underline ml-2 shrink-0"
                    >
                      Remover
                    </button>
                  </div>
                )}

                {/* Barra de Progresso */}
                {!isWaitingPayment && !isExpired && (
                  <div
                    className="grid gap-1 text-center"
                    style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
                  >
                    {steps.map((step, idx) => {
                      const active = idx <= currentStepIndex;
                      return (
                        <div key={step} className="flex flex-col items-center gap-1">
                          <div
                            className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${active
                              ? 'bg-emerald-500 text-white'
                              : 'bg-slate-100 text-slate-400'
                              }`}
                          >
                            {idx < currentStepIndex ? (
                              <CheckCircle2 className="w-4 h-4" />
                            ) : (
                              idx + 1
                            )}
                          </div>
                          <span
                            className={`text-[10px] leading-tight ${active ? 'font-bold text-slate-700' : 'text-slate-400'
                              }`}
                          >
                            {step}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Acompanhamento da corrida (só flash a caminho, com link) */}
                {trackingUrlForCustomer(order) && (
                  <a
                    href={trackingUrlForCustomer(order) || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-1.5 w-full bg-amber-500 hover:bg-amber-600 text-white font-bold text-sm py-3 rounded-full transition-colors"
                  >
                    <span>🛵 Acompanhe sua entrega</span>
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}

                {/* Recebi meu pedido (além do acompanhamento): só a caminho,
                    flash ou agendada; retirada não. */}
                {order.status === 'Saiu para Entrega' &&
                  order.deliveryMode !== 'pickup' &&
                  order.customer?.number !== 'Retirada' && (
                    <button
                      type="button"
                      disabled={confirmingReceivedId === order.id}
                      onClick={() => void handleConfirmReceived(order)}
                      className="flex items-center justify-center gap-1.5 w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-sm py-3 rounded-full transition-colors"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {confirmingReceivedId === order.id
                          ? 'Confirmando...'
                          : 'Recebi meu pedido'}
                      </span>
                    </button>
                  )}

                {/* Itens do Pedido */}
                <div className="bg-slate-50 rounded-2xl p-3 space-y-1 text-xs selectable-text">
                  {order.items.map((item) => (
                    <div key={item.product.id} className="flex justify-between">
                      <span>
                        {item.quantity}x {item.product.name}
                      </span>
                      <span className="font-semibold">
                        R$ {(item.product.price * item.quantity).toFixed(2).replace('.', ',')}
                      </span>
                    </div>
                  ))}
                  <div className="border-t border-slate-200 pt-1.5 mt-1.5 flex justify-between font-bold text-slate-800">
                    <span>Total ({paymentLabel(order.paymentMethod)})</span>
                    <span>R$ {order.total.toFixed(2).replace('.', ',')}</span>
                  </div>
                </div>

                <a
                  href={`https://wa.me/${STORE_WHATSAPP}?text=${encodeURIComponent(
                    `Olá! Gostaria de falar sobre o meu pedido ${order.id}.`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 w-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-xs py-2 rounded-full transition-colors"
                >
                  <WhatsAppIcon className="w-3.5 h-3.5" />
                  <span>Dúvida sobre este pedido? Falar no WhatsApp</span>
                </a>
              </div>
            );
          })
        )}

        {finishedGuestOrders.length > 0 && (
          <div className="space-y-3 pt-2">
            <button
              type="button"
              onClick={() => setShowGuestFinished((v) => !v)}
              className="w-full flex items-center justify-between bg-white rounded-2xl px-4 py-3 border border-slate-100 text-sm font-bold text-slate-700"
            >
              <span>Pedidos finalizados ({finishedGuestOrders.length})</span>
              <ChevronRight
                className={`w-4 h-4 transition-transform ${showGuestFinished ? 'rotate-90' : ''}`}
              />
            </button>
            {showGuestFinished && (
              <div className="space-y-3 animate-tab-enter">
                {finishedGuestOrders.map((order) => (
                <div
                  key={order.id}
                  className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-2 transition-shadow hover:shadow-md"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-extrabold text-sm text-slate-800 selectable-text">
                        {order.id}
                      </span>
                      <p className="text-xs text-slate-400">{formatOrderWhen(order)}</p>
                    </div>
                    <span
                      className={`font-bold text-xs px-3 py-1 rounded-full ${order.status === 'Entregue'
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-200 text-slate-600'
                        }`}
                    >
                      {order.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    {order.items.map((i) => `${i.quantity}x ${i.product.name}`).join(', ')}
                  </p>
                  <p className="text-xs font-bold text-slate-800">
                    Total: R$ {order.total.toFixed(2).replace('.', ',')}
                  </p>
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleReorder(order)}
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-1.5 rounded-full active:scale-95 transition-all"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Pedir novamente</span>
                    </button>

                    {order.status === 'Entregue' && (
                      order.reviewed ? (
                        <button
                          type="button"
                          onClick={() => openReviewsCenter(null, 'list')}
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-full"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Pedido avaliado • Ver avaliações</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openReviewsCenter(order.id, 'rate')}
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-white bg-amber-500 hover:bg-amber-600 px-4 py-2 rounded-full shadow-xs active:scale-95 transition-all"
                        >
                          <Star className="w-3.5 h-3.5 fill-white" />
                          <span>Avaliar este pedido</span>
                        </button>
                      )
                    )}
                  </div>
                </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

        </div>

  {/* ABA 4: LOGIN / PAINEL ADMIN */ }
  {
    adminEntry && !adminUnlocked && (
      <form
        onSubmit={handleAdminLogin}
        className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 space-y-3 max-w-sm mx-auto"
      >
        <h2 className="font-extrabold text-lg text-slate-800 flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-amber-500" /> Acesso do Administrador
        </h2>
        {!firebaseReady && (
          <p className="text-xs text-rose-600">Firebase não configurado: confira o arquivo .env.</p>
        )}
        <input
          type="email"
          required
          autoComplete="username"
          value={adminEmail}
          onChange={(e) => setAdminEmail(e.target.value)}
          placeholder="E-mail do administrador"
          className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800"
        />
        <input
          type="password"
          required
          autoComplete="current-password"
          value={adminPassword}
          onChange={(e) => setAdminPassword(e.target.value)}
          placeholder="Senha"
          className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800"
        />
        {adminLoginError && <p className="text-xs text-rose-600">{adminLoginError}</p>}
        <button
          type="submit"
          disabled={!authReady}
          className="w-full bg-slate-800 text-white font-bold py-3 rounded-full text-sm disabled:opacity-50"
        >
          Entrar
        </button>
        <a href="/" className="block text-center w-full text-xs text-slate-400">
          Ir para a loja do cliente
        </a>
      </form>
    )
  }

  {
    adminEntry && adminUnlocked && (
      <div className="space-y-4">
        <ErrorBoundary compact>
          <Suspense fallback={<p className="text-center text-xs text-slate-400 py-6">Carregando painel...</p>}>
            <AdminPanel
          firebaseReady={firebaseReady}
          productsLoading={productsLoading}
          productsError={productsError}
          products={products}
          ordersToShowInAdmin={ordersToShowInAdmin}
          storeSettings={storeSettings}
          coupons={coupons}
          stockLogs={stockLogs}
          setStockLogs={setStockLogs}
          mergedStockLogs={mergedStockLogs}
          loadingStockLogs={loadingStockLogs}
          onRefreshStockLogs={loadStockLogs}
          pushPermission={pushPermission}
          enablingPush={enablingPush}
          isIos={isIos}
          isStandalone={isStandalone}
          onEnableAdminPush={() => void handleEnablePush('admin')}
          onShowIosInstallHelp={() => setShowIosInstallHelp(true)}
          onUpdateOrderStatus={updateOrderStatus}
          onEditDeliveryTrackingLink={openEditTrackingLink}
          notificationTarget={adminNotificationTarget}
          onNotificationTargetHandled={() => {
            setAdminNotificationTarget(null);
            try {
              sessionStorage.removeItem('dindin_admin_notification_target');
            } catch {
              // ignore
            }
          }}
          onExitAdmin={exitAdmin}
          adminMessage={adminMessage}
          setAdminMessage={setAdminMessage}
          initialSection={initialAdminSection}
          productionContent={
            <ErrorBoundary compact>
              <Suspense fallback={<p className="text-center text-xs text-slate-400 py-6">Carregando produção...</p>}>
                <ProductionPage embedded />
              </Suspense>
            </ErrorBoundary>
          }
        />
      </Suspense>
      </ErrorBoundary>
      </div>
    )
  }

  <div className="text-center pt-6">
    <button onClick={reopenConsent} className="text-[11px] text-slate-400 underline">
      Preferências de cookies
    </button>
  </div>
      </main >

    {/* Pop-up obrigatório: link de acompanhamento da entrega flash */}
  {
    trackingLinkDialog && (
      <div
        className="fixed inset-0 z-50 bg-slate-900/60 flex items-end sm:items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Link de acompanhamento da entrega"
        onClick={() => {
          if (!savingTrackingLink) setTrackingLinkDialog(null);
        }}
      >
        <div
          className="bg-white rounded-3xl p-5 w-full max-w-sm space-y-3 shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <h3 className="font-extrabold text-base text-slate-800">
            {trackingLinkDialog.mode === 'dispatch'
              ? 'Saiu pra entrega — cole o link da corrida'
              : 'Corrigir link de acompanhamento'}
          </h3>
          <p className="text-sm text-slate-600">
            {trackingLinkDialog.mode === 'dispatch'
              ? `Pedido ${trackingLinkDialog.orderId} (entrega flash): cole o link de acompanhamento da viagem da Uber, 99 ou outro serviço. O cliente recebe o botão "Acompanhe sua entrega" com esse link.`
              : `Pedido ${trackingLinkDialog.orderId}: cole o link correto de acompanhamento da viagem. O cliente passa a ver o link novo.`}
          </p>
          <label htmlFor="tracking-link-input" className="sr-only">
            Link de acompanhamento da viagem
          </label>
          <input
            id="tracking-link-input"
            type="url"
            inputMode="url"
            autoComplete="off"
            autoFocus
            placeholder="https://… link da Uber/99"
            value={trackingLinkInput}
            aria-invalid={Boolean(trackingLinkError)}
            onChange={(e) => {
              setTrackingLinkInput(e.target.value);
              setTrackingLinkError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void confirmTrackingLink();
              }
            }}
            className={`w-full bg-slate-50 border rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400 ${
              trackingLinkError ? 'border-rose-400' : 'border-slate-200'
            }`}
          />
          {trackingLinkError && (
            <p role="alert" className="text-xs text-rose-600 font-semibold">
              {trackingLinkError}
            </p>
          )}
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={savingTrackingLink}
              onClick={() => setTrackingLinkDialog(null)}
              className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-2.5 rounded-full text-sm disabled:opacity-50"
            >
              Voltar
            </button>
            <button
              type="button"
              disabled={savingTrackingLink}
              onClick={() => void confirmTrackingLink()}
              className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-full text-sm disabled:opacity-50"
            >
              {savingTrackingLink
                ? 'Salvando...'
                : trackingLinkDialog.mode === 'dispatch'
                  ? 'Salvar e marcar saiu'
                  : 'Salvar link'}
            </button>
          </div>
        </div>
      </div>
    )
  }

    {/* Página de encomenda para festa/evento */}
    {isEncomendaOpen && (
      <Suspense fallback={null}>
        <EncomendaPage
          initialName={profile.name}
          initialWhatsapp={profile.whatsapp}
          initialCep={profile.cep}
          initialNumber={profile.number}
          initialStreet={profile.street}
          initialNeighborhood={profile.neighborhood}
          initialCity={profile.city}
          storeOpen={storeSettings.open}
          closedMessage={storeSettings.closedMessage}
          onClose={() => setIsEncomendaOpen(false)}
          onSubmit={handleSubmitEncomenda}
        />
      </Suspense>
    )}

    {/* Modal de detalhes do produto */}
    {selectedProduct && (() => {
      const modalQty = getProductQty(selectedProduct.id);
      const modalStock = stockOf(selectedProduct.id);
      const modalSoldOut = modalStock <= 0 || !selectedProduct.available;
      return (
        <div
          className="fixed inset-0 z-50 safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
          onClick={() => setSelectedProductId(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-modal-title"
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-3xl max-w-md lg:max-w-2xl w-full overflow-hidden shadow-2xl max-h-[90dvh] flex flex-col animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative h-64 sm:h-72 bg-slate-100 shrink-0">
              <ProductMediaCarousel
                items={[
                  { type: 'image', url: selectedProduct.image },
                  ...(selectedProduct.media ?? []),
                ]}
                alt={selectedProduct.name}
                dimmed={modalSoldOut}
              />
              <button
                type="button"
                onClick={() => void handleShare(selectedProduct)}
                aria-label={`Compartilhar ${selectedProduct.name}`}
                title="Compartilhar produto"
                className="absolute top-3 right-14 z-10 bg-white hover:bg-slate-100 text-slate-800 p-2 rounded-full shadow-md transition-colors"
              >
                <Share2 className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => setSelectedProductId(null)}
                aria-label="Fechar detalhes do produto"
                className="absolute top-3 right-3 z-10 bg-white hover:bg-slate-100 text-slate-800 p-2 rounded-full shadow-md transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
              {selectedProduct.badge && (
                <span className="pointer-events-none absolute top-3 left-3 z-10 bg-rose-500 text-white text-xs font-bold px-3 py-1 rounded-full shadow">
                  {selectedProduct.badge}
                </span>
              )}
              {modalSoldOut ? (
                <span className="pointer-events-none absolute bottom-3 left-3 z-10 bg-slate-800 text-white text-xs font-bold px-3 py-1 rounded-full shadow">
                  Esgotado
                </span>
              ) : modalStock <= 5 ? (
                <span className="pointer-events-none absolute bottom-3 left-3 z-10 bg-amber-500 text-white text-xs font-bold px-3 py-1 rounded-full shadow">
                  {lowStockLabel(modalStock)}
                </span>
              ) : null}
            </div>

            <div className="p-4 sm:p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 space-y-3.5 sm:space-y-4 overflow-y-auto">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  {selectedProduct.category && (
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wide text-rose-500">
                      {selectedProduct.category}
                    </span>
                  )}
                  <h3
                    id="product-modal-title"
                    className="font-extrabold text-base sm:text-lg text-slate-800 leading-snug break-words"
                  >
                    {selectedProduct.name}
                  </h3>
                </div>
                <span className="font-extrabold text-lg sm:text-xl text-rose-600 shrink-0 whitespace-nowrap">
                  R$ {selectedProduct.price.toFixed(2).replace('.', ',')}
                </span>
              </div>

              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed whitespace-pre-line break-words">
                {selectedProduct.description || 'Sem descrição detalhada.'}
              </p>

              {isCombo(selectedProduct) && (
                <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3">
                  <p className="text-xs font-bold text-rose-700 mb-0.5">Itens do combo</p>
                  <p className="text-xs text-rose-600 leading-relaxed break-words">
                    {comboIncludes(selectedProduct, products)}
                  </p>
                </div>
              )}

              {!modalSoldOut && (
                <p className="text-xs text-slate-500">
                  Disponível em estoque: <strong>{modalStock}</strong>{' '}
                  {modalStock === 1 ? 'unidade' : 'unidades'}
                </p>
              )}

              <div className="pt-2 border-t border-slate-100">
                {modalSoldOut ? (
                  <button
                    type="button"
                    disabled
                    className="w-full bg-slate-200 text-slate-500 font-bold py-3.5 rounded-full text-sm disabled:cursor-not-allowed"
                  >
                    Produto esgotado
                  </button>
                ) : modalQty === 0 ? (
                  <button
                    type="button"
                    onClick={() => addToCart(selectedProduct)}
                    className="w-full bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 active:scale-[0.99] text-white font-bold py-3.5 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-2 text-sm transition-all"
                  >
                    <ShoppingBag className="w-4 h-4" />
                    <span>Adicionar ao carrinho</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-3 bg-rose-50 border border-rose-200 rounded-full px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => updateQuantity(selectedProduct.id, -1)}
                        aria-label="Remover uma unidade"
                        className="text-rose-600 hover:bg-rose-200 rounded-full p-1 transition-colors"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="text-sm font-extrabold text-rose-700 min-w-[20px] text-center">
                        {modalQty}
                      </span>
                      <button
                        type="button"
                        disabled={!canAddOne(selectedProduct.id)}
                        onClick={() => updateQuantity(selectedProduct.id, 1)}
                        aria-label={canAddOne(selectedProduct.id) ? 'Adicionar uma unidade' : 'Limite de estoque atingido'}
                        title={canAddOne(selectedProduct.id) ? 'Adicionar uma unidade' : 'Limite de estoque atingido'}
                        className="text-rose-600 hover:bg-rose-200 rounded-full p-2 -m-1 transition-colors disabled:opacity-30 disabled:grayscale disabled:cursor-not-allowed disabled:hover:bg-transparent"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedProductId(null);
                        setActiveTab('cart');
                      }}
                      className="flex-1 bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 text-white font-bold py-3.5 px-4 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-1.5 text-sm transition-all"
                    >
                      <ShoppingBag className="w-4 h-4" />
                      <span>Ver carrinho</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    })()
  }
  {/* Modal de instrução de instalação no iPhone/iPad (Safari) */ }
  {
    showIosInstallHelp && (
      <div className="fixed inset-0 z-50 safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
        <div className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto animate-sheet-up">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-base text-slate-800">
              Instalar no iPhone / iPad
            </h3>
            <button
              type="button"
              onClick={() => setShowIosInstallHelp(false)}
              aria-label="Fechar"
            >
              <X className="w-5 h-5 text-slate-400" />
            </button>
          </div>
          {isInAppBrowser && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-900 space-y-1">
              <p className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Você abriu o site dentro de outro app</span>
              </p>
              <p className="leading-relaxed">
                O navegador interno (WhatsApp, Instagram, etc.) bloqueia a instalação. Toque no ícone{' '}
                <strong>•••</strong> ou de <strong>Compartilhar</strong> e escolha{' '}
                <strong>Abrir no Safari</strong> primeiro!
              </p>
            </div>
          )}

          <p className="text-xs text-slate-600 leading-relaxed">
            No Safari (navegador normal, fora da aba anônima), siga estes 2 passos rápidos:
          </p>
          <ol className="text-xs text-slate-700 space-y-2.5 bg-slate-50 rounded-2xl p-3.5">
            <li className="flex items-center gap-2">
              <span className="font-extrabold text-rose-500">1.</span>
              <span>
                Toque no ícone <strong>Compartilhar</strong>{' '}
                <Share className="w-3.5 h-3.5 inline text-rose-500" /> na barra inferior do Safari.
              </span>
            </li>
            <li className="flex items-center gap-2">
              <span className="font-extrabold text-rose-500">2.</span>
              <span>
                Role para baixo e toque em <strong>Adicionar à Tela de Início</strong>.
              </span>
            </li>
          </ol>
          <button
            type="button"
            onClick={() => setShowIosInstallHelp(false)}
            className="w-full bg-rose-500 text-white font-bold py-2.5 rounded-full text-xs"
          >
            Entendi
          </button>
        </div>
      </div>
    )
  }

  {/* Aviso de estoque / notificações */ }
  {
    stockNotice && (
      <div
        role="alert"
        className="fixed safe-toast-top inset-x-3 z-50 max-w-md mx-auto bg-slate-800/95 backdrop-blur-md text-white text-xs sm:text-sm font-semibold rounded-2xl px-4 py-3 shadow-xl text-center break-words leading-snug animate-toast-slide"
      >
        {stockNotice}
      </div>
    )
  }

  {/* Lembrete insistente flutuante de avaliação */}
  {
    reviewReminderToast && !stockNotice && pendingReviewOrders.length > 0 && (
      <div
        role="status"
        className="fixed safe-toast-top inset-x-3 z-50 max-w-md mx-auto bg-amber-500/95 backdrop-blur-md text-white text-xs sm:text-sm font-bold rounded-2xl px-4 py-3 shadow-xl flex items-center justify-between gap-3 animate-toast-slide"
      >
        <button
          type="button"
          onClick={() => openReviewsCenter(pendingReviewOrders[0].id, 'rate')}
          className="text-left flex-1 flex items-center gap-2 min-w-0"
        >
          <Star className="w-4 h-4 fill-white shrink-0" />
          <span className="leading-snug break-words">{reviewReminderToast}</span>
        </button>
        <button
          type="button"
          onClick={() => setReviewReminderToast('')}
          aria-label="Dispensar lembrete"
          className="p-1 rounded-full hover:bg-white/20 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    )
  }

  {/* Aviso de cookies */ }
  {
    consent === null && (
      <div
        role="region"
        aria-label="Preferências de cookies"
        className="fixed safe-cookie-bottom inset-x-3 z-40 max-w-md mx-auto bg-white/95 dark:bg-slate-800/95 backdrop-blur-md rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-3 animate-sheet-up"
      >
        <p className="text-xs text-slate-600 dark:text-slate-200 leading-relaxed">
          🍪 Posso lembrar de você neste aparelho? Se <strong>aceitar</strong>, guardo seu nome,
          WhatsApp, endereço, carrinho e pedidos para agilizar os próximos pedidos. Se tocar em{' '}
          <strong>Agora não</strong>, nada disso fica salvo neste aparelho (o tema escolhido
          continua valendo) — só uso o essencial para concluir e acompanhar o pedido que você
          fizer.
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => handleConsent('declined')}
            className="flex-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-100 font-semibold py-2.5 rounded-full text-xs"
          >
            Agora não
          </button>
          <button
            type="button"
            onClick={() => handleConsent('accepted')}
            className="flex-1 bg-rose-500 text-white font-bold py-2.5 rounded-full text-xs"
          >
            Aceitar
          </button>
        </div>
      </div>
    )
  }

  {/* Total recalculado pelo servidor divergiu do exibido (A15) */}
  {
    totalDivergence && (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="total-divergence-title"
        className="fixed inset-0 z-[70] safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
      >
        <div className="bg-white dark:bg-slate-800 rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl border border-slate-200 dark:border-slate-700 animate-sheet-up">
          <div className="space-y-1.5">
            <h3
              id="total-divergence-title"
              className="font-extrabold text-base text-slate-800 dark:text-slate-100 flex items-center gap-2"
            >
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
              O total foi recalculado
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed selectable-text">
              Seu pedido <strong>{totalDivergence.order.id}</strong> já foi registrado, mas o
              valor final ficou diferente do que estava na tela (o frete/preço é conferido no
              servidor ao fechar). Na tela estava{' '}
              <strong>{formatBRL(totalDivergence.displayedTotal)}</strong> e o total real do
              pedido é <strong>{formatBRL(totalDivergence.order.total)}</strong>
              {typeof totalDivergence.order.deliveryFee === 'number'
                ? ` (frete de ${formatBRL(totalDivergence.order.deliveryFee)})`
                : ''}
              .
            </p>
            {divergenceError && (
              <p role="alert" className="text-xs text-rose-600 font-semibold">
                {divergenceError}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => finishPlacedOrder(totalDivergence.order)}
              className="w-full bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 text-white font-bold py-3 rounded-full shadow-lg shadow-rose-200 text-sm"
            >
              {totalDivergence.order.checkoutUrl
                ? `Continuar para pagamento de ${formatBRL(totalDivergence.order.total)}`
                : `Entendi, ver pedido de ${formatBRL(totalDivergence.order.total)}`}
            </button>
            <button
              type="button"
              disabled={cancellingOrderId === totalDivergence.order.id}
              onClick={() => {
                const order = totalDivergence.order;
                setCancellingOrderId(order.id);
                setDivergenceError('');
                void cancelOrderOnServer(order.id, 'cancel')
                  .then(() => {
                    setGuestOrders((prev) =>
                      prev.map((o) => (o.id === order.id ? { ...o, status: 'Cancelado' } : o))
                    );
                    writePendingAttempt(null);
                    setTotalDivergence(null);
                    showStockNotice(
                      'Pedido cancelado. Seu carrinho continua como estava para você revisar.'
                    );
                  })
                  .catch((err) =>
                    setDivergenceError(
                      err instanceof Error
                        ? `Não foi possível cancelar: ${err.message} O pedido continua registrado pelo valor real acima.`
                        : 'Não foi possível cancelar agora. O pedido continua registrado pelo valor real acima.'
                    )
                  )
                  .finally(() => setCancellingOrderId(''));
              }}
              className="w-full bg-white dark:bg-slate-700 border border-rose-200 dark:border-slate-600 text-rose-600 dark:text-rose-300 font-semibold py-2.5 rounded-full text-xs disabled:opacity-50"
            >
              {cancellingOrderId === totalDivergence.order.id
                ? 'Cancelando...'
                : 'Cancelar este pedido'}
            </button>
          </div>
        </div>
      </div>
    )
  }


  {/* Aba lateral de configurações do cliente (menu hambúrguer):
      desliza da direita para a esquerda; WhatsApp em bolinha no final. */}
  {!adminEntry && (
    <div
      className={`fixed inset-0 z-50 ${drawerOpen ? '' : 'pointer-events-none'}`}
      aria-hidden={!drawerOpen}
    >
      <div
        className={`absolute inset-0 bg-slate-900/50 transition-opacity duration-300 ${drawerOpen ? 'opacity-100' : 'opacity-0'}`}
        onClick={() => setDrawerOpen(false)}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Configurações"
        className={`absolute top-0 right-0 h-full w-72 max-w-[85vw] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-300 ease-out ${drawerOpen ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <h2 className="font-extrabold text-base text-slate-800 dark:text-slate-100">Configurações</h2>
          <button
            type="button"
            ref={drawerCloseRef}
            onClick={() => setDrawerOpen(false)}
            aria-label="Fechar configurações"
            className="p-2 -m-1 rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 space-y-5 overflow-y-auto">
          <section aria-label="Tema">
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-2">Tema</p>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Escolher tema">
              <button
                type="button"
                aria-pressed={theme === 'light'}
                onClick={() => setTheme('light')}
                className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border ${theme === 'light' ? 'bg-amber-100 border-amber-300 text-amber-900' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                <Sun className="w-4 h-4" /> Claro
              </button>
              <button
                type="button"
                aria-pressed={theme === 'dark'}
                onClick={() => setTheme('dark')}
                className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border ${theme === 'dark' ? 'bg-indigo-600 border-indigo-500 text-white dark:bg-indigo-500/25 dark:border-indigo-400/60 dark:text-indigo-100' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                <Moon className="w-4 h-4" /> Escuro
              </button>
            </div>
          </section>

          <section aria-label="Notificações">
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-2">Notificações</p>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Receber notificações">
              <button
                type="button"
                aria-pressed={notifState === 'on'}
                disabled={enablingPush || notifState === 'blocked' || notifState === 'unsupported'}
                onClick={() => void toggleNotifications(true)}
                className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border disabled:opacity-40 ${notifState === 'on' ? 'bg-emerald-100 border-emerald-300 text-emerald-900' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                <Bell className="w-4 h-4" /> Receber
              </button>
              <button
                type="button"
                aria-pressed={notifState === 'off'}
                disabled={enablingPush}
                onClick={() => void toggleNotifications(false)}
                className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border disabled:opacity-40 ${notifState === 'off' ? 'bg-rose-100 border-rose-300 text-rose-900' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                <BellOff className="w-4 h-4" /> Não receber
              </button>
            </div>
            {notifState === 'blocked' && (
              <p className="text-[11px] text-rose-600 mt-2 leading-relaxed">
                As notificações estão bloqueadas nas configurações do navegador. Libere por lá
                para conseguir ativar aqui.
              </p>
            )}
            {notifState === 'unsupported' && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                Este navegador não suporta notificações. No iPhone/iPad, instale o aplicativo na
                Tela de Início para ativar.
              </p>
            )}
            {notifState === 'ask' && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                Toque em "Receber" e confirme a permissão do navegador.
              </p>
            )}
          </section>

          <section aria-label="Som da notificação">
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-2">Som da notificação</p>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Som da notificação">
              <button
                type="button"
                aria-pressed={notifSound}
                onClick={() => toggleNotifSound(true)}
                className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border ${notifSound ? 'bg-emerald-100 border-emerald-300 text-emerald-900' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                <Volume2 className="w-4 h-4" /> Com som
              </button>
              <button
                type="button"
                aria-pressed={!notifSound}
                onClick={() => toggleNotifSound(false)}
                className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border ${!notifSound ? 'bg-rose-100 border-rose-300 text-rose-900' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                <VolumeX className="w-4 h-4" /> Sem som
              </button>
            </div>
          </section>
        </div>

        {showInstallButton && (
          <div className="px-5 pt-5">
            <section aria-label="Instalar aplicativo">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-2">Aplicativo</p>
              <button
                type="button"
                onClick={() => void handleInstallApp()}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-2xl text-sm font-bold border bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-400/40 text-rose-700 dark:text-rose-200"
              >
                <Download className="w-4 h-4" /> Instalar app
              </button>
            </section>
          </div>
        )}

        <div className="mt-auto px-5 pb-6 pt-4 flex justify-center">
          <a
            href={STORE_WHATSAPP_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Falar com a loja no WhatsApp"
            title="Falar com a loja no WhatsApp"
            className="w-14 h-14 rounded-full bg-emerald-500 hover:bg-emerald-600 text-white flex items-center justify-center shadow-lg active:scale-95 transition-all"
          >
            <WhatsAppIcon className="w-7 h-7" />
          </a>
        </div>
      </aside>
    </div>
  )}

  {/* Barra de Navegação Inferior Fixa — só na loja do cliente */ }
  {!adminEntry && (
      <nav className="fixed bottom-0 inset-x-0 z-30 safe-bottom-bar bg-white/90 backdrop-blur-lg border-t border-slate-200 rounded-t-3xl shadow-lg overflow-hidden">
        <div className="max-w-4xl lg:max-w-7xl mx-auto grid grid-cols-3 lg:px-8">
          <button
            type="button"
            onClick={() => setActiveTab('shop')}
            className={`w-full py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-[11px] sm:text-xs font-semibold cursor-pointer transition-all duration-200 hover:bg-slate-100/70 active:scale-95 dark:hover:bg-slate-700/40 ${activeTab === 'shop' ? 'text-rose-500' : 'text-slate-400'
              }`}
          >
            <Store className={`w-5 h-5 transition-transform duration-200 ${activeTab === 'shop' ? '-translate-y-0.5 scale-110' : ''}`} />
            <span>Início</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('cart')}
            className={`w-full py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-[11px] sm:text-xs font-semibold cursor-pointer transition-all duration-200 hover:bg-slate-100/70 active:scale-95 dark:hover:bg-slate-700/40 ${activeTab === 'cart' ? 'text-rose-500' : 'text-slate-400'
              }`}
          >
            <span className="relative inline-flex">
              <ShoppingBag className={`w-5 h-5 transition-transform duration-200 ${activeTab === 'cart' ? '-translate-y-0.5 scale-110' : ''}`} />
              {totalItems > 0 && (
                <span
                  key={totalItems}
                  className="absolute -top-1.5 -right-2 bg-rose-500 text-white text-[10px] font-bold min-w-[16px] h-4 px-1 rounded-full flex items-center justify-center animate-pop-badge"
                >
                  {totalItems}
                </span>
              )}
            </span>
            <span>Carrinho</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('orders')}
            className={`w-full py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-[11px] sm:text-xs font-semibold cursor-pointer transition-all duration-200 hover:bg-slate-100/70 active:scale-95 dark:hover:bg-slate-700/40 ${activeTab === 'orders' ? 'text-rose-500' : 'text-slate-400'
              }`}
          >
            <Package className={`w-5 h-5 transition-transform duration-200 ${activeTab === 'orders' ? '-translate-y-0.5 scale-110' : ''}`} />
            <span>Pedidos</span>
          </button>
        </div>
      </nav>
  )}

      {/* Popup de nova versão disponível */}
      {updateAvailable && !updateDismissed && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="update-dialog-title"
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
        >
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl border border-slate-200 text-center animate-sheet-up">
            <div className="mx-auto w-12 h-12 rounded-full bg-rose-50 text-rose-500 flex items-center justify-center">
              <RefreshCw className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h3 id="update-dialog-title" className="font-extrabold text-base text-slate-800">
                Atualização disponível
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Uma nova versão da página está disponível, recarregue para atualizar!
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleReloadUpdate()}
              className="w-full bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 active:scale-[0.99] text-white font-bold py-3 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-2 text-sm transition-all"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Atualizar agora</span>
            </button>
            <button
              type="button"
              onClick={() => setUpdateDismissed(true)}
              className="w-full bg-white border border-slate-200 text-slate-600 font-semibold py-2.5 rounded-full text-xs"
            >
              Depois (continuar nesta versão)
            </button>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        <FeedbackModal
          open={isFeedbackOpen}
          onClose={() => setIsFeedbackOpen(false)}
          defaultName={profile.name}
        />

        <ReviewsModal
          open={isReviewsOpen}
          onClose={() => setIsReviewsOpen(false)}
          defaultName={profile.name}
          pendingOrders={pendingReviewOrders}
          products={products}
          initialOrderId={reviewTargetOrderId}
          initialTab={reviewInitialTab}
          onOrderReviewed={handleOrderReviewed}
        />
      </Suspense>

      {/* Loja fechada: popup sobrepondo TUDO, app desfocado atrás, sem
          nada para confirmar e sem como fechar — só reabrindo a loja
          (some sozinho pelo onSnapshot de settings/store). Vale para
          todas as abas do cliente; no admin nunca aparece. */}
      {storeClosedOverlay && (
        <div
          ref={closedOverlayRef}
          tabIndex={-1}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="loja-fechada-titulo"
          aria-describedby="loja-fechada-mensagem"
          data-testid="loja-fechada-overlay"
          className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-md outline-none"
          onClickCapture={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onTouchMoveCapture={(e) => e.preventDefault()}
        >
          <div className="w-full max-w-md rounded-3xl border border-amber-500/70 bg-[#2a1e05] px-5 py-5 shadow-2xl flex items-start gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p id="loja-fechada-titulo" className="font-extrabold text-base text-amber-300">
                Loja temporariamente fechada
              </p>
              <p id="loja-fechada-mensagem" className="text-sm text-amber-100/90 leading-relaxed">
                {storeSettings.closedMessage ||
                  'Estamos fechados no momento! Voltamos em breve com dindins fresquinhos.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
