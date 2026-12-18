import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  increment,
  onSnapshot,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import { INITIAL_PRODUCTS } from '../data/mockProducts';
import type { Product, ProductComponent } from '../types';

export type ProductInput = Omit<Product, 'id' | 'badge' | 'stock'> & {
  id?: string;
  badge?: string;
  costPrice?: number;
  stock: number;
  components?: ProductComponent[];
  previousStock?: number; // estoque que o admin via ao abrir o formulário (para ajustar sem sobrescrever vendas)
};

function toData(input: Omit<ProductInput, 'id' | 'previousStock'>) {
  const { badge, costPrice, ...rest } = input;
  const data: Record<string, unknown> = { ...rest };
  if (badge) data.badge = badge; // o Firestore não aceita "undefined"
  if (typeof costPrice === 'number' && Number.isFinite(costPrice) && costPrice >= 0) {
    data.costPrice = costPrice;
  }
  if (!input.components?.length) delete data.components;
  if (!input.media?.length) delete data.media;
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
  const { id, previousStock, ...rest } = input;
  if (!id) {
    await addDoc(collection(db, 'products'), toData(rest));
    return;
  }
  // produto existente: o estoque é ajustado pela DIFERENÇA, assim uma venda que aconteceu
  // enquanto o formulário estava aberto não é apagada
  const { stock, badge, costPrice, components, media, ...fields } = rest;
  const delta = stock - (previousStock ?? stock);
  await updateDoc(doc(db, 'products', id), {
    ...fields,
    badge: badge ? badge : deleteField(),
    costPrice:
      typeof costPrice === 'number' && Number.isFinite(costPrice) && costPrice >= 0
        ? costPrice
        : deleteField(),
    components: components?.length ? components : deleteField(),
    media: media?.length ? media : deleteField(),
    stock: increment(delta),
  });
}

// Entrada/saída manual de estoque (botões + e − do painel)
export async function adjustStock(id: string, delta: number): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await updateDoc(doc(db, 'products', id), { stock: increment(delta) });
}

export async function deleteProduct(id: string): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await deleteDoc(doc(db, 'products', id));
}

export async function seedProducts(): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  const batch = writeBatch(db);
  for (const { id, ...rest } of INITIAL_PRODUCTS) {
    batch.set(doc(db, 'products', id), toData({ ...rest, stock: rest.stock ?? 0 }));
  }
  await batch.commit();
}
