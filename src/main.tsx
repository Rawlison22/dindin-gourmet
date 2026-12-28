import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { Analytics } from '@vercel/analytics/react'

// Separação cliente × administrador (pedido do Luan em 2026-12-21):
// - Loja do cliente (/): só a loja, sem nenhum rastro de administrador.
// - Administração (/admin): login normal de sempre e tudo junto — painel
//   completo e estoque de produção como seção. Mesmo banco/APIs da loja.
// Painel e produção são chunks separados: o cliente não baixa esse código
// no carregamento inicial da loja.
const App = lazy(() => import('./App.tsx').then((m) => ({ default: m.App })))

const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
const params = new URLSearchParams(window.location.search)

// Links antigos do admin dentro da loja (?tab=admin, #admin) e a página
// solta de produção (/producao) vão para a entrada do administrador,
// preservando o destino da notificação (pedido/item da moderação).
const isLegacyAdminLink =
  pathname === '/' && (params.get('tab') === 'admin' || window.location.hash === '#admin')
if (isLegacyAdminLink || pathname === '/producao') {
  const target = new URLSearchParams()
  for (const key of ['adminOrder', 'adminSection', 'adminItem']) {
    const value = params.get(key)
    if (value) target.set(key, value)
  }
  if (pathname === '/producao') target.set('secao', 'producao')
  const query = target.toString()
  window.location.replace(`/admin${query ? `?${query}` : ''}`)
} else {
  const adminEntry = pathname === '/admin'
  if (adminEntry) document.title = 'Administração | Dindins Gourmet'
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <Suspense fallback={<p className="text-center text-sm text-slate-500 py-16">Carregando…</p>}>
          <App adminEntry={adminEntry} />
          <Analytics />
        </Suspense>
      </ErrorBoundary>
    </StrictMode>,
  )
}
