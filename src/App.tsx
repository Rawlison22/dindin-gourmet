import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ShoppingBag,
  Search,
  MapPin,
  Plus,
  Minus,
  Trash2,
  Clock,
  CheckCircle2,
  Truck,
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
  Pencil,
  X,
  ExternalLink,
  AlertTriangle,
  XCircle,
  ImagePlus,
  Bell,
  Download,
  Share,
  ArrowDownLeft,
  ArrowUpRight,
  ClipboardList,
  RefreshCw,
  Film,
  Share2,
  Star,
} from 'lucide-react';
import type {
  Product,
  ProductComponent,
  ProductMedia,
  CartItem,
  CustomerProfile,
  Order,
  OrderStatus,
  ProductReview,
  StockLogEntry,
} from './types';
import { OUT_OF_STOCK_MSG, checkCart, comboIncludes, isCombo, unitsAvailable } from './stock';
import { INITIAL_PRODUCTS } from './data/mockProducts';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth, firebaseReady } from './firebase';
import {
  subscribeProducts,
  saveProduct,
  deleteProduct,
  seedProducts,
  adjustStock,
} from './services/productService';
import { calculateShippingByCep } from './services/shippingService';
import {
  updateOrderStatusInFirestore,
  subscribeAllOrders,
  subscribeGuestOrders,
  placeOrderOnServer,
  cancelOrderOnServer,
  sweepExpiredOnServer,
  OrderError,
} from './services/orderService';
import { notifyOrder } from './services/notifyService';
import {
  enablePushForAdmin,
  enablePushForGuest,
  isPushSupported,
  registerServiceWorker,
  sendPushStatusUpdate,
  sendRestockPush,
  sendProductHighlightPush,
  checkLowStockPush,
  syncAdminPushSubscription,
  syncExistingPushSubscription,
  unregisterAdminPushSubscription,
} from './services/pushService';
import { ADMIN_STATUS_BUTTONS, isFinalStatus, normalizeOrder } from './orderStatus';
import { FeedbackModal } from './components/FeedbackModal';
import { ReviewsModal } from './components/ReviewsModal';
import { ProductMediaCarousel } from './components/ProductMediaCarousel';
import {
  INLINE_BUDGET_CHARS,
  MAX_GALLERY_ITEMS,
  guessMediaType,
  processMediaFile,
  storageReady,
} from './services/mediaService';
import {
  getLocalGuestIdSync,
  persistProfileLocally,
  resolveDeviceSession,
  syncDeviceSessionProfile,
} from './services/deviceSessionService';
import {
  fetchStockLogs,
  mergeStockLogsWithOrders,
  recordManualStockLog,
} from './services/stockLogService';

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
const DEFAULT_IMAGE =
  'https://images.unsplash.com/photo-1563805042-7684c019e1cb?auto=format&fit=crop&w=600&q=80';

interface ProductDraft {
  id?: string;
  name: string;
  description: string;
  price: string;
  image: string;
  media: ProductMedia[]; // fotos e vídeos extras da vitrine (além da foto principal)
  badge: string;
  available: boolean;
  previousAvailable?: boolean;
  stock: string;
  previousStock?: number;
  isCombo: boolean;
  components: Record<string, string>; // id do dindin -> quantidade por combo
}

const emptyDraft = (): ProductDraft => ({
  name: '',
  description: '',
  price: '',
  image: '',
  media: [],
  badge: '',
  available: true,
  stock: '0',
  isCombo: false,
  components: {},
});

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

  // PWA & Notificações Push
  const [installPromptEvent, setInstallPromptEvent] = useState<any>(null);
  const [isIos] = useState<boolean>(() => detectIos());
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
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    void registerServiceWorker();
    if (guestId) void syncExistingPushSubscription(guestId);

    // Abre direto na aba "Pedidos" ou "Admin" se veio de uma notificação push
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    if (tabParam === 'orders' || tabParam === 'admin') {
      setActiveTab(tabParam);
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
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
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

  // Painel da loja
  const [adminSection, setAdminSection] = useState<'orders' | 'products' | 'accounting'>('orders');
  const [stockLogs, setStockLogs] = useState<StockLogEntry[]>([]);
  const [loadingStockLogs, setLoadingStockLogs] = useState<boolean>(false);
  const [stockLogFilter, setStockLogFilter] = useState<'all' | 'in' | 'out'>('all');
  const [showAccountingLog, setShowAccountingLog] = useState<boolean>(false);
  const [productDraft, setProductDraft] = useState<ProductDraft | null>(null);
  const [savingProduct, setSavingProduct] = useState<boolean>(false);
  const [adminMessage, setAdminMessage] = useState<string>('');
  // Alterações de estoque (+ e −) que só são gravadas ao tocar em "Salvar"
  const [pendingStock, setPendingStock] = useState<Record<string, number>>({});
  // Sabores com entrada que ainda não foram avisados aos clientes
  const [pendingRestock, setPendingRestock] = useState<string[]>([]);
  const [savingStock, setSavingStock] = useState<boolean>(false);
  const [imageError, setImageError] = useState<string>('');
  const [processingImage, setProcessingImage] = useState<boolean>(false);
  const [newMediaUrl, setNewMediaUrl] = useState<string>('');

  // Estados principais
  const [activeTab, setActiveTab] = useState<'shop' | 'cart' | 'orders' | 'admin'>('shop');
  const [products, setProducts] = useState<Product[]>(firebaseReady ? [] : INITIAL_PRODUCTS);
  const [productsLoading, setProductsLoading] = useState<boolean>(firebaseReady);
  const [productsError, setProductsError] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [cart, setCart] = useState<CartItem[]>([]);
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

  // Frete e Checkout
  const [pickupMode, setPickupMode] = useState<boolean>(false);
  const [deliveryFee, setDeliveryFee] = useState<number>(0);
  const [loadingCep, setLoadingCep] = useState<boolean>(false);
  const [cepError, setCepError] = useState<string>('');
  const [cepCalculated, setCepCalculated] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'credit_card' | 'cash'>('pix');
  const [changeFor, setChangeFor] = useState<string>('');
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
  const [showAdminFinished, setShowAdminFinished] = useState<boolean>(false);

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
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  // Retorno da InfinitePay após pagamento
  useEffect(() => {
    // a InfinitePay pode acrescentar os parâmetros com "?" em vez de "&": normalizamos
    const params = new URLSearchParams(window.location.search.replace(/\?/g, '&'));
    const returnedOrderId = params.get('order_id');
    const isPaid = params.get('paid') === '1';

    if (returnedOrderId) {
      setActiveTab('orders');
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

  // Cardápio em tempo real
  useEffect(() => {
    if (!firebaseReady) return;
    return subscribeProducts(
      (list) => {
        setProducts(list);
        setProductsLoading(false);
        setProductsError('');
      },
      () => {
        setProductsError('Não foi possível carregar o cardápio. Tente novamente em instantes.');
        setProductsLoading(false);
      }
    );
  }, []);

  // Pedidos do cliente (Firestore em tempo real)
  useEffect(() => {
    if (!firebaseReady || !guestId) return;
    return subscribeGuestOrders(guestId, (list) => {
      setGuestOrders(list);
    });
  }, [guestId]);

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

  // Todos os pedidos para o Admin (Firestore em tempo real) + sincroniza push exclusivo do admin
  useEffect(() => {
    if (!firebaseReady || !adminUnlocked) return;
    let active = true;
    void syncAdminPushSubscription(guestId);
    void fetchStockLogs().then((list) => {
      if (active) setStockLogs(list);
    });
    const unsubscribe = subscribeAllOrders((list) => {
      setAllOrders(list);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [adminUnlocked, guestId]);

  useEffect(() => {
    if (!firebaseReady || !adminUnlocked || adminSection !== 'accounting') return;
    let active = true;
    void fetchStockLogs().then((list) => {
      if (active) setStockLogs(list);
    });
    return () => {
      active = false;
    };
  }, [adminUnlocked, adminSection]);

  // Expiração automática de pedidos aguardando pagamento
  useEffect(() => {
    const expiredLocal = guestOrders.filter(
      (o) => o.status === 'Aguardando Pagamento' && o.expiresAt && now > o.expiresAt
    );
    if (expiredLocal.length > 0) {
      setGuestOrders((prev) =>
        prev.map((o) =>
          o.status === 'Aguardando Pagamento' && o.expiresAt && now > o.expiresAt
            ? { ...o, status: 'Expirado' }
            : o
        )
      );
      if (firebaseReady) {
        expiredLocal.forEach((o) => {
          if (expireRequested.has(o.id)) return;
          expireRequested.add(o.id);
          void cancelOrderOnServer(o.id, 'expire').catch(() => expireRequested.delete(o.id));
        });
      }
    }
  }, [now, guestOrders]);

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

  const handleAddMediaUrl = (forcedType?: ProductMedia['type']) => {
    if (!productDraft) return;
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
    const type = forcedType ?? guessMediaType(url);
    setDraft({ media: [...productDraft.media, { type, url }] });
    setNewMediaUrl('');
  };

  const handleRemoveExtraMedia = (idx: number) => {
    if (!productDraft) return;
    setDraft({ media: productDraft.media.filter((_, i) => i !== idx) });
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productDraft) return;
    const price = parseFloat(productDraft.price.replace(',', '.'));
    if (!productDraft.name.trim() || Number.isNaN(price) || price < 0) {
      setAdminMessage('Informe um nome e um preço válido.');
      return;
    }
    // combo não tem estoque próprio: ele usa o estoque dos dindins que o compõem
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
    const stock = productDraft.isCombo ? 0 : Math.floor(Number(productDraft.stock || '0'));
    if (!Number.isFinite(stock) || stock < 0 || stock > 100000) {
      setAdminMessage('Informe um estoque válido (0 ou mais).');
      return;
    }
    setSavingProduct(true);
    try {
      const normalizedPrice = Math.round(price * 100) / 100;
      const trimmedName = productDraft.name.trim();
      await saveProduct({
        id: productDraft.id,
        name: trimmedName,
        description: productDraft.description.trim(),
        price: normalizedPrice,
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
        // edição que reduziu o estoque: avisa os clientes que restam poucas unidades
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

  const handleDeleteProduct = async (p: Product) => {
    if (!window.confirm(`Remover "${p.name}" do cardápio?`)) return;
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
      setAdminMessage('Produto removido.');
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

  // Grava as alterações de estoque e dispara uma única notificação com os sabores que entraram
  const handleSaveStock = async () => {
    setSavingStock(true);
    const restocked = new Set(pendingRestock);
    const decreased: string[] = []; // sabores que perderam unidades nesta gravação
    let failed = false;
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
        const entry = await recordManualStockLog({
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
        if (entry) setStockLogs((prev) => [entry, ...prev]);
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
    setAdminMessage(
      failed
        ? 'Alguns itens não foram salvos. Confira o login e tente novamente.'
        : !notified
          ? 'Estoque salvo, mas a notificação falhou. Toque em "Salvar" para tentar de novo.'
          : names.length > 0
            ? 'Estoque salvo e clientes avisados!'
            : 'Estoque salvo!'
    );
    setSavingStock(false);
  };

  const handleSeedProducts = async () => {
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
    } catch {
      setAdminMessage('Não foi possível importar. Confira o login e as regras do Firestore.');
    }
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

  const cartProblem = checkCart(
    cart.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
    products
  );
  const subtotal = cart.reduce((acc, item) => acc + item.product.price * item.quantity, 0);
  const totalItems = cart.reduce((acc, item) => acc + item.quantity, 0);
  const total = subtotal + deliveryFee;

  const handleTogglePickup = (isPickup: boolean) => {
    setPickupMode(isPickup);
    setCepError('');
    setCheckoutError('');
    if (isPickup) {
      setDeliveryFee(0);
    } else if (cepCalculated) {
      void handleCalculateCep();
    }
  };

  // Cálculo de Frete
  const handleCalculateCep = async () => {
    if (pickupMode) return;
    setCepError('');
    setLoadingCep(true);
    try {
      const result = await calculateShippingByCep(profile.cep);
      setProfile((prev) => ({
        ...prev,
        street: result.street,
        neighborhood: result.neighborhood,
        city: result.city,
        distanceKm: result.distanceKm,
      }));
      setDeliveryFee(result.fee);
      setCepCalculated(true);
    } catch (err: any) {
      setCepError(err.message || 'Erro ao calcular frete.');
      setCepCalculated(false);
    } finally {
      setLoadingCep(false);
    }
  };

  // Finalizar Pedido (Dinheiro direto | Pix/Cartão via InfinitePay)
  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setCheckoutError('');

    if (!profile.name.trim() || !profile.whatsapp.trim()) {
      setCheckoutError('Preencha seu nome e número de WhatsApp.');
      return;
    }

    if (!pickupMode && (!cepCalculated || !profile.number.trim())) {
      setCheckoutError('Calcule o CEP e informe o número da casa, ou selecione "Vou fazer retirada".');
      return;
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
        };

      // O SERVIDOR confere o estoque, debita e cria o pedido numa única operação segura
      let placed: Order | null = null;
      for (let attempt = 0; attempt < 3 && !placed; attempt++) {
        try {
          placed = await placeOrderOnServer({
            orderId: newOrderId(),
            pickup: pickupMode,
            customer: customerData,
            items: cart.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
            deliveryFee: pickupMode ? 0 : deliveryFee,
            paymentMethod,
            changeFor: paymentMethod === 'cash' ? changeFor : undefined,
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
      await updateOrderStatusInFirestore(orderId, newStatus).catch(() => { });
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

  const filteredProducts = products.filter((p) => {
    if (!p.available) return false;
    const matchesSearch =
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.description.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesSearch;
  });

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
  const adminActiveOrders = ordersToShowInAdmin.filter((o) => !isFinalStatus(o.status));
  const adminFinishedOrders = ordersToShowInAdmin.filter((o) => isFinalStatus(o.status));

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

  // Resumo da contagem de dindins (somente dindins individuais; combos usam o estoque dos dindins)
  const simpleProducts = products.filter((p) => !isCombo(p));
  const totalDindinsInStock = simpleProducts.reduce((acc, p) => acc + Math.max(0, p.stock ?? 0), 0);
  const inStockFlavorsCount = simpleProducts.filter((p) => p.available && (p.stock ?? 0) > 0).length;
  const outOfStockFlavorsCount = simpleProducts.filter((p) => !p.available || (p.stock ?? 0) <= 0).length;
  const totalStockValue = simpleProducts.reduce(
    (acc, p) => acc + Math.max(0, p.stock ?? 0) * p.price,
    0
  );

  const mergedStockLogs = mergeStockLogsWithOrders(stockLogs, ordersToShowInAdmin);
  const totalEnteredUnits = mergedStockLogs
    .filter((l) => l.direction === 'in')
    .reduce((acc, l) => acc + l.totalUnits, 0);
  const totalExitedUnits = mergedStockLogs
    .filter((l) => l.direction === 'out')
    .reduce((acc, l) => acc + l.totalUnits, 0);
  const filteredStockLogs =
    stockLogFilter === 'all'
      ? mergedStockLogs
      : mergedStockLogs.filter((l) => l.direction === stockLogFilter);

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

  const renderAdminOrder = (order: Order) => (
    <div
      key={order.id}
      className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-3"
    >
      <div className="flex justify-between items-start">
        <div>
          <h3 className="font-bold text-sm">
            {order.id} — {order.customer.name}
          </h3>
          <p className="text-xs text-slate-500">
            WhatsApp: {order.customer.whatsapp} | Sessão: {order.customer.guestId}
          </p>
          <p className="text-xs text-slate-600 mt-1">
            📍 {order.customer.street}, {order.customer.number} (
            {order.customer.neighborhood}) —{' '}
            <strong>{order.customer.distanceKm} km</strong>
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Pagamento: <strong>{paymentLabel(order.paymentMethod)}</strong>
            {order.changeFor ? ` (Troco p/ ${order.changeFor})` : ''}
          </p>
        </div>
        <span className="font-extrabold text-rose-600 text-sm">
          R$ {order.total.toFixed(2).replace('.', ',')}
        </span>
      </div>

      <div className="bg-slate-50 rounded-2xl p-2.5 text-xs space-y-1">
        {order.items.map((item) => (
          <div key={item.product.id} className="flex justify-between">
            <span>
              {item.quantity}x {item.product.name}
            </span>
            <span>
              R$ {(item.product.price * item.quantity).toFixed(2).replace('.', ',')}
            </span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
        {ADMIN_STATUS_BUTTONS.map((status) => (
          <button
            key={status}
            onClick={() => updateOrderStatus(order.id, status)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all ${order.status === status
                ? 'bg-emerald-500 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
          >
            {status}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="safe-page bg-slate-50 text-slate-800">
      {/* Header Estilo Marketplace */}
      <header className="sticky top-0 z-30 safe-header bg-gradient-to-r from-rose-500 via-pink-500 to-orange-500 text-white shadow-md rounded-b-3xl">
        <div className="max-w-4xl mx-auto px-4 pt-4 pb-5">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div
              onClick={() => setActiveTab('shop')}
              className="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1"
            >
              <img
                src="/logo-sonho-realizado.png"
                alt="Sonho Realizado"
                width={63}
                height={48}
                className="h-12 w-auto shrink-0 drop-shadow-md"
              />
              <div className="min-w-0">
                <h1 className="font-extrabold text-base sm:text-lg leading-tight tracking-tight">
                  <span className="sr-only"></span>Dindins Gourmet | Sonho Realizado
                </h1>
                <p className="text-[11px] sm:text-xs text-pink-100 flex items-start gap-1 mt-0.5 leading-snug">
                  <MapPin className="w-3 h-3 shrink-0 mt-0.5" />
                  <span>Saída: Cond. Bosque Tropical, Muçumago, João Pessoa/PB</span>
                </p>
              </div>
            </div>

            <div className="flex flex-col items-center gap-1.5 shrink-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                {/* Compartilhar loja */}
                <button
                  type="button"
                  onClick={() => void handleShare()}
                  className="bg-white/15 backdrop-blur-md p-2 rounded-full border border-white/20 active:scale-95 transition-all"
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
                  className="bg-white/15 backdrop-blur-md p-2 rounded-full border border-white/20 active:scale-95 transition-all"
                  aria-label="Falar com a loja no WhatsApp"
                  title="Falar com a loja no WhatsApp"
                >
                  <WhatsAppIcon className="w-4 h-4" />
                </a>

                <button
                  type="button"
                  onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                  className="bg-white/15 backdrop-blur-md p-2 rounded-full border border-white/20 active:scale-95 transition-all"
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
                  className={`p-2 rounded-full border transition-all active:scale-95 ${adminUnlocked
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
                  className="bg-white text-rose-600 font-bold text-[11px] sm:text-xs px-2.5 py-1 rounded-full shadow-xs flex items-center justify-center gap-1 whitespace-nowrap active:scale-95 transition-all"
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
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar sabor de dindin..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-white text-slate-800 placeholder-slate-400 pl-10 pr-4 py-2.5 rounded-full text-sm shadow-inner focus:outline-none focus:ring-2 focus:ring-yellow-300"
              />
            </div>
          )}
        </div>
      </header>

      {/* Conteúdo Principal */}
      <main className="max-w-4xl mx-auto px-4 pt-4">
        {/* ABA 1: LOJA / CATÁLOGO (Sem abas de categorias) */}
  {
    activeTab === 'shop' && (
      <div className="space-y-5">
        {/* Banner Promocional Frete 1 km */}
        <div className="bg-gradient-to-r from-amber-100 to-orange-100 border border-orange-200 rounded-3xl p-4 flex items-center justify-between shadow-sm">
          <div>
            <span className="inline-block bg-orange-500 text-white text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full mb-1">
              Entrega Rápida
            </span>
            <h2 className="font-bold text-slate-800 text-sm sm:text-base">
              Frete GRÁTIS até 1 km de Muçumago, João Pessoa/PB
            </h2>
            <p className="text-xs text-slate-600">
              Acima de 1 km, apenas R$ 2,00 por km adicional.
            </p>
          </div>
          <Truck className="w-10 h-10 text-orange-500 shrink-0" />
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
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
          {filteredProducts.map((product) => {
            const qty = getProductQty(product.id);
            const stock = stockOf(product.id);
            const soldOut = stock <= 0;
            return (
              <div
                key={product.id}
                className="bg-white rounded-3xl overflow-hidden shadow-sm border border-slate-100 flex flex-col justify-between hover:shadow-md transition-shadow"
              >
                <button
                  type="button"
                  onClick={() => setSelectedProductId(product.id)}
                  aria-label={`Ver detalhes de ${product.name}`}
                  className="w-full text-left flex-1 flex flex-col cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 rounded-t-3xl"
                >
                  <div className="relative h-36 w-full bg-slate-100 overflow-hidden">
                    <img
                      src={product.image}
                      alt={product.name}
                      className={`w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 ${soldOut ? 'grayscale opacity-60' : ''}`}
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
                  <div className="p-3 w-full">
                    <h3 className="font-bold text-slate-800 text-sm line-clamp-1">
                      {product.name}
                    </h3>
                    <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                      {product.description}
                    </p>
                    {isCombo(product) && (
                      <p className="text-[11px] text-rose-600 font-semibold mt-1 line-clamp-2">
                        Inclui: {comboIncludes(product, products)}
                      </p>
                    )}
                  </div>
                </button>

                <div className="px-3 pb-3 pt-1 flex items-center justify-between">
                  <span className="font-extrabold text-rose-600 text-base">
                    R$ {product.price.toFixed(2).replace('.', ',')}
                  </span>

                  {soldOut ? (
                    <button
                      onClick={() => addToCart(product)}
                      className="bg-slate-200 text-slate-500 text-xs font-bold px-3 py-2 rounded-full"
                      aria-label="Esgotado"
                    >
                      Esgotado
                    </button>
                  ) : qty === 0 ? (
                    <button
                      onClick={() => addToCart(product)}
                      className="bg-rose-500 hover:bg-rose-600 active:scale-95 text-white p-2 rounded-full shadow-sm transition-all"
                      aria-label="Adicionar"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 rounded-full px-2 py-1">
                      <button
                        onClick={() => updateQuantity(product.id, -1)}
                        className="text-rose-600 hover:bg-rose-200 rounded-full p-0.5"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-xs font-bold text-rose-700 min-w-[14px] text-center">
                        {qty}
                      </span>
                      <button
                        onClick={() => updateQuantity(product.id, 1)}
                        className="text-rose-600 hover:bg-rose-200 rounded-full p-0.5"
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
      <div className="space-y-4">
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

              {/* Opção Entrega ou Retirada */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleTogglePickup(false)}
                  className={`py-2.5 px-3 rounded-2xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${!pickupMode
                      ? 'border-rose-500 bg-rose-50 text-rose-700'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                >
                  <Truck className="w-4 h-4" />
                  <span>Calcular Frete</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleTogglePickup(true)}
                  className={`py-2.5 px-3 rounded-2xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${pickupMode
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                >
                  <Store className="w-4 h-4" />
                  <span>Vou fazer retirada</span>
                </button>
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
                  {/* Cálculo de CEP */}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required={!pickupMode}
                      maxLength={9}
                      placeholder="Digite seu CEP (ex: 58064-000)"
                      value={profile.cep}
                      onChange={(e) => setProfile({ ...profile, cep: e.target.value })}
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-400"
                    />
                    <button
                      type="button"
                      onClick={handleCalculateCep}
                      disabled={loadingCep}
                      className="bg-slate-800 hover:bg-slate-900 text-white font-semibold px-4 py-2.5 rounded-2xl text-xs transition-colors"
                    >
                      {loadingCep ? 'Calculando...' : 'Calcular Frete'}
                    </button>
                  </div>

                  {cepError && <p className="text-xs text-rose-500 font-medium">{cepError}</p>}

                  {cepCalculated && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-emerald-800">
                          Distância: {profile.distanceKm} km do Bosque Tropical
                        </span>
                        <span className="font-extrabold text-emerald-700">
                          {deliveryFee === 0
                            ? 'FRETE GRÁTIS'
                            : `Taxa: R$ ${deliveryFee.toFixed(2).replace('.', ',')}`}
                        </span>
                      </div>
                      <p className="text-xs text-emerald-700">
                        {profile.street}, {profile.neighborhood} - {profile.city}
                      </p>
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <input
                          type="text"
                          required={!pickupMode}
                          placeholder="Número da Casa/Apto"
                          value={profile.number}
                          onChange={(e) => setProfile({ ...profile, number: e.target.value })}
                          className="bg-white border border-emerald-200 rounded-xl px-3 py-2 text-xs focus:outline-none"
                        />
                        <input
                          type="text"
                          placeholder="Ponto de referência / Bloco"
                          value={profile.complement}
                          onChange={(e) => setProfile({ ...profile, complement: e.target.value })}
                          className="bg-white border border-emerald-200 rounded-xl px-3 py-2 text-xs focus:outline-none"
                        />
                      </div>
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
                    : `Taxa de Entrega (${profile.distanceKm} km)`}
                </span>
                <span>
                  {pickupMode || deliveryFee === 0
                    ? 'Grátis'
                    : `R$ ${deliveryFee.toFixed(2).replace('.', ',')}`}
                </span>
              </div>
              <div className="flex justify-between font-extrabold text-base text-slate-800 pt-2 border-t border-slate-100">
                <span>Total a Pagar</span>
                <span className="text-rose-600">R$ {total.toFixed(2).replace('.', ',')}</span>
              </div>

              <button
                type="submit"
                disabled={submittingOrder || !cartProblem.ok}
                className="w-full mt-3 bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 disabled:opacity-50 text-white font-bold py-3.5 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-2 text-sm"
              >
                <span>
                  {submittingOrder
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
      <div className="space-y-4">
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
                    <p className="text-xs text-slate-400">Hoje às {order.createdAt}</p>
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
            {showGuestFinished &&
              finishedGuestOrders.map((order) => (
                <div
                  key={order.id}
                  className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-2"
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
                  {order.status === 'Entregue' && (
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                      {order.reviewed ? (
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
                      )}
                    </div>
                  )}
                </div>
              ))}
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
      <div className="space-y-4">
        <div className="bg-slate-800 text-white rounded-3xl p-4">
          <h2 className="font-bold text-base flex items-center gap-2">
            <Store className="w-5 h-5 text-amber-400" /> Painel da Loja
          </h2>
          <p className="text-xs text-slate-300 mt-1">
            Todos os pedidos e cardápio em tempo real
          </p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button
              type="button"
              onClick={() => setAdminSection('orders')}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold ${adminSection === 'orders' ? 'bg-emerald-500 text-white' : 'bg-white/10'
                }`}
            >
              Pedidos ({ordersToShowInAdmin.length})
            </button>
            <button
              type="button"
              onClick={() => setAdminSection('products')}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold ${adminSection === 'products' ? 'bg-emerald-500 text-white' : 'bg-white/10'
                }`}
            >
              Produtos ({products.length})
            </button>
            <button
              type="button"
              onClick={() => setAdminSection('accounting')}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 ${adminSection === 'accounting' ? 'bg-emerald-500 text-white' : 'bg-white/10'
                }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>Contabilidade</span>
            </button>
            <button
              type="button"
              onClick={() => void exitAdmin()}
              className="ml-auto text-xs bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-full"
            >
              Sair
            </button>
          </div>
        </div>

        {(isPushSupported() || (isIos && !isStandalone)) && (
          <div
            className={`rounded-3xl p-3.5 border flex items-center justify-between gap-3 ${pushPermission === 'granted'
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
              <p className="opacity-85 mt-0.5">
                {pushPermission === 'granted'
                  ? 'Apenas este aparelho de administrador receberá avisos de novos pedidos e avaliações.'
                  : pushPermission === 'denied'
                    ? 'Libere as notificações nas configurações do navegador para receber alertas de novos pedidos e avaliações.'
                    : isIos && !isStandalone
                      ? 'No iPhone/iPad, instale o aplicativo na Tela de Início para receber alertas de novos pedidos e avaliações.'
                      : 'Receba no aparelho sempre que houver um novo pedido ou avaliação.'}
              </p>
            </div>
            {pushPermission !== 'granted' && pushPermission !== 'denied' && (
              <button
                type="button"
                disabled={enablingPush}
                onClick={
                  isIos && !isStandalone
                    ? () => setShowIosInstallHelp(true)
                    : () => void handleEnablePush('admin')
                }
                className="bg-rose-500 hover:bg-rose-600 disabled:opacity-50 text-white font-bold text-xs px-3.5 py-2 rounded-full shrink-0"
              >
                {isIos && !isStandalone ? 'Como ativar' : enablingPush ? 'Ativando...' : 'Ativar'}
              </button>
            )}
          </div>
        )}

        {adminMessage && (
          <p className="text-xs text-center font-semibold text-emerald-600">{adminMessage}</p>
        )}

        {adminSection === 'products' && (
          <div className="space-y-3">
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
                  onClick={handleSeedProducts}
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

            {products.map((p) => (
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
                      className={`text-xs font-bold min-w-[20px] text-center ${pendingStock[p.id] ? 'text-emerald-600' : (p.stock ?? 0) <= 0 ? 'text-rose-600' : 'text-slate-800'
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
                  onClick={() => handleDeleteProduct(p)}
                  aria-label="Remover"
                  className="p-2 rounded-full bg-rose-50 text-rose-600"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {adminSection === 'orders' && (
          <div className="space-y-4">
            {adminActiveOrders.length === 0 ? (
              <p className="text-center text-sm text-slate-500 py-6">
                {ordersToShowInAdmin.length === 0
                  ? 'Nenhum pedido recebido ainda.'
                  : 'Nenhum pedido em andamento.'}
              </p>
            ) : (
              adminActiveOrders.map(renderAdminOrder)
            )}

            {adminFinishedOrders.length > 0 && (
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
            {showAdminFinished && adminFinishedOrders.map(renderAdminOrder)}
          </div>
        )}

        {adminSection === 'accounting' && (
          <div className="space-y-4">
            {/* Resumo da Contagem de Dindins + Botão para Log de Entrada e Saída */}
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
                    {inStockFlavorsCount} sabor(es) disponíveis · {outOfStockFlavorsCount} esgotado(s) · Valor em estoque:{' '}
                    <strong className="text-slate-700">
                      R$ {totalStockValue.toFixed(2).replace('.', ',')}
                    </strong>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const next = !showAccountingLog;
                    setShowAccountingLog(next);
                    if (next) void loadStockLogs();
                  }}
                  className={`px-4 py-2.5 rounded-full text-xs font-bold inline-flex items-center gap-1.5 transition-all active:scale-95 ${showAccountingLog
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-slate-800 hover:bg-slate-900 text-white shadow-xs'
                    }`}
                >
                  <ClipboardList className="w-4 h-4 shrink-0" />
                  <span>
                    {showAccountingLog
                      ? `Ocultar Log de Entrada e Saída (${mergedStockLogs.length})`
                      : `Log de Entrada e Saída (${mergedStockLogs.length})`}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-2.5">
                  <p className="text-[11px] font-semibold text-emerald-700">Total de Entradas</p>
                  <p className="text-base font-extrabold text-emerald-800">
                    +{totalEnteredUnits} un.
                  </p>
                </div>
                <div className="bg-rose-50 border border-rose-200 rounded-2xl p-2.5">
                  <p className="text-[11px] font-semibold text-rose-600">Total de Saídas</p>
                  <p className="text-base font-extrabold text-rose-700">
                    -{totalExitedUnits} un.
                  </p>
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
                      onClick={() => void loadStockLogs()}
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
                      onClick={() => setStockLogFilter('all')}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold ${stockLogFilter === 'all'
                          ? 'bg-slate-800 text-white'
                          : 'bg-slate-100 text-slate-600'
                        }`}
                    >
                      Todos ({mergedStockLogs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStockLogFilter('in')}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold ${stockLogFilter === 'in'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                        }`}
                    >
                      Entradas ({mergedStockLogs.filter((l) => l.direction === 'in').length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStockLogFilter('out')}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold ${stockLogFilter === 'out'
                          ? 'bg-rose-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                        }`}
                    >
                      Saídas ({mergedStockLogs.filter((l) => l.direction === 'out').length})
                    </button>
                  </div>
                </div>

                {loadingStockLogs && mergedStockLogs.length === 0 ? (
                  <p className="text-center text-sm text-slate-500 py-6">Carregando log...</p>
                ) : filteredStockLogs.length === 0 ? (
                  <p className="text-center text-sm text-slate-500 py-6">
                    Nenhuma movimentação encontrada para este filtro.
                  </p>
                ) : (
                  filteredStockLogs.map((log) => {
                    const isEntry = log.direction === 'in';
                    return (
                      <div
                        key={log.id}
                        className="bg-white rounded-3xl p-4 shadow-sm border border-slate-200 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <span
                              className={`inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${isEntry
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
                            <h4 className="font-bold text-sm text-slate-800 pt-1">
                              {log.reasonLabel}
                            </h4>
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
                              className={`font-extrabold text-sm ${isEntry ? 'text-emerald-700' : 'text-rose-600'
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
                          </span>
                          <span
                            className={`font-semibold ${log.hasShipping ? 'text-amber-700' : 'text-slate-500'
                              }`}
                          >
                            Frete: {log.shippingNote}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
        )}
      </div>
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
          className="fixed inset-0 z-50 safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedProductId(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-modal-title"
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-3xl max-w-md w-full overflow-hidden shadow-2xl max-h-[90dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative h-56 sm:h-64 bg-slate-100 shrink-0">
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

            <div className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 space-y-4 overflow-y-auto">
              <div className="flex items-start justify-between gap-3">
                <div>
                  {selectedProduct.category && (
                    <span className="text-[11px] font-bold uppercase tracking-wide text-rose-500">
                      {selectedProduct.category}
                    </span>
                  )}
                  <h3
                    id="product-modal-title"
                    className="font-extrabold text-lg text-slate-800 leading-snug"
                  >
                    {selectedProduct.name}
                  </h3>
                </div>
                <span className="font-extrabold text-xl text-rose-600 shrink-0">
                  R$ {selectedProduct.price.toFixed(2).replace('.', ',')}
                </span>
              </div>

              <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">
                {selectedProduct.description || 'Sem descrição detalhada.'}
              </p>

              {isCombo(selectedProduct) && (
                <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3">
                  <p className="text-xs font-bold text-rose-700 mb-0.5">Itens do combo</p>
                  <p className="text-xs text-rose-600 leading-relaxed">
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
      <div className="fixed inset-0 z-50 safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto">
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

  {/* Modal de produto (admin) */ }
  {
    productDraft && adminUnlocked && (
      <div className="fixed inset-0 z-50 safe-modal-overlay bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
        <form
          onSubmit={handleSaveProduct}
          className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-3 shadow-2xl max-h-[90dvh] overflow-y-auto"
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
          <input
            type="text"
            inputMode="decimal"
            required
            placeholder="Preço (ex: 6,50)"
            value={productDraft.price}
            onChange={(e) => setDraft({ price: e.target.value })}
            className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
          />

          {/* Escolher foto da galeria + URL + Prévia */}
          <div className="space-y-2">
            <label className="w-full bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-2.5 px-3.5 rounded-2xl text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors">
              <ImagePlus className="w-4 h-4 text-rose-500" />
              <span>
                {processingImage
                  ? 'Processando foto...'
                  : 'Escolher foto da galeria'}
              </span>
              <input
                type="file"
                accept="image/*"
                onChange={handleGalleryUpload}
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

            {/* Galeria extra da vitrine (mais fotos e vídeos) */}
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
                  onChange={handleExtraMediaUpload}
                  disabled={processingImage || productDraft.media.length >= MAX_GALLERY_ITEMS}
                  className="hidden"
                />
              </label>

              <div className="flex gap-1.5">
                <input
                  type="url"
                  placeholder="Ou cole link de foto/vídeo (.mp4, https://...)"
                  value={newMediaUrl}
                  onChange={(e) => {
                    setImageError('');
                    setNewMediaUrl(e.target.value);
                  }}
                  className="flex-1 min-w-0 bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs"
                />
                <button
                  type="button"
                  onClick={() => handleAddMediaUrl()}
                  disabled={!newMediaUrl.trim() || productDraft.media.length >= MAX_GALLERY_ITEMS}
                  className="bg-rose-500 hover:bg-rose-600 disabled:opacity-40 text-white font-bold px-3 py-2 rounded-xl text-xs shrink-0"
                >
                  Anexar
                </button>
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

            {imageError && (
              <p className="text-xs text-rose-600 font-medium">{imageError}</p>
            )}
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
                onChange={(e) => setDraft({ stock: e.target.value.replace(/\D/g, '') })}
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
    )
  }

  {/* Aviso de estoque / notificações */ }
  {
    stockNotice && (
      <div
        role="alert"
        className="fixed safe-toast-top inset-x-3 z-50 max-w-md mx-auto bg-slate-800 text-white text-sm font-semibold rounded-2xl px-4 py-3 shadow-xl text-center"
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
        className="fixed safe-toast-top inset-x-3 z-50 max-w-md mx-auto bg-amber-500 text-white text-xs sm:text-sm font-bold rounded-2xl px-4 py-3 shadow-xl flex items-center justify-between gap-3"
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
      <div className="fixed safe-cookie-bottom inset-x-3 z-40 max-w-md mx-auto bg-white rounded-3xl shadow-2xl border border-slate-200 p-4 space-y-3">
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
      <nav className="fixed bottom-0 inset-x-0 z-30 safe-bottom-bar bg-white border-t border-slate-200 rounded-t-3xl shadow-lg overflow-hidden">
        <div className="max-w-4xl mx-auto grid grid-cols-3">
          <button
            type="button"
            onClick={() => setActiveTab('shop')}
            className={`w-full py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-xs font-semibold cursor-pointer transition-colors hover:bg-slate-100/70 active:bg-slate-100 dark:hover:bg-slate-700/40 dark:active:bg-slate-700/60 ${activeTab === 'shop' ? 'text-rose-500' : 'text-slate-400'
              }`}
          >
            <Store className="w-5 h-5" />
            <span>Início</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('cart')}
            className={`w-full py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-xs font-semibold cursor-pointer transition-colors hover:bg-slate-100/70 active:bg-slate-100 dark:hover:bg-slate-700/40 dark:active:bg-slate-700/60 ${activeTab === 'cart' ? 'text-rose-500' : 'text-slate-400'
              }`}
          >
            <span className="relative inline-flex">
              <ShoppingBag className="w-5 h-5" />
              {totalItems > 0 && (
                <span className="absolute -top-1.5 -right-2 bg-rose-500 text-white text-[10px] font-bold min-w-[16px] h-4 px-1 rounded-full flex items-center justify-center">
                  {totalItems}
                </span>
              )}
            </span>
            <span>Carrinho</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('orders')}
            className={`w-full py-2.5 px-2 flex flex-col items-center justify-center gap-1 text-xs font-semibold cursor-pointer transition-colors hover:bg-slate-100/70 active:bg-slate-100 dark:hover:bg-slate-700/40 dark:active:bg-slate-700/60 ${activeTab === 'orders' ? 'text-rose-500' : 'text-slate-400'
              }`}
          >
            <Package className="w-5 h-5" />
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
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-4 shadow-2xl border border-slate-200 text-center">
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
    </div>
  );
}

export default App;
