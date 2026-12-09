import React, { useState, useEffect } from 'react';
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
  Sparkles,
  UserCheck,
  ShieldCheck,
  Copy,
  Check,
  Sun,
  Moon,
  Pencil,
  X
} from 'lucide-react';
import type { Product, CartItem, CustomerProfile, Order, OrderStatus } from './types';
import { INITIAL_PRODUCTS } from './data/mockProducts';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth, firebaseReady } from './firebase';
import { subscribeProducts, saveProduct, deleteProduct, seedProducts } from './services/productService';
import { calculateShippingByCep } from './services/shippingService';

const CONSENT_KEY = 'dindin_cookie_consent';
const SAVED_KEYS = [
  'dindin_guest_id',
  'dindin_customer_profile',
  'dindin_orders',
  'dindin_theme',
];
type Consent = 'accepted' | 'declined' | null;
type Theme = 'light' | 'dark';

// UID da conta do administrador (a regra de segurança de verdade está no firestore.rules)
const ADMIN_UID = import.meta.env.VITE_ADMIN_UID as string | undefined;
const DEFAULT_IMAGE =
  'https://images.unsplash.com/photo-1563805042-7684c019e1cb?auto=format&fit=crop&w=600&q=80';

interface ProductDraft {
  id?: string;
  name: string;
  description: string;
  price: string;
  category: Product['category'];
  image: string;
  badge: string;
  available: boolean;
}

const emptyDraft = (): ProductDraft => ({
  name: '',
  description: '',
  price: '',
  category: 'Gourmet',
  image: '',
  badge: '',
  available: true,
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

export function App() {
  // Consentimento de cookies: só salvamos dados do cliente se ele aceitar
  const [consent, setConsent] = useState<Consent>(() => {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === 'accepted' || v === 'declined' ? v : null;
  });
  const saveAllowed = consent === 'accepted';

  // Usuário temporário: o ID só é guardado se o cliente aceitar os cookies
  const [guestId] = useState<string>(() => {
    const saved = saveAllowed ? localStorage.getItem('dindin_guest_id') : null;
    return saved || 'CLI-' + Math.random().toString(36).substring(2, 8).toUpperCase();
  });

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
  const adminUnlocked = !!adminUser && !!ADMIN_UID && adminUser.uid === ADMIN_UID;

  // Painel da loja
  const [adminSection, setAdminSection] = useState<'products' | 'orders'>('products');
  const [productDraft, setProductDraft] = useState<ProductDraft | null>(null);
  const [savingProduct, setSavingProduct] = useState<boolean>(false);
  const [adminMessage, setAdminMessage] = useState<string>('');

  // Estados principais
  const [activeTab, setActiveTab] = useState<'shop' | 'cart' | 'orders' | 'admin'>('shop');
  const [products, setProducts] = useState<Product[]>(firebaseReady ? [] : INITIAL_PRODUCTS);
  const [productsLoading, setProductsLoading] = useState<boolean>(firebaseReady);
  const [productsError, setProductsError] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('Todos');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [cart, setCart] = useState<CartItem[]>([]);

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

  // Frete e Checkout
  const [deliveryFee, setDeliveryFee] = useState<number>(0);
  const [loadingCep, setLoadingCep] = useState<boolean>(false);
  const [cepError, setCepError] = useState<string>('');
  const [cepCalculated, setCepCalculated] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'credit_card' | 'cash'>('pix');
  const [changeFor, setChangeFor] = useState<string>('');
  const [pixModalOrder, setPixModalOrder] = useState<Order | null>(null);
  const [copiedPix, setCopiedPix] = useState<boolean>(false);

  // Pedidos (guardados no aparelho só com consentimento; depois migram para o Firestore)
  const [orders, setOrders] = useState<Order[]>(() =>
    readSaved<Order[]>('dindin_orders', saveAllowed, [])
  );

  useEffect(() => {
    if (saveAllowed) localStorage.setItem('dindin_orders', JSON.stringify(orders));
  }, [orders, saveAllowed]);

  useEffect(() => {
    if (saveAllowed) localStorage.setItem('dindin_customer_profile', JSON.stringify(profile));
  }, [profile, saveAllowed]);

  useEffect(() => {
    if (saveAllowed) localStorage.setItem('dindin_guest_id', guestId);
  }, [guestId, saveAllowed]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    if (saveAllowed) localStorage.setItem('dindin_theme', theme);
  }, [theme, saveAllowed]);

  // O painel da loja só abre pelo endereço /#admin (não aparece para o cliente)
  useEffect(() => {
    const sync = () => {
      if (window.location.hash === '#admin') setActiveTab('admin');
      else setActiveTab((prev) => (prev === 'admin' ? 'shop' : prev));
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  const handleConsent = (choice: 'accepted' | 'declined') => {
    localStorage.setItem(CONSENT_KEY, choice);
    if (choice === 'declined') SAVED_KEYS.forEach((k) => localStorage.removeItem(k));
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

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminLoginError('');
    if (!auth) {
      setAdminLoginError('Firebase ainda não configurado (confira o arquivo .env).');
      return;
    }
    try {
      const cred = await signInWithEmailAndPassword(auth, adminEmail.trim(), adminPassword);
      if (!ADMIN_UID || cred.user.uid !== ADMIN_UID) {
        await signOut(auth);
        setAdminLoginError('Esta conta não é a do administrador.');
        return;
      }
      setAdminPassword('');
    } catch {
      setAdminLoginError('E-mail ou senha incorretos.');
    }
  };

  const exitAdmin = () => {
    if (auth) void signOut(auth);
    window.location.hash = '';
    setActiveTab('shop');
  };

  const openNewProduct = () => setProductDraft(emptyDraft());

  const openEditProduct = (p: Product) =>
    setProductDraft({
      id: p.id,
      name: p.name,
      description: p.description,
      price: String(p.price).replace('.', ','),
      category: p.category,
      image: p.image,
      badge: p.badge || '',
      available: p.available,
    });

  const setDraft = (patch: Partial<ProductDraft>) =>
    setProductDraft((d) => (d ? { ...d, ...patch } : d));

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productDraft) return;
    const price = parseFloat(productDraft.price.replace(',', '.'));
    if (!productDraft.name.trim() || Number.isNaN(price) || price < 0) {
      setAdminMessage('Informe um nome e um preço válido.');
      return;
    }
    setSavingProduct(true);
    try {
      await saveProduct({
        id: productDraft.id,
        name: productDraft.name.trim(),
        description: productDraft.description.trim(),
        price: Math.round(price * 100) / 100,
        category: productDraft.category,
        image: productDraft.image.trim() || DEFAULT_IMAGE,
        badge: productDraft.badge.trim() || undefined,
        available: productDraft.available,
      });
      setProductDraft(null);
      setAdminMessage('Produto salvo!');
    } catch {
      setAdminMessage('Não foi possível salvar. Confira o login e as regras do Firestore.');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async (p: Product) => {
    if (!window.confirm(`Remover "${p.name}" do cardápio?`)) return;
    try {
      await deleteProduct(p.id);
      setAdminMessage('Produto removido.');
    } catch {
      setAdminMessage('Não foi possível remover. Confira o login e as regras do Firestore.');
    }
  };

  const handleSeedProducts = async () => {
    try {
      await seedProducts();
      setAdminMessage('Cardápio inicial importado!');
    } catch {
      setAdminMessage('Não foi possível importar. Confira o login e as regras do Firestore.');
    }
  };

  // Funções do Carrinho
  const addToCart = (product: Product) => {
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

  const subtotal = cart.reduce((acc, item) => acc + item.product.price * item.quantity, 0);
  const totalItems = cart.reduce((acc, item) => acc + item.quantity, 0);
  const total = subtotal + deliveryFee;

  // Cálculo de Frete
  const handleCalculateCep = async () => {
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

  // Finalizar Pedido
  const handleCheckout = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile.name || !profile.whatsapp || !cepCalculated || !profile.number) {
      alert('Preencha seu nome, WhatsApp, calcule o CEP e informe o número da casa.');
      return;
    }

    const newOrder: Order = {
      id: 'PED-' + Math.floor(1000 + Math.random() * 9000),
      customer: { ...profile, guestId },
      items: [...cart],
      subtotal,
      deliveryFee,
      total,
      paymentMethod,
      changeFor: paymentMethod === 'cash' ? changeFor : undefined,
      status: 'Recebido',
      createdAt: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };

    setOrders((prev) => [newOrder, ...prev]);
    setCart([]);

    if (paymentMethod === 'pix') {
      setPixModalOrder(newOrder);
    }

    setActiveTab('orders');
  };

  const updateOrderStatus = (orderId: string, newStatus: OrderStatus) => {
    setOrders((prev) =>
      prev.map((order) => (order.id === orderId ? { ...order, status: newStatus } : order))
    );
  };

  const filteredProducts = products.filter((p) => {
    if (!p.available) return false;
    const matchesCategory = selectedCategory === 'Todos' || p.category === selectedCategory;
    const matchesSearch =
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.description.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCategory && matchesSearch;
  });

  const categories = ['Todos', 'Gourmet', 'Caseiro', 'Combos', 'Adicionais'];

  return (
    <div className="min-h-screen pb-24 bg-slate-50 text-slate-800">
      {/* Header Estilo Marketplace */}
      <header className="sticky top-0 z-30 bg-gradient-to-r from-rose-500 via-pink-500 to-orange-500 text-white shadow-md rounded-b-3xl">
        <div className="max-w-4xl mx-auto px-4 pt-4 pb-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div className="bg-white/20 p-2 rounded-2xl backdrop-blur-sm">
                <Sparkles className="w-6 h-6 text-yellow-200" />
              </div>
              <div>
                <h1 className="font-extrabold text-lg leading-tight tracking-tight">
                  Geladinho & Dindin Gourmet
                </h1>
                <p className="text-xs text-pink-100 flex items-center gap-1">
                  <MapPin className="w-3 h-3" /> Saída: Cond. Bosque Tropical
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="bg-white/15 backdrop-blur-md p-2 rounded-full border border-white/20 active:scale-95 transition-all"
              aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-yellow-200" /> : <Moon className="w-4 h-4" />}
            </button>
            {/* Badge de Usuário Prévio */}
            <div className="bg-white/15 backdrop-blur-md px-3 py-1.5 rounded-full flex items-center gap-1.5 text-xs font-medium border border-white/20">
              <UserCheck className="w-3.5 h-3.5 text-emerald-200" />
              <span>{adminUnlocked ? 'admin' : profile.name ? profile.name.split(' ')[0] : guestId}</span>
            </div>
            </div>
          </div>

          {/* Barra de Busca Arredondada */}
          {activeTab === 'shop' && (
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar sabor de dindin, combo, brownie..."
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
        {/* ABA 1: LOJA / CATÁLOGO */}
        {activeTab === 'shop' && (
          <div className="space-y-5">
            {/* Banner Promocional Frete */}
            <div className="bg-gradient-to-r from-amber-100 to-orange-100 border border-orange-200 rounded-3xl p-4 flex items-center justify-between shadow-sm">
              <div>
                <span className="inline-block bg-orange-500 text-white text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full mb-1">
                  Entrega Rápida
                </span>
                <h2 className="font-bold text-slate-800 text-sm sm:text-base">
                  Frete GRÁTIS até 4 km do Bosque Tropical!
                </h2>
                <p className="text-xs text-slate-600">
                  Acima de 4 km, apenas R$ 2,00 por km adicional.
                </p>
              </div>
              <Truck className="w-10 h-10 text-orange-500 shrink-0" />
            </div>

            {/* Carrossel de Categorias */}
            <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
                    selectedCategory === cat
                      ? 'bg-rose-500 text-white shadow-md shadow-rose-200'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {cat}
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
              <p className="text-center text-sm text-slate-500 py-6">Nenhum produto encontrado.</p>
            )}

            {/* Grid de Produtos Estilo Shopee */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
              {filteredProducts.map((product) => {
                const qty = getProductQty(product.id);
                return (
                  <div
                    key={product.id}
                    className="bg-white rounded-3xl overflow-hidden shadow-sm border border-slate-100 flex flex-col justify-between hover:shadow-md transition-shadow"
                  >
                    <div>
                      <div className="relative h-36 bg-slate-100">
                        <img
                          src={product.image}
                          alt={product.name}
                          className="w-full h-full object-cover"
                        />
                        {product.badge && (
                          <span className="absolute top-2.5 left-2.5 bg-rose-500 text-white text-[10px] font-bold px-2.5 py-0.5 rounded-full shadow">
                            {product.badge}
                          </span>
                        )}
                      </div>
                      <div className="p-3">
                        <span className="text-[10px] font-semibold text-rose-500 uppercase tracking-wider">
                          {product.category}
                        </span>
                        <h3 className="font-bold text-slate-800 text-sm line-clamp-1 mt-0.5">
                          {product.name}
                        </h3>
                        <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                          {product.description}
                        </p>
                      </div>
                    </div>

                    <div className="px-3 pb-3 pt-1 flex items-center justify-between">
                      <span className="font-extrabold text-rose-600 text-base">
                        R$ {product.price.toFixed(2).replace('.', ',')}
                      </span>

                      {qty === 0 ? (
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
        )}

        {/* ABA 2: CARRINHO E CHECKOUT */}
        {activeTab === 'cart' && (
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
                      </div>
                      <div className="flex items-center gap-2 bg-slate-100 rounded-full px-2.5 py-1">
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.product.id, -1)}
                          className="text-slate-600"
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
                          onClick={() => updateQuantity(item.product.id, 1)}
                          className="text-slate-600"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Dados do Cliente e Entrega (Sem necessidade de senha/cadastro) */}
                <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-sm text-slate-800 flex items-center gap-1.5">
                      <MapPin className="w-4 h-4 text-rose-500" /> Entrega & Identificação Rápida
                    </h3>
                    <span className="text-[11px] bg-slate-100 text-slate-500 px-2 py-0.5 rounded-full">
                      ID: {guestId}
                    </span>
                  </div>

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

                  {/* Cálculo de CEP */}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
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
                          required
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
                </div>

                {/* Forma de Pagamento */}
                <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-3">
                  <h3 className="font-bold text-sm text-slate-800 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-rose-500" /> Pagamento
                  </h3>

                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('pix')}
                      className={`p-3 rounded-2xl border text-center flex flex-col items-center gap-1.5 transition-all ${
                        paymentMethod === 'pix'
                          ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      <QrCode className="w-5 h-5" />
                      <span className="text-xs">Pix Online</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPaymentMethod('credit_card')}
                      className={`p-3 rounded-2xl border text-center flex flex-col items-center gap-1.5 transition-all ${
                        paymentMethod === 'credit_card'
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
                      className={`p-3 rounded-2xl border text-center flex flex-col items-center gap-1.5 transition-all ${
                        paymentMethod === 'cash'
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

                  {paymentMethod === 'credit_card' && (
                    <div className="bg-blue-50 text-blue-800 text-xs p-3 rounded-2xl">
                      Checkout transparente Mercado Pago será ativado na próxima etapa com suas credenciais.
                    </div>
                  )}
                </div>

                {/* Resumo Final */}
                <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-2">
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Subtotal ({totalItems} itens)</span>
                    <span>R$ {subtotal.toFixed(2).replace('.', ',')}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Taxa de Entrega ({profile.distanceKm} km)</span>
                    <span>
                      {deliveryFee === 0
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
                    className="w-full mt-3 bg-gradient-to-r from-rose-500 to-orange-500 hover:opacity-95 text-white font-bold py-3.5 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center gap-2 text-sm"
                  >
                    <span>Finalizar Pedido</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* ABA 3: MEUS PEDIDOS E ACOMPANHAMENTO */}
        {activeTab === 'orders' && (
          <div className="space-y-4">
            <h2 className="font-extrabold text-lg text-slate-800 flex items-center gap-2">
              <Clock className="w-5 h-5 text-rose-500" /> Meus Pedidos ({guestId})
            </h2>

            {orders.length === 0 ? (
              <div className="bg-white rounded-3xl p-8 text-center border border-slate-100">
                <p className="text-slate-500 text-sm">Você ainda não realizou nenhum pedido.</p>
              </div>
            ) : (
              orders.map((order) => {
                const steps: OrderStatus[] = [
                  'Recebido',
                  'Em Preparo',
                  'Saiu para Entrega',
                  'Entregue',
                ];
                const currentStepIndex = steps.indexOf(order.status);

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
                      <span className="bg-rose-100 text-rose-700 font-bold text-xs px-3 py-1 rounded-full">
                        {order.status}
                      </span>
                    </div>

                    {/* Barra de Progresso Estilo Shopee */}
                    <div className="grid grid-cols-4 gap-1 text-center">
                      {steps.map((step, idx) => {
                        const active = idx <= currentStepIndex;
                        return (
                          <div key={step} className="flex flex-col items-center gap-1">
                            <div
                              className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                                active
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
                              className={`text-[10px] leading-tight ${
                                active ? 'font-bold text-slate-700' : 'text-slate-400'
                              }`}
                            >
                              {step}
                            </span>
                          </div>
                        );
                      })}
                    </div>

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
                        <span>Total ({order.paymentMethod.toUpperCase()})</span>
                        <span>R$ {order.total.toFixed(2).replace('.', ',')}</span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ABA 4: PAINEL ADMIN (Para gerenciar status dos pedidos) */}
        {activeTab === 'admin' && !adminUnlocked && (
          <form
            onSubmit={handleAdminLogin}
            className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 space-y-3 max-w-sm mx-auto"
          >
            <h2 className="font-extrabold text-lg text-slate-800 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-amber-500" /> Acesso da loja
            </h2>
            {!firebaseReady && (
              <p className="text-xs text-rose-600">Firebase não configurado: confira o arquivo .env.</p>
            )}
            <input
              type="email"
              autoComplete="username"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              placeholder="E-mail do administrador"
              className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800"
            />
            <input
              type="password"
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
            <button type="button" onClick={exitAdmin} className="w-full text-xs text-slate-400">
              Voltar para a loja
            </button>
          </form>
        )}

        {activeTab === 'admin' && adminUnlocked && (
          <div className="space-y-4">
            <div className="bg-slate-800 text-white rounded-3xl p-4">
              <h2 className="font-bold text-base flex items-center gap-2">
                <Store className="w-5 h-5 text-amber-400" /> Painel da Loja
              </h2>
              <p className="text-xs text-slate-300 mt-1">
                Logado como <strong>admin</strong>
              </p>
              <div className="flex flex-wrap gap-2 mt-3">
                <button
                  type="button"
                  onClick={() => setAdminSection('products')}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                    adminSection === 'products' ? 'bg-emerald-500 text-white' : 'bg-white/10'
                  }`}
                >
                  Produtos
                </button>
                <button
                  type="button"
                  onClick={() => setAdminSection('orders')}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                    adminSection === 'orders' ? 'bg-emerald-500 text-white' : 'bg-white/10'
                  }`}
                >
                  Pedidos
                </button>
                <button
                  type="button"
                  onClick={exitAdmin}
                  className="ml-auto text-xs bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-full"
                >
                  Sair
                </button>
              </div>
            </div>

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
                        {p.category} · R$ {p.price.toFixed(2).replace('.', ',')}
                        {!p.available && ' · Indisponível'}
                      </p>
                    </div>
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
                <p className="text-xs text-slate-500 text-center">
                  Por enquanto, aparecem aqui só os pedidos feitos neste aparelho.
                </p>
            {orders.length === 0 ? (
              <p className="text-center text-sm text-slate-500 py-6">
                Nenhum pedido recebido ainda. Faça um pedido teste na loja!
              </p>
            ) : (
              orders.map((order) => (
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
                        WhatsApp: {order.customer.whatsapp} | ID: {order.customer.guestId}
                      </p>
                      <p className="text-xs text-slate-600 mt-1">
                        📍 {order.customer.street}, {order.customer.number} ({order.customer.neighborhood}) —{' '}
                        <strong>{order.customer.distanceKm} km</strong>
                      </p>
                    </div>
                    <span className="font-extrabold text-rose-600 text-sm">
                      R$ {order.total.toFixed(2).replace('.', ',')}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
                    {(['Recebido', 'Em Preparo', 'Saiu para Entrega', 'Entregue'] as OrderStatus[]).map(
                      (status) => (
                        <button
                          key={status}
                          onClick={() => updateOrderStatus(order.id, status)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all ${
                            order.status === status
                              ? 'bg-emerald-500 text-white'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {status}
                        </button>
                      )
                    )}
                  </div>
                </div>
              ))
            )}
              </div>
            )}
          </div>
        )}

        <div className="text-center pt-6">
          <button onClick={reopenConsent} className="text-[11px] text-slate-400 underline">
            Preferências de cookies
          </button>
        </div>
      </main>

      {/* Modal de produto (admin) */}
      {productDraft && adminUnlocked && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProduct}
            className="bg-white rounded-3xl max-w-sm w-full p-5 space-y-3 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-base text-slate-800">
                {productDraft.id ? 'Editar produto' : 'Novo produto'}
              </h3>
              <button type="button" onClick={() => setProductDraft(null)} aria-label="Fechar">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <input
              type="text"
              required
              maxLength={80}
              placeholder="Nome do produto"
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
                className="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
              />
              <select
                value={productDraft.category}
                onChange={(e) => setDraft({ category: e.target.value as Product['category'] })}
                className="bg-slate-50 border border-slate-200 rounded-2xl px-3 py-2.5 text-sm"
              >
                {categories.slice(1).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="url"
              maxLength={500}
              placeholder="Link da foto (https://...)"
              value={productDraft.image}
              onChange={(e) => setDraft({ image: e.target.value })}
              className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm"
            />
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
              disabled={savingProduct}
              className="w-full bg-rose-500 text-white font-bold py-3 rounded-full text-sm disabled:opacity-50"
            >
              {savingProduct ? 'Salvando...' : 'Salvar produto'}
            </button>
          </form>
        </div>
      )}

      {/* Modal Pix Copia e Cola */}
      {pixModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <QrCode className="w-6 h-6" />
            </div>
            <h3 className="font-extrabold text-lg text-slate-800">Pagamento via Pix</h3>
            <p className="text-xs text-slate-500">
              Valor total: <strong>R$ {pixModalOrder.total.toFixed(2).replace('.', ',')}</strong>
            </p>
            <div className="bg-slate-100 p-3 rounded-2xl text-[11px] font-mono break-all text-slate-600">
              00020126580014BR.GOV.BCB.PIX0136dindin-bosque-tropical-pix-key5204000053039865802BR
            </div>
            <button
              onClick={() => {
                navigator.clipboard.writeText(
                  '00020126580014BR.GOV.BCB.PIX0136dindin-bosque-tropical-pix-key5204000053039865802BR'
                );
                setCopiedPix(true);
                setTimeout(() => setCopiedPix(false), 2000);
              }}
              className="w-full bg-emerald-500 text-white font-bold py-3 rounded-full text-xs flex items-center justify-center gap-2"
            >
              {copiedPix ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copiedPix ? 'Código Copiado!' : 'Copiar Código Pix'}
            </button>
            <button
              onClick={() => setPixModalOrder(null)}
              className="text-xs text-slate-400 hover:text-slate-600 font-medium"
            >
              Fechar e acompanhar pedido
            </button>
          </div>
        </div>
      )}

      {/* Aviso de cookies */}
      {consent === null && (
        <div className="fixed bottom-20 inset-x-3 z-40 max-w-md mx-auto bg-white rounded-3xl shadow-2xl border border-slate-200 p-4 space-y-3">
          <p className="text-xs text-slate-600 leading-relaxed">
            🍪 Posso lembrar de você neste aparelho? Se aceitar, guardo seu nome, endereço, pedidos
            anteriores e o tema escolhido. Se recusar, você faz o pedido normalmente e nada fica salvo.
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
      )}

      {/* Barra de Navegação Inferior Fixa (Estilo App Mobile) */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 rounded-t-3xl shadow-lg">
        <div className="max-w-4xl mx-auto flex justify-around py-2.5">
          <button
            onClick={() => setActiveTab('shop')}
            className={`flex flex-col items-center gap-1 text-xs font-semibold ${
              activeTab === 'shop' ? 'text-rose-500' : 'text-slate-400'
            }`}
          >
            <Store className="w-5 h-5" />
            <span>Início</span>
          </button>

          <button
            onClick={() => setActiveTab('cart')}
            className={`relative flex flex-col items-center gap-1 text-xs font-semibold ${
              activeTab === 'cart' ? 'text-rose-500' : 'text-slate-400'
            }`}
          >
            <ShoppingBag className="w-5 h-5" />
            {totalItems > 0 && (
              <span className="absolute -top-1 right-1 bg-rose-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
                {totalItems}
              </span>
            )}
            <span>Carrinho</span>
          </button>

          <button
            onClick={() => setActiveTab('orders')}
            className={`flex flex-col items-center gap-1 text-xs font-semibold ${
              activeTab === 'orders' ? 'text-rose-500' : 'text-slate-400'
            }`}
          >
            <Package className="w-5 h-5" />
            <span>Pedidos</span>
          </button>

          {adminUnlocked && (
          <button
            onClick={() => setActiveTab('admin')}
            className={`flex flex-col items-center gap-1 text-xs font-semibold ${
              activeTab === 'admin' ? 'text-amber-600' : 'text-slate-400'
            }`}
          >
            <ShieldCheck className="w-5 h-5" />
            <span>Admin</span>
          </button>
          )}
        </div>
      </nav>
    </div>
  );
}

export default App;
