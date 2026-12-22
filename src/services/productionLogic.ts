// Lógica pura da página de produção (prévia de débito, lista de compras,
// formatação). Espelha api/_production.js — o servidor é quem grava; aqui é
// só para mostrar a prévia antes de confirmar. Sem Firebase neste arquivo
// para os testes importarem direto.
import type {
  ProductionIngredient,
  ProductionRecipe,
  ShoppingListItem,
} from '../types';

export const round3 = (n: number): number => Math.round(Number(n) * 1000) / 1000;

export function formatQuantity(n: number): string {
  return round3(Number(n) || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}

// Aceita "1.000", "1,5", "1000" etc. (teclado brasileiro). Vazio = null.
export function parseQuantityBR(raw: string): number | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  // "1.000"/"12.500" = milhar; "1,5" = decimal; "1.5" = decimal.
  const normalized = text.includes(',')
    ? text.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(text)
      ? text.replace(/\./g, '')
      : text;
  const n = Number(normalized);
  return Number.isFinite(n) ? round3(n) : null;
}

export interface ProductionPreviewLine {
  ingredientId: string;
  ingredientName: string;
  unit: string;
  quantityPerUnit: number;
  debit: number;
  balanceBefore: number;
  balanceAfter: number;
  insufficient: boolean;
  missingIngredient: boolean;
}

export function previewProduction(
  recipe: ProductionRecipe | null | undefined,
  ingredients: ProductionIngredient[],
  quantity: number
): ProductionPreviewLine[] {
  if (!recipe?.items?.length || !Number.isFinite(quantity) || quantity <= 0) return [];
  const byId = new Map(ingredients.map((ing) => [ing.id, ing]));
  return recipe.items.map((item) => {
    const ingredient = byId.get(item.ingredientId);
    const debit = round3(item.quantityPerUnit * quantity);
    const balanceBefore = round3(ingredient?.quantity ?? 0);
    const balanceAfter = round3(balanceBefore - debit);
    return {
      ingredientId: item.ingredientId,
      ingredientName: ingredient?.name ?? 'Insumo removido',
      unit: ingredient?.unit ?? '',
      quantityPerUnit: item.quantityPerUnit,
      debit,
      balanceBefore,
      balanceAfter,
      insufficient: balanceAfter < 0,
      missingIngredient: !ingredient,
    };
  });
}

export function buildShoppingList(ingredients: ProductionIngredient[]): ShoppingListItem[] {
  return ingredients
    .map((ing) => {
      const quantity = round3(ing.quantity || 0);
      const min = ing.minQuantity === null || ing.minQuantity === undefined
        ? null
        : round3(ing.minQuantity || 0);
      const target = Math.max(min ?? 0, 0);
      if (quantity >= target && quantity >= 0) return null;
      return {
        ingredientId: ing.id,
        name: ing.name,
        unit: ing.unit,
        quantity,
        minQuantity: min,
        missing: round3(target - quantity),
      };
    })
    .filter((item): item is ShoppingListItem => item !== null)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function formatShoppingListText(list: ShoppingListItem[], date = new Date()): string {
  const day = date.toLocaleDateString('pt-BR');
  if (!list.length) {
    return `🛒 Lista de compras — Dindins Gourmet (${day})\n\nNada faltando no estoque de produção. ✅`;
  }
  const lines = list.map(
    (item) =>
      `• ${item.name}: comprar ${formatQuantity(item.missing)} ${item.unit} (tem ${formatQuantity(item.quantity)} ${item.unit}` +
      `${item.minQuantity !== null ? `, mínimo ${formatQuantity(item.minQuantity)} ${item.unit}` : ''})`
  );
  return `🛒 Lista de compras — Dindins Gourmet (${day})\n\n${lines.join('\n')}`;
}
