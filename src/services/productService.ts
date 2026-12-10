import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import { INITIAL_PRODUCTS } from '../data/mockProducts';
import type { Product } from '../types';

export type ProductInput = Omit<Product, 'id' | 'badge'> & { id?: string; badge?: string };

function toData(input: Omit<ProductInput, 'id'>) {
  const { badge, ...rest } = input;
  const data: Record<string, unknown> = { ...rest };
  if (badge) data.badge = badge; // o Firestore não aceita "undefined"
  return data;
}

export function subscribeProducts(
  onData: (products: Product[]) => void,
  onError: (error: Error) => void
): Unsubscribe {
  if (!db) {
    onData(INITIAL_PRODUCTS);
    return () => {};
  }
  return onSnapshot(
    collection(db, 'products'),
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Product, 'id'>) }));
      list.sort(
        (a, b) => (a.category ?? '').localeCompare(b.category ?? '', 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR')
      );
      onData(list);
    },
    onError
  );
}

export async function saveProduct(input: ProductInput): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  const { id, ...rest } = input;
  if (id) await setDoc(doc(db, 'products', id), toData(rest));
  else await addDoc(collection(db, 'products'), toData(rest));
}

export async function deleteProduct(id: string): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await deleteDoc(doc(db, 'products', id));
}

export async function seedProducts(): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  const batch = writeBatch(db);
  for (const { id, ...rest } of INITIAL_PRODUCTS) {
    batch.set(doc(db, 'products', id), toData(rest));
  }
  await batch.commit();
}
