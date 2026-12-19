import React from 'react';

// Error boundary (N1): um dado malformado ou erro de renderização não apaga
// a loja inteira — mostra tela de recuperação com recarregar e limpar os
// dados locais deste aparelho.
interface ErrorBoundaryProps {
  children: React.ReactNode;
  compact?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

const LOCAL_KEYS = [
  'dindin_cart',
  'dindin_customer_profile',
  'dindin_orders',
  'dindin_guest_id',
  'dindin_cookie_consent',
  'dindin_pending_order',
  'dindin_theme',
];

async function clearLocalData(): Promise<void> {
  try {
    for (const key of LOCAL_KEYS) localStorage.removeItem(key);
  } catch {
    // ignore
  }
  try {
    sessionStorage.clear();
  } catch {
    // ignore
  }
  try {
    document.cookie = 'dindin_guest_id=; Path=/; Max-Age=0; SameSite=Lax';
  } catch {
    // ignore
  }
  try {
    if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase('dindin_device_db');
  } catch {
    // ignore
  }
  try {
    if (typeof caches !== 'undefined') await caches.delete('dindin-device-v1');
  } catch {
    // ignore
  }
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('[ErrorBoundary]', error);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        role="alert"
        className={
          this.props.compact
            ? 'bg-white rounded-3xl p-6 text-center border border-rose-200 shadow-sm space-y-3'
            : 'min-h-[100dvh] bg-slate-50 flex items-center justify-center p-4'
        }
      >
        <div className="max-w-sm mx-auto space-y-3 text-center">
          <p className="text-4xl" aria-hidden="true">
            🍨
          </p>
          <h1 className="font-extrabold text-lg text-slate-800">Algo travou por aqui</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            A loja encontrou um problema ao carregar esta tela. Recarregue a página; se continuar,
            limpe os dados salvos neste aparelho (carrinho, perfil e pedidos locais) e tente de
            novo. Pedidos já feitos continuam registrados na loja.
          </p>
          <div className="space-y-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full bg-gradient-to-r from-rose-500 to-orange-500 text-white font-bold py-3 rounded-full shadow-lg shadow-rose-200 text-sm"
            >
              Recarregar a loja
            </button>
            <button
              type="button"
              onClick={() => {
                void clearLocalData().finally(() => window.location.reload());
              }}
              className="w-full bg-white border border-rose-200 text-rose-600 font-semibold py-2.5 rounded-full text-xs"
            >
              Limpar dados locais e recarregar
            </button>
          </div>
        </div>
      </div>
    );
  }
}
