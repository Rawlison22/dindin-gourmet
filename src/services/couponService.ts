import { collection, deleteDoc, deleteField, doc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import type { Coupon } from '../types';

const COLLECTION = 'coupons';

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
  const code = normalizeCouponCode(coupon.code);
  if (!code) throw new Error('Informe um código válido para o cupom.');
  const prevCode = options?.previousCode ? normalizeCouponCode(options.previousCode) : '';
  const isRename = Boolean(options?.isEdit && prevCode && prevCode !== code);

  const payload: Record<string, unknown> = {
    type: coupon.type,
    value: coupon.type === 'free_shipping' ? 0 : Math.max(0, Number(coupon.value) || 0),
    active: coupon.active,
    onePerCustomer: Boolean(coupon.onePerCustomer),
    ...(options?.isEdit && !isRename
      ? {}
      : {
          createdAtTimestamp: Date.now(),
          usedCount: options?.isEdit ? Math.max(0, Number(options.usedCount || 0)) : 0,
        }),
    minSubtotal:
      coupon.minSubtotal && coupon.minSubtotal > 0 ? coupon.minSubtotal : deleteField(),
    maxUses:
      coupon.maxUses && coupon.maxUses > 0 ? Math.floor(coupon.maxUses) : deleteField(),
  };
  if (coupon.expiresAt && coupon.expiresAt > 0) {
    payload.expiresAt = coupon.expiresAt;
  }

  await setDoc(doc(db, COLLECTION, code), payload, { merge: true });
  if (isRename) {
    await deleteDoc(doc(db, COLLECTION, prevCode));
  }
}

export async function toggleCouponActive(code: string, active: boolean): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await updateDoc(doc(db, COLLECTION, code), { active });
}

export async function deleteCoupon(code: string): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await deleteDoc(doc(db, COLLECTION, code));
}
