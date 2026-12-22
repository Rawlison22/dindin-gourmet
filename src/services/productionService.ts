// Cliente da API de produção (/api/production, só admin autenticado).
// Erro do servidor vira Error com a mensagem dele — a página mostra na tela
// e nada é dado como feito sem a resposta de sucesso.
import { auth } from '../firebase';
import type { ProductionState } from '../types';

async function productionRequest<T>(init: RequestInit): Promise<T> {
  const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
  if (!token) throw new Error('Sessão do administrador não encontrada. Entre de novo.');
  const res = await fetch('/api/production', {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new Error(
      typeof data?.error === 'string' && data.error
        ? data.error
        : 'Não consegui falar com o servidor. Nada foi alterado; confira a internet e tente de novo.'
    );
  }
  return data as T;
}

export function fetchProductionState(): Promise<ProductionState> {
  return productionRequest<ProductionState>({ method: 'GET' });
}

export function productionAction<T = Record<string, unknown>>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  return productionRequest<T>({
    method: 'POST',
    body: JSON.stringify({ action, ...payload }),
  });
}
