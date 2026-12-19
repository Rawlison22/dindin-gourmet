import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { auth, db } from '../firebase';
import type { Coupon } from '../types';

// Correção A6 (lado admin):
// - Criar cupom com código que já existe FALHA (antes sobrescrevia e zerava
//   usedCount, reabrindo cupom esgotado).
// - Renomear é transacional: copia o documento preservando usedCount,
//   createdAtTimestamp e expiresAt, migra a subcoleção `usages` (controle
//   "1 por cliente") e só então apaga o código antigo. Se o destino já
//   existir, nada é alterado.

const COLLECTION = 'coupons';

// Renomear/excluir passa pelo servidor (D7): bloqueia com pedido pendente
// em vez de orfanar o uso do cupom.
async function couponAdminApi(body: Record<string, unknown>): Promise<void> {
  const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
  const res = await fetch('/api/place-order', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new Error(data?.error || 'Não foi possível concluir a ação no cupom.');
}

export const normalizeCouponCode = (raw: string): string =>
  raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);

export function subscribeCoupons(
  onData: (coupons: Coupon[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  if (!db) {
    onData([]);
    return () => {};
  }
  return onSnapshot(
    collection(db, COLLECTION),
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data() || {};
          return {
            code: d.id,
            type: (['percent', 'fixed', 'free_shipping', 'shipping_percent', 'shipping_fixed'].includes(
              data.type
            )
              ? data.type
              : 'percent') as Coupon['type'],
            value: Number.isFinite(Number(data.value)) ? Math.max(0, Number(data.value)) : 0,
            minSubtotal: data.minSubtotal ? Number(data.minSubtotal) : undefined,
            maxUses: data.maxUses ? Number(data.maxUses) : undefined,
            onePerCustomer: Boolean(data.onePerCustomer),
            usedCount: Number(data.usedCount || 0),
            active: data.active !== false,
            expiresAt: data.expiresAt ? Number(data.expiresAt) : undefined,
            createdAtTimestamp: Number(data.createdAtTimestamp || 0) || undefined,
          } satisfies Coupon;
        })
        .sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
      onData(list);
    },
    onError
  );
}

export async function saveCoupon(
  coupon: Omit<Coupon, 'usedCount' | 'createdAtTimestamp'>,
  options?: { isEdit?: boolean; previousCode?: string; usedCount?: number }
): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  const firestore = db;
  const code = normalizeCouponCode(coupon.code);
  if (!code) throw new Error('Informe um código válido para o cupom.');
  const prevCode = options?.previousCode ? normalizeCouponCode(options.previousCode) : '';
  const isRename = Boolean(options?.isEdit && prevCode && prevCode !== code);

  // Campos editáveis (sem usedCount/createdAtTimestamp/expiresAt, que são
  // preservados do documento existente salvo definição explícita).
  const editable: Record<string, unknown> = {
    type: coupon.type,
    value: coupon.type === 'free_shipping' ? 0 : Math.max(0, Number(coupon.value) || 0),
    active: coupon.active,
    onePerCustomer: Boolean(coupon.onePerCustomer),
  };
  const minSubtotal =
    coupon.minSubtotal && coupon.minSubtotal > 0 ? coupon.minSubtotal : undefined;
  const maxUses = coupon.maxUses && coupon.maxUses > 0 ? Math.floor(coupon.maxUses) : undefined;
  // expiresAt: >0 define, 0 remove, undefined mantém o existente
  const expiresAt =
    coupon.expiresAt === undefined
      ? undefined
      : coupon.expiresAt > 0
        ? coupon.expiresAt
        : null;

  const targetRef = doc(firestore, COLLECTION, code);

  if (!options?.isEdit) {
    // Criação: falha se o código já existe (nunca sobrescreve/zera usos)
    await runTransaction(firestore, async (tx) => {
      const existing = await tx.get(targetRef);
      if (existing.exists()) {
        throw new Error(`Já existe um cupom com o código ${code}. Edite o existente ou escolha outro código.`);
      }
      tx.set(targetRef, {
        ...editable,
        ...(minSubtotal !== undefined ? { minSubtotal } : {}),
        ...(maxUses !== undefined ? { maxUses } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        usedCount: 0,
        createdAtTimestamp: Date.now(),
      });
    });
    return;
  }

  if (!isRename) {
    // Edição no mesmo código: preserva usedCount/createdAtTimestamp e, se
    // expiresAt não foi informado, também a validade existente.
    await runTransaction(firestore, async (tx) => {
      const existing = await tx.get(targetRef);
      if (!existing.exists()) {
        throw new Error(`Cupom ${code} não encontrado. Recarregue a lista e tente de novo.`);
      }
      tx.update(targetRef, {
        ...editable,
        minSubtotal: minSubtotal !== undefined ? minSubtotal : deleteField(),
        maxUses: maxUses !== undefined ? maxUses : deleteField(),
        ...(expiresAt === undefined
          ? {}
          : expiresAt === null
            ? { expiresAt: deleteField() }
            : { expiresAt }),
      });
    });
    return;
  }

  // Renomear pelo servidor (guardado: bloqueia com pedido pendente e migra
  // usages/usedCount); depois grava os campos editados no código novo.
  await couponAdminApi({ action: 'coupon-rename', from: prevCode, to: code });
  await runTransaction(firestore, async (tx) => {
    const existing = await tx.get(targetRef);
    if (!existing.exists()) {
      throw new Error(`Cupom renomeado para ${code}, mas não foi encontrado para salvar os campos. Recarregue a lista.`);
    }
    tx.update(targetRef, {
      ...editable,
      minSubtotal: minSubtotal !== undefined ? minSubtotal : deleteField(),
      maxUses: maxUses !== undefined ? maxUses : deleteField(),
      ...(expiresAt === undefined
        ? {}
        : expiresAt === null
          ? { expiresAt: deleteField() }
          : { expiresAt }),
    });
  });
}
export async function toggleCouponActive(code: string, active: boolean): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await updateDoc(doc(db, COLLECTION, code), { active });
}

export async function deleteCoupon(code: string): Promise<void> {
  await couponAdminApi({ action: 'coupon-delete', code });
}
