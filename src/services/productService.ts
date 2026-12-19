import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  increment,
  onSnapshot,
  setDoc,
  updateDoc,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import { INITIAL_PRODUCTS } from '../data/mockProducts';
import type { Product, ProductComponent } from '../types';
import { normalizeProducts } from '../normalize';

// Correção A7: o custo (costPrice) NÃO fica mais no documento público do
// produto (leitura pública no Firestore expunha custo/margem a qualquer um).
// Ele vai para a coleção privada `product_costs` (só admin lê/escreve nas
// regras — ver firestore.rules; as regras precisam ser PUBLICADAS no Firebase).
//
// Compatibilidade durante a transição:
// - Leitura pública: costPrice legado que ainda estiver no documento é
//   removido do objeto entregue ao app (não vaza para a vitrine).
// - Escrita: tenta gravar em product_costs e apagar o campo legado do
//   produto. Se product_costs ainda não estiver liberada nas regras
//   publicadas, cai para o comportamento antigo (costPrice no produto) para
//   não perder o dado — nesse caso o vazamento continua até publicar as
//   regras e editar o produto de novo.
// - O painel admin lê os custos via subscribeProductCosts (só funciona
//   logado como admin; sem permissão, retorna vazio).

const COSTS_COLLECTION = 'product_costs';

export type ProductInput = Omit<Product, 'id' | 'badge' | 'stock' | 'costPrice'> & {
  id?: string;
  badge?: string;
  // undefined = manter o custo atual (e migrar o legado); null = limpar
  costPrice?: number | null;
  stock: number;
  components?: ProductComponent[];
  previousStock?: number; // estoque que o admin via ao abrir o formulário (para ajustar sem sobrescrever vendas)
};

function validCost(costPrice: unknown): costPrice is number {
  return typeof costPrice === 'number' && Number.isFinite(costPrice) && costPrice >= 0;
}

// Documento público do produto: nunca inclui costPrice.
function toPublicData(input: Omit<ProductInput, 'id' | 'previousStock'>) {
  const { badge, costPrice: _costPrice, ...rest } = input;
  const data: Record<string, unknown> = { ...rest };
  if (badge) data.badge = badge; // o Firestore não aceita "undefined"
  if (!input.components?.length) delete data.components;
  if (!input.media?.length) delete data.media;
  return data;
}

// Grava/remove o custo na coleção privada. Retorna false se não conseguiu
// (ex.: regras novas ainda não publicadas) para o chamador usar o fallback.
async function writeCost(productId: string, costPrice: number | null): Promise<boolean> {
  if (!db) return false;
  try {
    if (validCost(costPrice)) {
      await setDoc(doc(db, COSTS_COLLECTION, productId), {
        costPrice,
        updatedAt: Date.now(),
      });
    } else {
      await deleteDoc(doc(db, COSTS_COLLECTION, productId));
    }
    return true;
  } catch {
    return false;
  }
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
      const rawList = snap.docs.map((d) => {
        const { costPrice: _legacyCost, ...rest } = (d.data() || {}) as Record<string, unknown>;
        return { id: d.id, ...rest };
      });
      // Produto malformado é descartado/normalizado, não apaga a loja (N1).
      const list = normalizeProducts(rawList);
      list.sort(
        (a, b) => (a.category ?? '').localeCompare(b.category ?? '', 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR')
      );
      onData(list);
    },
    onError
  );
}

// Custos por produto — somente admin (regras). Sem permissão, entrega {}.
export function subscribeProductCosts(
  onData: (costs: Record<string, number>) => void,
  onError?: () => void
): Unsubscribe {
  if (!db) {
    onData({});
    return () => {};
  }
  return onSnapshot(
    collection(db, COSTS_COLLECTION),
    (snap) => {
      const costs: Record<string, number> = {};
      for (const d of snap.docs) {
        const value = d.data()?.costPrice;
        if (validCost(value)) costs[d.id] = value;
      }
      onData(costs);
    },
    () => {
      onData({});
      onError?.();
    }
  );
}

export async function saveProduct(input: ProductInput): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  const { id, previousStock, ...rest } = input;
  if (!id) {
    const ref = await addDoc(collection(db, 'products'), toPublicData(rest));
    const costSaved = await writeCost(ref.id, rest.costPrice ?? null);
    if (!costSaved && validCost(rest.costPrice)) {
      // Fallback transitório (regras novas não publicadas): não perde o custo
      await updateDoc(ref, { costPrice: rest.costPrice }).catch(() => {});
    }
    return;
  }
  // produto existente: o estoque é ajustado pela DIFERENÇA, assim uma venda que aconteceu
  // enquanto o formulário estava aberto não é apagada
  const { stock, badge, costPrice, components, media, ...fields } = rest;
  const delta = stock - (previousStock ?? stock);
  // undefined = manter o custo atual: lê o privado e o legado para migrar sem
  // perder dado (ex.: formulário aberto antes de os custos carregarem).
  let effectiveCost: number | null = costPrice ?? null;
  if (costPrice === undefined) {
    const [productSnap, costSnap] = await Promise.all([
      getDoc(doc(db, 'products', id)).catch(() => null),
      getDoc(doc(db, COSTS_COLLECTION, id)).catch(() => null),
    ]);
    const privateCost = costSnap?.exists() ? costSnap.data()?.costPrice : undefined;
    const legacyCost = productSnap?.exists() ? productSnap.data()?.costPrice : undefined;
    effectiveCost = validCost(privateCost)
      ? privateCost
      : validCost(legacyCost)
        ? legacyCost
        : null;
  }
  // Custo primeiro na coleção privada; só apaga o campo legado do documento
  // público depois que a gravação privada deu certo.
  const costSaved = await writeCost(id, effectiveCost);
  await updateDoc(doc(db, 'products', id), {
    ...fields,
    badge: badge ? badge : deleteField(),
    costPrice: costSaved
      ? deleteField()
      : validCost(effectiveCost)
        ? effectiveCost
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
  await deleteDoc(doc(db, COSTS_COLLECTION, id)).catch(() => {});
}

export async function seedProducts(): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  // N9: importar nunca sobrescreve cardápio existente nem roda se a leitura
  // falhou — só importa com a coleção comprovadamente vazia.
  let existing;
  try {
    existing = await getDocs(collection(db, 'products'));
  } catch {
    throw new Error('Não foi possível ler o cardápio atual; importação cancelada para não sobrescrever nada.');
  }
  if (!existing.empty) {
    throw new Error('Já existem produtos no cardápio; a importação inicial foi cancelada para não sobrescrever preço/estoque.');
  }
  if (INITIAL_PRODUCTS.length === 0) {
    throw new Error('Cardápio inicial vazio; nada foi importado.');
  }
  const batch = writeBatch(db);
  for (const { id, ...rest } of INITIAL_PRODUCTS) {
    batch.set(doc(db, 'products', id), toPublicData({ ...rest, stock: rest.stock ?? 0 }));
    if (validCost(rest.costPrice)) {
      batch.set(doc(db, COSTS_COLLECTION, id), {
        costPrice: rest.costPrice,
        updatedAt: Date.now(),
      });
    }
  }
  await batch.commit();
}
