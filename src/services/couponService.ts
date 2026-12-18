import { collection, deleteDoc, doc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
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

export async function saveCoupon(coupon: Omit<Coupon, 'usedCount' | 'createdAtTimestamp'>): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  const code = normalizeCouponCode(coupon.code);
  if (!code) throw new Error('Informe um código válido para o cupom.');
  const payload: Record<string, unknown> = {
    type: coupon.type,
    value: coupon.type === 'free_shipping' ? 0 : Math.max(0, Number(coupon.value) || 0),
    active: coupon.active,
    createdAtTimestamp: Date.now(),
    usedCount: 0,
  };
  if (coupon.minSubtotal && coupon.minSubtotal > 0) payload.minSubtotal = coupon.minSubtotal;
  if (coupon.maxUses && coupon.maxUses > 0) payload.maxUses = Math.floor(coupon.maxUses);
  if (coupon.expiresAt && coupon.expiresAt > 0) payload.expiresAt = coupon.expiresAt;
  await setDoc(doc(db, COLLECTION, code), payload, { merge: true });
}

export async function toggleCouponActive(code: string, active: boolean): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await updateDoc(doc(db, COLLECTION, code), { active });
}

export async function deleteCoupon(code: string): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await deleteDoc(doc(db, COLLECTION, code));
}
