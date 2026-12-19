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
  User as UserIcon,
  ShieldCheck,
  Sun,
  Moon,
  X,
  ExternalLink,
  AlertTriangle,
  XCircle,
  Bell,
  Download,
  Share,
  RefreshCw,
  Share2,
  Star,
  Tag,
  Calendar,
  Zap,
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
import { OUT_OF_STOCK_MSG, checkCart, comboIncludes, isCombo, unitsAvailable } from './stock';
import { INITIAL_PRODUCTS } from './data/mockProducts';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth, firebaseReady } from './firebase';
import { subscribeProducts } from './services/productService';
import {
  addDaysToDateStr,
  calculateShippingByCep,
  getAvailableNightSlots,
  getFortalezaTodayInfo,
  lookupAddressByCep,
  NIGHT_DELIVERY_SLOTS,
  type ShippingResult,
} from './services/shippingService';
import {
  updateOrderStatusInFirestore,
  subscribeAllOrders,
  fetchMyOrdersFromServer,
  placeOrderOnServer,
  cancelOrderOnServer,
  sweepExpiredOnServer,
  validateCouponOnServer,
  OrderError,
  type ValidatedCouponResult,
} from './services/orderService';
import { notifyOrder } from './services/notifyService';
import {
  enablePushForAdmin,
  enablePushForGuest,
  isPushSupported,
  registerServiceWorker,
  sendPushStatusUpdate,
  syncAdminPushSubscription,
  syncExistingPushSubscription,
  unregisterAdminPushSubscription,
} from './services/pushService';
import { isFinalStatus, normalizeOrder } from './orderStatus';
import { ProductMediaCarousel } from './components/ProductMediaCarousel';
import {
  getLocalGuestIdSync,
  persistProfileLocally,
  resolveDeviceSession,
  syncDeviceSessionProfile,
} from './services/deviceSessionService';
import { fetchStockLogs, mergeStockLogsWithOrders } from './services/stockLogService';
import { DEFAULT_STORE_SETTINGS, subscribeStoreSettings } from './services/storeSettingsService';
import { normalizeCouponCode, subscribeCoupons } from './services/couponService';

const FeedbackModal = lazy(() =>
  import('./components/FeedbackModal').then((m) => ({ default: m.FeedbackModal }))
);
const ReviewsModal = lazy(() =>
  import('./components/ReviewsModal').then((m) => ({ default: m.ReviewsModal }))
);
const AdminPanel = lazy(() =>
  import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel }))
);

const CART_KEY = 'dindin_cart';
const CONSENT_KEY = 'dindin_cookie_consent';
const SAVED_KEYS = [
  'dindin_guest_id',
  'dindin_customer_profile',
  'dindin_orders',
  'dindin_theme',
];
type Consent = 'accepted' | 'declined' | null;
type Theme = 'light' | 'dark';

const ADMIN_UID = import.meta.env.VITE_ADMIN_UID as string | undefined;
const expireRequested = new Set<string>(); // evita pedir a mesma expiração várias vezes

const newOrderId = () => 'PED-' + Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, '0');

// Nome da forma de pagamento em português (nunca mostrar "CASH" / "CREDIT_CARD")
const PAYMENT_LABELS: Record<Order['paymentMethod'], string> = {
  pix: 'Pix',
  credit_card: 'Cartão de crédito',
  cash: 'Dinheiro',
};
const paymentLabel = (method: string): string =>
  PAYMENT_LABELS[method as Order['paymentMethod']] ?? method;

function readSaved<T>(key: string, allowed: boolean, fallback: T): T {
  if (!allowed) return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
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

export function App() {
  // Consentimento de cookies
  const [consent, setConsent] = useState<Consent>(() => {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === 'accepted' || v === 'declined' ? v : null;
  });
  const saveAllowed = consent === 'accepted';

  // Identificador do dispositivo (sincronizado entre localStorage, cookie, IndexedDB e servidor)
  const [guestId, setGuestId] = useState<string>(() => getLocalGuestIdSync());

  // Aba ativa (inicializada a partir da URL caso venha de notificação push ou #admin)
  const [activeTab, setActiveTab] = useState<'shop' | 'cart' | 'orders' | 'admin'>(() => {
    if (typeof window === 'undefined') return 'shop';
    if (window.location.hash === '#admin') return 'admin';
    const params = new URLSearchParams(window.location.search.replace(/\?/g, '&'));
    if (params.get('order_id')) return 'orders';
    const tabParam = params.get('tab');
    if (tabParam === 'orders' || tabParam === 'admin') return tabParam;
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
    if (guestId) void syncExistingPushSubscription(guestId);

    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    if (tabParam === 'orders' || tabParam === 'admin') {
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
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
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
  }, [guestId]);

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
    if (enablingPush) return;
    setEnablingPush(true);
    try {
      const activeGuestId = guestId || (await resolveDeviceSession()).guestId;
      if (!guestId) setGuestId(activeGuestId);
      const res =
        mode === 'admin'
          ? await enablePushForAdmin(activeGuestId)
          : await enablePushForGuest(activeGuestId);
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
    } finally {
      setEnablingPush(false);
    }
  };

  // Tema claro/escuro
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = saveAllowed ? localStorage.getItem('dindin_theme') : null;
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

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
  const [shopFilter, setShopFilter] = useState<'all' | 'available' | 'Gourmet' | 'Combos'>('all');
  const [cart, setCart] = useState<CartItem[]>(() => readSaved<CartItem[]>(CART_KEY, true, []));
  const [selectedProductId, setSelectedProductId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('produto');
  });

  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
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
    readSaved<CustomerProfile>('dindin_customer_profile', saveAllowed, {
      guestId,
      name: '',
      whatsapp: '',
      cep: '',
      street: '',
      neighborhood: '',
      city: 'João Pessoa - PB',
      number: '',
      complement: '',
      distanceKm: 0,
    })
  );

  useEffect(() => {
    let active = true;
    void resolveDeviceSession(getLocalGuestIdSync()).then((session) => {
      if (!active) return;
      setGuestId(session.guestId);
      setProfile((prev) => {
        const hasLocal = Boolean(prev.name.trim() || prev.whatsapp.trim());
        if (session.profile && !hasLocal) {
          return { ...prev, ...session.profile, guestId: session.guestId };
        }
        return prev.guestId === session.guestId ? prev : { ...prev, guestId: session.guestId };
      });
    });
    return () => {
      active = false;
    };
  }, []);

  // Frete, Modalidade (Flash moto / Agendada noite / Retirada), Cupom e Checkout
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>('flash');
  const pickupMode = deliveryMode === 'pickup';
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
  const [checkoutError, setCheckoutError] = useState<string>('');

  // Pedidos do cliente e pedidos globais do admin
  const [guestOrders, setGuestOrders] = useState<Order[]>(() =>
    readSaved<Order[]>('dindin_orders', true, []).map(normalizeOrder)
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
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // ignore quota
    }
  }, [cart]);

  useEffect(() => {
    localStorage.setItem('dindin_orders', JSON.stringify(guestOrders));
  }, [guestOrders]);

  useEffect(() => {
    if (!saveAllowed) return;
    localStorage.setItem('dindin_customer_profile', JSON.stringify(profile));
    if (!guestId) return;
    const timer = window.setTimeout(() => {
      void syncDeviceSessionProfile(guestId, { ...profile, guestId });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [profile, saveAllowed, guestId]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    if (saveAllowed) localStorage.setItem('dindin_theme', theme);
  }, [theme, saveAllowed]);

  // Ao abrir o site: libera o estoque de pedidos Pix/cartão vencidos e não pagos
  useEffect(() => {
    if (firebaseReady) void sweepExpiredOnServer();
  }, []);

  // Suporte opcional via hash #admin
  useEffect(() => {
    const sync = () => {
      if (window.location.hash === '#admin') setActiveTab('admin');
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  // Retorno da InfinitePay após pagamento
  useEffect(() => {
    const params = new URLSearchParams(window.location.search.replace(/\?/g, '&'));
    const returnedOrderId = params.get('order_id');
    const isPaid = params.get('paid') === '1';

    if (returnedOrderId) {
      if (isPaid && firebaseReady) {
        void notifyOrder(returnedOrderId, {
          transactionNsu: params.get('transaction_nsu') || '',
          slug: params.get('slug') || params.get('invoice_slug') || '',
        });
      }
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  const handleConsent = (choice: 'accepted' | 'declined') => {
    localStorage.setItem(CONSENT_KEY, choice);
    if (choice === 'declined') {
      SAVED_KEYS.filter((k) => k !== 'dindin_guest_id' && k !== 'dindin_orders').forEach((k) =>
        localStorage.removeItem(k)
      );
      void persistProfileLocally(null);
      if (guestId) void syncDeviceSessionProfile(guestId, null);
    } else if (guestId) {
      void syncDeviceSessionProfile(guestId, { ...profile, guestId });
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
    return subscribeStoreSettings(setStoreSettings);
  }, []);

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

  // Busca pedidos do próprio dispositivo via API autenticada pelo cookie HttpOnly / assinatura
  useEffect(() => {
    if (!firebaseReady || !guestId) return;
    let active = true;
    void fetchMyOrdersFromServer().then((list) => {
      if (active && list) setGuestOrders(list);
    });
    const onFocus = () => {
      void fetchMyOrdersFromServer().then((list) => {
        if (active && list) setGuestOrders(list);
      });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [guestId]);

  const hasActiveGuestOrders = guestOrders.some((o) => !isFinalStatus(o.status));
  useEffect(() => {
    if (!firebaseReady || !guestId) return;
    if (!hasActiveGuestOrders && activeTab !== 'orders') return;
    const timer = window.setInterval(() => {
      void fetchMyOrdersFromServer().then((list) => {
        if (list) setGuestOrders(list);
      });
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [guestId, hasActiveGuestOrders, activeTab]);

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
    void syncAdminPushSubscription(guestId);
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
  }, [adminUnlocked, guestId]);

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
    window.location.hash = '';
    setActiveTab('shop');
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
            return;
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
        }
      }

      try {
        await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(`${shareText}\n${shareUrl}`);
      showStockNotice(
        product
          ? 'Detalhes e link do sabor copiados! Agora é só colar e compartilhar.'
          : 'Link da loja copiado! Agora é só colar e compartilhar.'
      );
    } catch {
      showStockNotice(`Compartilhe este link: ${shareUrl}`);
    }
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

  const cartProblem = submittingOrder
    ? ({ ok: true } as const)
    : checkCart(
        cart.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
        products
      );
  const subtotal = cart.reduce((acc, item) => acc + item.product.price * item.quantity, 0);
  const totalItems = cart.reduce((acc, item) => acc + item.quantity, 0);
  const effectiveShippingFee = pickupMode ? 0 : deliveryFee;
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

  const availableNightSlots = useMemo(() => getAvailableNightSlots(scheduledDate), [scheduledDate]);
  const fortalezaToday = getFortalezaTodayInfo().dateStr;
  const maxScheduleDate = addDaysToDateStr(fortalezaToday, 14);

  const handleSelectDeliveryMode = (mode: DeliveryMode) => {
    setDeliveryMode(mode);
    setCepError('');
    setCheckoutError('');
    if (mode === 'pickup') {
      setDeliveryFee(0);
      if (
        appliedCoupon &&
        (appliedCoupon.type === 'free_shipping' ||
          appliedCoupon.type === 'shipping_percent' ||
          appliedCoupon.type === 'shipping_fixed')
      ) {
        setAppliedCoupon(null);
        setCouponError('Cupom de frete removido porque você selecionou retirada no local.');
      }
      return;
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

    if (cepCalculated && shippingQuote) {
      const nextFee = mode === 'flash' ? shippingQuote.flashFee : shippingQuote.normalFee;
      setDeliveryFee(nextFee);
      if (
        nextFee <= 0 &&
        appliedCoupon &&
        (appliedCoupon.type === 'shipping_percent' || appliedCoupon.type === 'shipping_fixed')
      ) {
        setAppliedCoupon(null);
        setCouponError('O frete deste endereço já é grátis na entrega agendada; o cupom exclusivo de frete foi removido.');
      }
    }
  };

  // Cálculo de Frete (exige número da casa/apto antes de calcular distância no mapa)
  const handleCalculateCep = async () => {
    if (pickupMode) return;
    setCepError('');
    const cleanCep = profile.cep.replace(/\D/g, '');
    if (cleanCep.length !== 8) {
      setCepError('CEP inválido. Digite os 8 números.');
      setCepCalculated(false);
      return;
    }
    if (!profile.number.trim()) {
      setCepError('Informe o número da casa ou apartamento antes de calcular o frete.');
      setCepCalculated(false);
      return;
    }
    setLoadingCep(true);
    try {
      const result = await calculateShippingByCep({
        cep: profile.cep,
        number: profile.number,
        deliveryMode: deliveryMode === 'scheduled' ? 'scheduled' : 'flash',
        street: profile.street,
        neighborhood: profile.neighborhood,
        city: profile.city,
      });
      setProfile((prev) => ({
        ...prev,
        street: result.street,
        neighborhood: result.neighborhood,
        city: result.city,
        distanceKm: result.distanceKm,
      }));
      setShippingQuote(result);
      setDeliveryFee(result.fee);
      setMapsRouteUrl(result.mapsUrl || '');
      setCepCalculated(true);
      if (
        result.fee <= 0 &&
        appliedCoupon &&
        (appliedCoupon.type === 'shipping_percent' || appliedCoupon.type === 'shipping_fixed')
      ) {
        setAppliedCoupon(null);
        setCouponError('O frete deste endereço já é grátis; o cupom exclusivo de frete foi removido.');
      }
    } catch (err: any) {
      setCepError(err.message || 'Erro ao calcular frete.');
      setCepCalculated(false);
      setShippingQuote(null);
      setDeliveryFee(0);
      setMapsRouteUrl('');
    } finally {
      setLoadingCep(false);
    }
  };

  const handleApplyCoupon = async () => {
    const code = normalizeCouponCode(couponInput);
    setCouponError('');
    if (!code) {
      setCouponError('Digite o código do cupom.');
      return;
    }
    setValidatingCoupon(true);
    try {
      const validated = await validateCouponOnServer({
        code,
        subtotal,
        deliveryFee: effectiveShippingFee,
        paymentMethod,
        guestId,
        whatsapp: profile.whatsapp,
      });
      setAppliedCoupon(validated);
      setCouponInput(validated.code);
      showStockNotice(`Cupom ${validated.code} aplicado!`);
    } catch (err) {
      setAppliedCoupon(null);
      setCouponError(err instanceof Error ? err.message : 'Cupom inválido.');
    } finally {
      setValidatingCoupon(false);
    }
  };

  const handleReorder = (order: Order) => {
    const nextCart: CartItem[] = [];
    const unavailableNames: string[] = [];
    for (const line of order.items || []) {
      const currentProduct = products.find((p) => p.id === line.product?.id);
      if (!currentProduct || !currentProduct.available) {
        unavailableNames.push(line.product?.name || 'Item');
        continue;
      }
      const avail = unitsAvailable(currentProduct, products);
      if (avail <= 0) {
        unavailableNames.push(currentProduct.name);
        continue;
      }
      const qty = Math.min(avail, Math.max(1, line.quantity));
      if (qty < line.quantity) unavailableNames.push(`${currentProduct.name} (máx. ${qty})`);
      nextCart.push({ product: currentProduct, quantity: qty });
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

  // Finalizar Pedido (Dinheiro direto | Pix/Cartão via InfinitePay)
  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setCheckoutError('');

    if (!storeSettings.open) {
      setCheckoutError(storeSettings.closedMessage || 'A loja está fechada no momento.');
      return;
    }

    if (!profile.name.trim() || !profile.whatsapp.trim()) {
      setCheckoutError('Preencha seu nome e número de WhatsApp.');
      return;
    }

    if (!pickupMode && (!cepCalculated || !profile.number.trim())) {
      setCheckoutError('Calcule o CEP e informe o número da casa, ou selecione "Vou fazer retirada".');
      return;
    }

    if (deliveryMode === 'scheduled') {
      if (!scheduledDate || !availableNightSlots.includes(scheduledTime)) {
        setCheckoutError('Escolha uma data e um horário noturno disponível (a partir das 19:00) para a entrega agendada.');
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

    submittingRef.current = true;
    setSubmittingOrder(true);
    try {
      const activeGuestId = guestId || (await resolveDeviceSession()).guestId;
      if (!guestId) setGuestId(activeGuestId);

      const customerData: CustomerProfile & { pickup?: boolean } = pickupMode
        ? {
          ...profile,
          name: profile.name.trim(),
          whatsapp: profile.whatsapp.trim(),
          guestId: activeGuestId,
          pickup: true,
          deliveryMode: 'pickup',
          street: 'Retirada no local — Cond. Bosque Tropical',
          neighborhood: 'Muçumago',
          city: 'João Pessoa - PB',
          number: 'Retirada',
          distanceKm: 0,
        }
        : {
          ...profile,
          name: profile.name.trim(),
          whatsapp: profile.whatsapp.trim(),
          number: profile.number.trim(),
          guestId: activeGuestId,
          pickup: false,
          deliveryMode,
          ...(deliveryMode === 'scheduled' ? { scheduledDate, scheduledTime } : {}),
        };

      // O SERVIDOR confere o estoque, frete (moto/agendada), cupom e cria o pedido numa única operação segura
      let placed: Order | null = null;
      for (let attempt = 0; attempt < 3 && !placed; attempt++) {
        try {
          placed = await placeOrderOnServer({
            orderId: newOrderId(),
            pickup: pickupMode,
            deliveryMode,
            ...(deliveryMode === 'scheduled' ? { scheduledDate, scheduledTime } : {}),
            customer: customerData,
            items: cart.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
            deliveryFee: pickupMode ? 0 : deliveryFee,
            paymentMethod,
            changeFor: paymentMethod === 'cash' ? changeFor : undefined,
            couponCode: appliedCoupon?.code,
          });
        } catch (err) {
          if (err instanceof OrderError && err.code === 'id_conflict' && attempt < 2) continue;
          throw err;
        }
      }
      if (!placed) throw new Error('Não foi possível registrar o pedido. Tente novamente.');
      const newOrder: Order = placed;

      if (consent !== 'declined') {
        void syncDeviceSessionProfile(activeGuestId, customerData);
      }

      // Fallback no cliente para dinheiro (o servidor também já dispara em /api/place-order)
      if (newOrder.status === 'Pedido Recebido') void notifyOrder(newOrder.id);
      setGuestOrders((prev) =>
        prev.some((o) => o.id === newOrder.id) ? prev : [newOrder, ...prev]
      );
      setCart([]);
      setAppliedCoupon(null);
      setCouponInput('');

      if (newOrder.checkoutUrl) {
        window.location.href = newOrder.checkoutUrl;
        return;
      }

      setActiveTab('orders');
    } catch (err: any) {
      setCheckoutError(err.message || 'Não foi possível finalizar o pedido. Tente novamente.');
    } finally {
      submittingRef.current = false;
      setSubmittingOrder(false);
    }
  };

  // Cancelar pedido aguardando pagamento (devolve os itens ao estoque)
  const handleCancelOrder = async (order: Order) => {
    if (!window.confirm(`Deseja cancelar o pedido ${order.id}? Você poderá fazer um novo em seguida.`)) {
      return;
    }
    try {
      await cancelOrderOnServer(order.id, 'cancel');
      setGuestOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, status: 'Cancelado' } : o))
      );
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Não foi possível cancelar o pedido.');
    }
  };

  const updateOrderStatus = async (orderId: string, newStatus: OrderStatus) => {
    const current = [...allOrders, ...guestOrders].find((o) => o.id === orderId);
    if (
      current &&
      (current.status === 'Cancelado' || current.status === 'Expirado') &&
      newStatus !== current.status
    ) {
      setAdminMessage('Pedido cancelado ou expirado não pode ser reaberto. Peça ao cliente para fazer um novo.');
      return;
    }

    // Cancelar passa pelo servidor: devolve os itens ao estoque
    if (newStatus === 'Cancelado' && firebaseReady) {
      try {
        await cancelOrderOnServer(orderId, 'admin');
        setAdminMessage('Pedido cancelado e itens devolvidos ao estoque.');
      } catch (err) {
        setAdminMessage(err instanceof Error ? err.message : 'Não foi possível cancelar o pedido.');
        return;
      }
    }

    setAllOrders((prev) =>
      prev.map((order) => (order.id === orderId ? { ...order, status: newStatus } : order))
    );
    setGuestOrders((prev) =>
      prev.map((order) => (order.id === orderId ? { ...order, status: newStatus } : order))
    );
    if (firebaseReady && newStatus !== 'Cancelado') {
      await updateOrderStatusInFirestore(orderId, newStatus).catch(() => {});
    }

    // Dispara notificação push em tempo real para o dispositivo do cliente
    void sendPushStatusUpdate(orderId, newStatus);
  };

  useEffect(() => {
    if (!selectedProductId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedProductId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedProductId]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return products
      .filter((p) => {
        if (!p.available) return false;
        const matchesSearch =
          p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q);
        if (!matchesSearch) return false;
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

  const selectedProduct = selectedProductId
    ? products.find((p) => p.id === selectedProductId) ?? null
    : null;

  const ordersToShowInAdmin = firebaseReady ? allOrders : guestOrders;
  const activeGuestOrders = guestOrders.filter((o) => !isFinalStatus(o.status));
  const finishedGuestOrders = useMemo(
    () => guestOrders.filter((o) => isFinalStatus(o.status)),
    [guestOrders]
  );
  const pendingReviewOrders = useMemo(
    () => finishedGuestOrders.filter((o) => o.status === 'Entregue' && o.reviewed !== true),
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

      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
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
  }, [pendingReviewOrders.length, isReviewsOpen]);

  const mergedStockLogs = useMemo(
    () => mergeStockLogsWithOrders(stockLogs, ordersToShowInAdmin),
    [stockLogs, ordersToShowInAdmin]
  );

  const showPushPromptBanner = pushPermission === 'default' || (isIos && !isStandalone);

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
      </div>
    );
  };

  return (
    <div className="safe-page bg-slate-50 text-slate-800">
      {/* Header Estilo Marketplace */}
      <header className="sticky top-0 z-30 safe-header bg-gradient-to-r from-rose-500 via-pink-500 to-orange-500 text-white shadow-md rounded-b-3xl">
        <div className="max-w-4xl mx-auto px-3 sm:px-4 pt-3 sm:pt-4 pb-4 sm:pb-5">
          <div className="flex items-start justify-between gap-2.5 mb-3">
            <div
              onClick={() => setActiveTab('shop')}
              className="flex items-center gap-2 sm:gap-2.5 cursor-pointer min-w-0 flex-1 group"
            >
              <img
                src="/logo-sonho-realizado.png"
                alt="Sonho Realizado"
                width={63}
                height={48}
                className="h-10 sm:h-12 w-auto shrink-0 drop-shadow-md transition-transform duration-300 group-hover:scale-105 group-active:scale-95"
              />
              <div className="min-w-0 flex-1">
                <h1 className="font-extrabold text-sm sm:text-lg leading-tight tracking-tight break-words">
                  <span className="sr-only"></span>Dindins Gourmet | Sonho Realizado
                </h1>
                <p className="text-[11px] sm:text-xs text-pink-100 flex items-start gap-1 mt-0.5 leading-snug break-words">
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

                {/* WhatsApp da loja */}
                <a
                  href={STORE_WHATSAPP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-white/15 hover:bg-white/25 backdrop-blur-md p-2 rounded-full border border-white/20 hover:-translate-y-0.5 active:scale-90 transition-all duration-200"
                  aria-label="Falar com a loja no WhatsApp"
                  title="Falar com a loja no WhatsApp"
                >
                  <WhatsAppIcon className="w-4 h-4" />
                </a>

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

                {/* Ícone discreto de usuário para acesso direto ao login/painel Admin */}
                <button
                  type="button"
                  onClick={() => setActiveTab('admin')}
                  className={`p-2 rounded-full border hover:-translate-y-0.5 transition-all duration-200 active:scale-90 ${adminUnlocked
                    ? 'bg-emerald-500/90 border-emerald-200 text-white'
                    : 'bg-white/15 backdrop-blur-md border-white/20 text-white hover:bg-white/25'
                    }`}
                  aria-label="Área do Administrador"
                  title="Acesso Administrativo"
                >
                  <UserIcon className="w-4 h-4" />
                </button>
              </div>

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
            <div className="relative animate-fade-in">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 transition-colors" />
              <input
                type="text"
                placeholder="Buscar sabor de dindin..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-white text-slate-800 placeholder-slate-400 pl-10 pr-4 py-2.5 rounded-full text-sm shadow-inner focus:outline-none focus:ring-2 focus:ring-yellow-300 transition-shadow duration-200"
              />
            </div>
          )}
        </div>
      </header>

      {/* Conteúdo Principal */}
      <main className="max-w-4xl mx-auto px-3 sm:px-4 pt-4">
        {/* ABA 1: LOJA / CATÁLOGO (Sem abas de categorias) */}
  {
    activeTab === 'shop' && (
      <div key="tab-shop" className="space-y-4 sm:space-y-5 animate-tab-enter">
        {!storeSettings.open && (
          <div className="bg-amber-50 border border-amber-200 rounded-3xl p-4 flex items-start gap-3 shadow-sm">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-extrabold text-sm text-amber-900">
                Loja temporariamente fechada
              </p>
              <p className="text-xs text-amber-800 leading-relaxed">
                {storeSettings.closedMessage || 'Voltamos em breve! Você já pode conferir os sabores.'}
              </p>
            </div>
          </div>
        )}

        {/* Banner Promocional Frete 1 km */}
        <div className="bg-gradient-to-r from-amber-100 to-orange-100 border border-orange-200 rounded-3xl p-3.5 sm:p-4 flex items-center justify-between gap-3 shadow-sm hover:shadow-md transition-shadow duration-300">
          <div className="min-w-0 flex-1">
            <span className="inline-block bg-orange-500 text-white text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full mb-1">
              Entrega Rápida
            </span>
            <h2 className="font-bold text-slate-800 text-xs sm:text-base leading-snug break-words">
              Frete GRÁTIS até 1 km de Muçumago, João Pessoa/PB
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-600 mt-0.5 leading-snug">
              Acima de 1 km, apenas R$ 2,00 por km adicional.
            </p>
          </div>
          <div
            className="relative w-14 h-12 sm:w-16 sm:h-13 shrink-0 overflow-hidden flex flex-col items-center justify-end"
            aria-hidden="true"
          >
            {/* Moto de entregador com bauzinho em movimento */}
            <svg
              viewBox="0 0 64 46"
              fill="none"
              className="w-12 h-9 sm:w-14 sm:h-10 text-orange-600 animate-moto-ride"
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
          <p className="text-center text-sm text-rose-600 py-6">{productsError}</p>
        )}
        {!productsLoading && !productsError && filteredProducts.length === 0 && (
          <p className="text-center text-sm text-slate-500 py-6">Nenhum dindin encontrado.</p>
        )}

        {/* Grid de Produtos */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4">
          {filteredProducts.map((product, idx) => {
            const qty = getProductQty(product.id);
            const stock = stockOf(product.id);
            const soldOut = stock <= 0;
            return (
              <div
                key={product.id}
                style={{ '--i': idx } as React.CSSProperties}
                className="bg-white rounded-3xl overflow-hidden shadow-sm border border-slate-100 flex flex-col justify-between hover:-translate-y-1 hover:shadow-lg transition-all duration-300 ease-out animate-card-enter"
              >
                <button
                  type="button"
                  onClick={() => setSelectedProductId(product.id)}
                  aria-label={`Ver detalhes de ${product.name}`}
                  className="w-full text-left flex-1 flex flex-col cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 rounded-t-3xl"
                >
                  <div className="relative h-36 sm:h-40 w-full bg-slate-100 overflow-hidden">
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
                        Últimas {stock}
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
                        Inclui: {comboIncludes(product, products)}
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
                      onClick={() => addToCart(product)}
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
                        onClick={() => updateQuantity(product.id, 1)}
                        className="text-rose-600 hover:bg-rose-200 active:scale-90 rounded-full p-0.5 transition-all duration-150"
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
    activeTab === 'cart' && (
      <div key="tab-cart" className="space-y-4 animate-tab-enter">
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
          <form onSubmit={handleCheckout} className="space-y-4">
            {/* Lista de Itens */}
            <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-3">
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
                    {!submittingOrder && item.quantity > stockOf(item.product.id) && (
                      <span className="block text-xs text-rose-600 font-semibold mt-0.5">
                        {stockOf(item.product.id) <= 0
                          ? OUT_OF_STOCK_MSG
                          : `Restam apenas ${stockOf(item.product.id)} em estoque.`}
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
                      disabled={submittingOrder}
                      onClick={() => updateQuantity(item.product.id, 1)}
                      className="text-slate-600 disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Dados do Cliente e Entrega */}
            <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-3">
              <h3 className="font-bold text-sm text-slate-800 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-rose-500" />{' '}
                {pickupMode ? 'Identificação para Retirada' : 'Entrega & Identificação Rápida'}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Seu Nome Completo"
                  value={profile.name}
                  onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400"
                />
                <input
                  type="tel"
                  required
                  placeholder="WhatsApp (83) 99999-9999"
                  value={profile.whatsapp}
                  onChange={(e) => setProfile({ ...profile, whatsapp: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400"
                />
              </div>

              {/* Opção de modalidade: Flash (Moto), Agendada (Noite) ou Retirada */}
              <div className="space-y-1.5">
                <p className="text-xs font-bold text-slate-700">Como deseja receber?</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectDeliveryMode('flash')}
                    className={`py-2.5 px-3 rounded-2xl border text-left transition-all flex sm:flex-col items-center sm:items-start justify-between gap-1 ${
                      deliveryMode === 'flash'
                        ? 'border-amber-500 bg-amber-50 text-amber-900 shadow-xs'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-extrabold">
                      <Zap className="w-4 h-4 text-amber-500 shrink-0" />
                      <span>Entrega Flash (Moto)</span>
                    </span>
                    <span className="text-[10px] leading-tight opacity-85">
                      Qualquer hora · entrega imediata
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectDeliveryMode('scheduled')}
                    className={`py-2.5 px-3 rounded-2xl border text-left transition-all flex sm:flex-col items-center sm:items-start justify-between gap-1 ${
                      deliveryMode === 'scheduled'
                        ? 'border-rose-500 bg-rose-50 text-rose-800 shadow-xs'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-extrabold">
                      <Calendar className="w-4 h-4 text-rose-500 shrink-0" />
                      <span>Entrega Agendada</span>
                    </span>
                    <span className="text-[10px] leading-tight opacity-85">
                      Noite a partir das 19h · taxa normal
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectDeliveryMode('pickup')}
                    className={`py-2.5 px-3 rounded-2xl border text-left transition-all flex sm:flex-col items-center sm:items-start justify-between gap-1 ${
                      deliveryMode === 'pickup'
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-800 shadow-xs'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-extrabold">
                      <Store className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>Retirada</span>
                    </span>
                    <span className="text-[10px] leading-tight opacity-85">
                      Bosque Tropical · frete grátis
                    </span>
                  </button>
                </div>
              </div>

              {pickupMode ? (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-emerald-800">
                      Retirada no local — Frete zerado
                    </span>
                    <span className="font-extrabold text-emerald-700">FRETE GRÁTIS</span>
                  </div>
                  <p className="text-xs text-emerald-700">
                    Cond. Bosque Tropical, Muçumago, João Pessoa/PB. Apenas nome e número são obrigatórios.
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
                        <div>
                          <label className="block text-[11px] font-bold text-rose-700 mb-1">Dia da entrega</label>
                          <input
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
                            className="w-full bg-white border border-rose-200 rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-none focus:border-rose-400"
                          />
                        </div>
                        <div>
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

                  {/* CEP + Número (obrigatório antes do cálculo no mapa) */}
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        required={!pickupMode}
                        maxLength={9}
                        placeholder="CEP (ex: 58064-000)"
                        value={profile.cep}
                        onChange={(e) => {
                          const nextCep = e.target.value;
                          const digits = nextCep.replace(/\D/g, '');
                          setProfile((prev) => ({ ...prev, cep: nextCep }));
                          if (nextCep !== profile.cep) {
                            setCepCalculated(false);
                            setShippingQuote(null);
                            setDeliveryFee(0);
                            setMapsRouteUrl('');
                            setCepError('');
                          }
                          if (digits.length === 8) {
                            void lookupAddressByCep(digits).then((addr) => {
                              if (addr) {
                                setProfile((prev) =>
                                  prev.cep.replace(/\D/g, '') === digits
                                    ? {
                                        ...prev,
                                        street: addr.street,
                                        neighborhood: addr.neighborhood,
                                        city: addr.city,
                                      }
                                    : prev
                                );
                              }
                            });
                          }
                        }}
                        className="sm:col-span-2 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400"
                      />
                      <input
                        type="text"
                        required={!pickupMode}
                        placeholder="Número Casa/Apto *"
                        value={profile.number}
                        onChange={(e) => {
                          const nextNum = e.target.value;
                          setProfile((prev) => ({ ...prev, number: nextNum }));
                          if (nextNum !== profile.number) {
                            setCepCalculated(false);
                            setShippingQuote(null);
                            setDeliveryFee(0);
                            setMapsRouteUrl('');
                            setCepError('');
                          }
                        }}
                        className="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400"
                      />
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Ponto de referência / Bloco (opcional)"
                        value={profile.complement}
                        onChange={(e) => setProfile({ ...profile, complement: e.target.value })}
                        className="flex-1 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-xs focus:outline-none focus:border-rose-400"
                      />
                      <button
                        type="button"
                        onClick={handleCalculateCep}
                        disabled={loadingCep || !profile.number.trim() || profile.cep.replace(/\D/g, '').length !== 8}
                        className="bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white font-semibold px-4 py-2.5 rounded-2xl text-xs transition-colors shrink-0"
                      >
                        {loadingCep ? 'Calculando...' : 'Calcular Frete'}
                      </button>
                    </div>
                    {!profile.number.trim() && (
                      <p className="text-[11px] text-slate-500">
                        Informe o CEP e o número da casa ou apartamento para liberar o cálculo do frete.
                      </p>
                    )}
                    {profile.street && !cepCalculated && (
                      <p className="text-[11px] text-slate-500">
                        Endereço encontrado: {profile.street}
                        {profile.neighborhood ? `, ${profile.neighborhood}` : ''} - {profile.city}
                      </p>
                    )}
                  </div>

                  {cepError && <p className="text-xs text-rose-500 font-medium">{cepError}</p>}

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
                          Distância: {profile.distanceKm} km (moto)
                          {shippingQuote?.durationMin ? ` · ~${shippingQuote.durationMin} min` : ''}
                        </span>
                        <span
                          className={`font-extrabold shrink-0 ${
                            deliveryMode === 'flash' ? 'text-amber-900' : 'text-emerald-700'
                          }`}
                        >
                          {deliveryFee === 0
                            ? 'FRETE GRÁTIS'
                            : `Taxa: R$ ${deliveryFee.toFixed(2).replace('.', ',')}`}
                        </span>
                      </div>
                      <p
                        className={`text-xs ${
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
                            Na entrega agendada (noite, a partir das 19h) sai{' '}
                            {shippingQuote.normalFee === 0
                              ? 'grátis'
                              : `R$ ${shippingQuote.normalFee.toFixed(2).replace('.', ',')}`}
                            .
                          </span>
                        </p>
                      )}

                      {deliveryMode === 'scheduled' && (
                        <p className="pt-1 border-t border-emerald-200/80 text-[11px] font-semibold text-emerald-800">
                          📅 Entrega agendada (taxa normal) para{' '}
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
            <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-3">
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
                <input
                  type="text"
                  placeholder="Precisa de troco para quanto? (Ex: R$ 50,00)"
                  value={changeFor}
                  onChange={(e) => setChangeFor(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
                />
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
            <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-2">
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
                  <input
                    type="text"
                    placeholder="Digite o código (ex: DINDIN10)"
                    value={couponInput}
                    onChange={(e) => {
                      setCouponError('');
                      setCouponInput(normalizeCouponCode(e.target.value));
                    }}
                    className="flex-1 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2 text-sm uppercase focus:outline-none focus:border-rose-400"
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
              {couponError && <p className="text-xs text-rose-600 font-semibold">{couponError}</p>}
            </div>

            {!submittingOrder && cartProblem.ok === false && (
              <p className="text-xs text-rose-600 font-semibold text-center">{cartProblem.message}</p>
            )}
            {checkoutError && (
              <p className="text-xs text-rose-600 font-semibold text-center">{checkoutError}</p>
            )}

            {/* Resumo Final */}
            <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-2">
              <div className="flex justify-between text-xs text-slate-500">
                <span>Subtotal ({totalItems} itens)</span>
                <span>R$ {subtotal.toFixed(2).replace('.', ',')}</span>
              </div>
              <div className="flex justify-between text-xs text-slate-500">
                <span>
                  {pickupMode
                    ? 'Modalidade: Retirada no local'
                    : deliveryMode === 'scheduled'
                      ? `Entrega Agendada (${profile.distanceKm} km · ${scheduledDate.split('-').reverse().join('/')} ${scheduledTime})`
                      : `Entrega Flash Moto (${profile.distanceKm} km)`}
                </span>
                <span>
                  {pickupMode
                    ? 'Grátis'
                    : appliedCoupon?.type === 'free_shipping'
                      ? 'Grátis (cupom)'
                      : effectiveShippingFee === 0
                        ? 'Grátis'
                        : `R$ ${effectiveShippingFee.toFixed(2).replace('.', ',')}`}
                </span>
              </div>
              {computedCouponDiscount > 0 && (
                <div className="flex justify-between text-xs text-emerald-700 font-semibold">
                  <span>
                    {appliedCoupon?.type === 'shipping_percent' ||
                    appliedCoupon?.type === 'shipping_fixed' ||
                    appliedCoupon?.type === 'free_shipping'
                      ? `Desconto no frete (${appliedCoupon?.code})`
                      : `Desconto (${appliedCoupon?.code})`}
                  </span>
                  <span>- R$ {computedCouponDiscount.toFixed(2).replace('.', ',')}</span>
                </div>
              )}
              <div className="flex justify-between font-extrabold text-base text-slate-800 pt-2 border-t border-slate-100">
                <span>Total a Pagar</span>
                <span className="text-rose-600">R$ {total.toFixed(2).replace('.', ',')}</span>
              </div>

              <button
                type="submit"
                disabled={submittingOrder || !cartProblem.ok || !storeSettings.open}
                className="w-full mt-3 bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 disabled:opacity-50 text-white font-bold py-3.5 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-2 text-sm"
              >
                <span>
                  {!storeSettings.open
                    ? 'Loja fechada no momento'
                    : submittingOrder
                      ? 'Gerando pagamento...'
                      : paymentMethod === 'cash'
                        ? 'Finalizar Pedido'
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
    activeTab === 'orders' && (
      <div key="tab-orders" className="space-y-4 animate-tab-enter">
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
            const steps: OrderStatus[] =
              order.status === 'Pronto para Retirada'
                ? ['Pedido Recebido', 'Pronto para Retirada', 'Entregue']
                : ['Pedido Recebido', 'Separado para Entrega', 'Saiu para Entrega', 'Entregue'];
            const currentStepIndex = steps.indexOf(order.status);
            const isWaitingPayment = order.status === 'Aguardando Pagamento';
            const isExpired = order.status === 'Expirado';
            const remainingMs = order.expiresAt ? Math.max(0, order.expiresAt - now) : 0;

            return (
              <div
                key={order.id}
                className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-4"
              >
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <span className="font-extrabold text-sm text-slate-800">{order.id}</span>
                    <p className="text-xs text-slate-400">
                      Hoje às {order.createdAt}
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
                    {order.status}
                  </span>
                </div>

                {/* Aviso de Pagamento Pendente + Timer + Reabrir Checkout + Cancelar */}
                {isWaitingPayment && (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        Aguardando confirmação do pagamento
                      </span>
                      <span className="font-mono font-extrabold text-amber-900 bg-amber-200/70 px-2.5 py-0.5 rounded-full">
                        Expira em {formatRemaining(remainingMs)}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {order.checkoutUrl && (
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
                        onClick={() => handleCancelOrder(order)}
                        className="bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 font-semibold py-2.5 px-4 rounded-full text-xs flex items-center justify-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Cancelar Pedido</span>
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

                {/* Itens do Pedido */}
                <div className="bg-slate-50 rounded-2xl p-3 space-y-1 text-xs">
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
                      <span className="font-extrabold text-sm text-slate-800">{order.id}</span>
                      <p className="text-xs text-slate-400">
                        {order.createdAtTimestamp
                          ? new Date(order.createdAtTimestamp).toLocaleString('pt-BR', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                          : order.createdAt}
                      </p>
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

  {/* ABA 4: LOGIN / PAINEL ADMIN */ }
  {
    activeTab === 'admin' && !adminUnlocked && (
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
        <button type="button" onClick={() => void exitAdmin()} className="w-full text-xs text-slate-400">
          Voltar para a loja
        </button>
      </form>
    )
  }

  {
    activeTab === 'admin' && adminUnlocked && (
      <Suspense fallback={<p className="text-center text-xs text-slate-400 py-6">Carregando painel...</p>}>
        <AdminPanel
          firebaseReady={firebaseReady}
          productsLoading={productsLoading}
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
          onExitAdmin={exitAdmin}
          adminMessage={adminMessage}
          setAdminMessage={setAdminMessage}
        />
      </Suspense>
    )
  }

  <div className="text-center pt-6">
    <button onClick={reopenConsent} className="text-[11px] text-slate-400 underline">
      Preferências de cookies
    </button>
  </div>
      </main >

    {/* Modal de detalhes do produto */ }
  {
    selectedProduct && (() => {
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
            className="bg-white rounded-t-3xl sm:rounded-3xl max-w-md w-full overflow-hidden shadow-2xl max-h-[90dvh] flex flex-col animate-sheet-up"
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
                  Últimas {modalStock} unidades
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
                    onClick={() => addToCart(selectedProduct)}
                    className="w-full bg-slate-200 text-slate-500 font-bold py-3.5 rounded-full text-sm"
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
                        onClick={() => updateQuantity(selectedProduct.id, 1)}
                        aria-label="Adicionar uma unidade"
                        className="text-rose-600 hover:bg-rose-200 rounded-full p-1 transition-colors"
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
      <div className="fixed safe-cookie-bottom inset-x-3 z-40 max-w-md mx-auto bg-white/95 backdrop-blur-md rounded-3xl shadow-2xl border border-slate-200 p-4 space-y-3 animate-sheet-up">
        <p className="text-xs text-slate-600 leading-relaxed">
          🍪 Posso lembrar de você neste aparelho? Se aceitar, guardo seu nome, endereço e o tema
          escolhido para agilizar os próximos pedidos.
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => handleConsent('declined')}
            className="flex-1 bg-slate-100 text-slate-600 font-semibold py-2.5 rounded-full text-xs"
          >
            Agora não
          </button>
          <button
            onClick={() => handleConsent('accepted')}
            className="flex-1 bg-rose-500 text-white font-bold py-2.5 rounded-full text-xs"
          >
            Aceitar
          </button>
        </div>
      </div>
    )
  }

  {/* Barra de Navegação Inferior Fixa */ }
      <nav className="fixed bottom-0 inset-x-0 z-30 safe-bottom-bar bg-white/90 backdrop-blur-lg border-t border-slate-200 rounded-t-3xl shadow-lg overflow-hidden">
        <div className="max-w-4xl mx-auto grid grid-cols-3">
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

      {/* Popup de nova versão disponível */}
      {updateAvailable && (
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
          guestId={guestId}
          defaultName={profile.name}
          pendingOrders={pendingReviewOrders}
          products={products}
          initialOrderId={reviewTargetOrderId}
          initialTab={reviewInitialTab}
          onOrderReviewed={handleOrderReviewed}
        />
      </Suspense>
    </div>
  );
}

export default App;
