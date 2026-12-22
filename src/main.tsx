import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'

// Página separada do estoque de produção (só admin): /producao abre direto
// nela, sem carregar a vitrine do cliente.
const ProductionPage = lazy(() =>
  import('./components/ProductionPage.tsx').then((m) => ({ default: m.ProductionPage }))
)
const isProductionPage = window.location.pathname.replace(/\/+$/, '') === '/producao'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {isProductionPage ? (
        <Suspense fallback={<p className="text-center text-sm text-slate-500 py-16">Carregando…</p>}>
          <ProductionPage />
        </Suspense>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
)
