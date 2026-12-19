import type { Product } from './types';

export const OUT_OF_STOCK_MSG = 'Estoque zerado, favor aguardar reposição.';

export interface CartLine {
  productId: string;
  quantity: number;
}

export const isCombo = (p: Product): boolean => Array.isArray(p.components) && p.components.length > 0;

const stockOfSimple = (p?: Product): number =>
  p && typeof p.stock === 'number' && Number.isFinite(p.stock) ? p.stock : 0;

// Quantas unidades dá para vender agora. Combo = quantos combos os dindins que o compõem permitem.
export function unitsAvailable(product: Product, all: Product[]): number {
  if (!isCombo(product)) return stockOfSimple(product);
  let min = Infinity;
  for (const c of product.components ?? []) {
    const comp = all.find((p) => p.id === c.productId);
    if (!comp || !comp.available || isCombo(comp)) return 0;
    min = Math.min(min, Math.floor(stockOfSimple(comp) / Math.max(1, c.quantity)));
  }
  return Number.isFinite(min) ? min : 0;
}

// Texto "Inclui: 1x Maracujá, 1x Ninho com Nutella..." para o cartão do combo
export function comboIncludes(product: Product, all: Product[]): string {
  return (product.components ?? [])
    .map((c) => `${c.quantity}x ${all.find((p) => p.id === c.productId)?.name ?? 'item'}`)
    .join(', ');
}

// "Última 1 unidade" / "Últimas 3 unidades" (concordância)
export function lowStockLabel(stock: number): string {
  return stock === 1 ? 'Última 1 unidade' : `Últimas ${stock} unidades`;
}

export type CartCheck = { ok: true } | { ok: false; message: string };

// Confere o carrinho inteiro: combos viram os dindins que os compõem e tudo é somado
export function checkCart(lines: CartLine[], all: Product[]): CartCheck {
  const demand = new Map<string, number>();
  const firstUser = new Map<string, { name: string; combo: boolean; lines: number }>();

  for (const line of lines) {
    const product = all.find((p) => p.id === line.productId);
    if (!product || !product.available) return { ok: false, message: 'Um dos produtos não está mais disponível.' };
    const parts = isCombo(product)
      ? product.components ?? []
      : [{ productId: product.id, quantity: 1 }];
    for (const part of parts) {
      demand.set(part.productId, (demand.get(part.productId) ?? 0) + part.quantity * line.quantity);
      if (!firstUser.has(part.productId)) {
        firstUser.set(part.productId, { name: product.name, combo: isCombo(product), lines: line.quantity });
      }
    }
  }

  for (const [pid, need] of demand) {
    const comp = all.find((p) => p.id === pid);
    const who = firstUser.get(pid);
    const stock = stockOfSimple(comp);
    if (!comp || !comp.available || !who) {
      return { ok: false, message: 'Um dos dindins deste item não está mais disponível.' };
    }
    if (stock <= 0) {
      return {
        ok: false,
        message: who.combo
          ? `${who.name}: o item ${comp.name} do combo está esgotado. ${OUT_OF_STOCK_MSG}`
          : `${who.name}: ${OUT_OF_STOCK_MSG}`,
      };
    }
    if (stock < need) {
      return {
        ok: false,
        message: who.combo
          ? `${who.name}: precisa de ${need} un. de ${comp.name}, mas restam só ${stock}. Reduza a quantidade do combo ou desse sabor.`
          : `${who.name}: restam apenas ${stock} unidade(s) em estoque.`,
      };
    }
  }
  return { ok: true };
}
