import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import type { Coupon } from '../types';

// Correção A6 (lado admin):
// - Criar cupom com código que já existe FALHA (antes sobrescrevia e zerava
//   usedCount, reabrindo cupom esgotado).
// - Renomear é transacional: copia o documento preservando usedCount,
//   createdAtTimestamp e expiresAt, migra a subcoleção `usages` (controle
//   "1 por cliente") e só então apaga o código antigo. Se o destino já
//   existir, nada é alterado.

const COLLECTION = 'coupons';
const MAX_USAGES_TO_MIGRATE = 200; // limite de escritas da transação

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
            type: (data.type || 'percent') as Coupon['type'],
            value: Number(data.value || 0),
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

  // Renomear: transação migrando documento + usages. O SDK web não lê query
  // dentro da transação, então os usages são pré-lidos e reconferidos um a
  // um dentro dela; se o cupom for usado no meio (usedCount muda), aborta.
  const sourceRef = doc(firestore, COLLECTION, prevCode);
  const [sourcePreSnap, usagesSnap] = await Promise.all([
    getDoc(sourceRef),
    getDocs(collection(firestore, COLLECTION, prevCode, 'usages')),
  ]);
  if (!sourcePreSnap.exists()) {
    throw new Error(`Cupom ${prevCode} não encontrado. Recarregue a lista e tente de novo.`);
  }
  if (usagesSnap.size > MAX_USAGES_TO_MIGRATE) {
    throw new Error(
      `Cupom com muitos usos (${usagesSnap.size}) para renomear com segurança. Crie um cupom novo em vez de renomear.`
    );
  }
  const preUsedCount = Math.max(0, Number(sourcePreSnap.data()?.usedCount || 0));
  const usageRefs = usagesSnap.docs.map((d) => d.ref);

  await runTransaction(firestore, async (tx) => {
    const [sourceSnap, targetSnap, ...usageSnaps] = await Promise.all([
      tx.get(sourceRef),
      tx.get(targetRef),
      ...usageRefs.map((ref) => tx.get(ref)),
    ]);
    if (!sourceSnap.exists()) {
      throw new Error(`Cupom ${prevCode} não encontrado. Recarregue a lista e tente de novo.`);
    }
    if (targetSnap.exists()) {
      throw new Error(`Já existe um cupom com o código ${code}. Escolha outro código para renomear.`);
    }
    const source = sourceSnap.data() || {};
    if (Math.max(0, Number(source.usedCount || 0)) !== preUsedCount) {
      throw new Error('O cupom foi usado durante a renomeação. Tente renomear novamente.');
    }
    const nextExpiresAt = expiresAt === undefined ? source.expiresAt : expiresAt;
    tx.set(targetRef, {
      ...editable,
      ...(minSubtotal !== undefined ? { minSubtotal } : {}),
      ...(maxUses !== undefined ? { maxUses } : {}),
      ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
      usedCount: preUsedCount,
      createdAtTimestamp: Number(source.createdAtTimestamp || 0) || Date.now(),
    });
    for (const usage of usageSnaps) {
      if (!usage.exists()) continue;
      tx.set(doc(firestore, COLLECTION, code, 'usages', usage.id), usage.data());
      tx.delete(usage.ref);
    }
    tx.delete(sourceRef);
  });
}

export async function toggleCouponActive(code: string, active: boolean): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await updateDoc(doc(db, COLLECTION, code), { active });
}

export async function deleteCoupon(code: string): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await deleteDoc(doc(db, COLLECTION, code));
}
