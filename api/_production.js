// Estoque de PRODUÇÃO (insumos) — núcleo testável, sem HTTP.
//
// Coleções (só admin; o cliente nunca lê/escreve direto — tudo passa por
// /api/production com verifyAdmin, e as firestore.rules também restringem):
//   production_ingredients/{id}  { name, unit: 'ml'|'g'|'un', quantity,
//                                  minQuantity (número|null), createdAt, updatedAt }
//   production_recipes/{productId} { productId, productName,
//                                  items: [{ ingredientId, quantityPerUnit }], updatedAt }
//   production_movements/{id}    histórico (produção/compra/ajuste)
//
// Entrada de produção é UMA transação: soma no estoque do produto, debita
// os insumos da receita e grava o histórico — ou nada acontece. Saldo de
// insumo PODE ficar negativo (a produção real já aconteceu; travar só
// esconderia a falta) e o negativo aparece como "faltando" na lista de
// compras. Produto sem receita: entra no estoque sem debitar, com aviso
// gravado no histórico (noRecipe).

export class ProductionError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code;
  }
}

export const INGREDIENT_UNITS = ['ml', 'g', 'un'];
const MAX_QUANTITY = 100000000;
const MAX_PRODUCTION_QTY = 100000;

const round3 = (n) => Math.round(Number(n) * 1000) / 1000;

function cleanName(v) {
  return typeof v === 'string' ? v.trim().slice(0, 80) : '';
}

function validQuantity(v, { allowZero = true, allowNegative = false } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_QUANTITY) return null;
  if (!allowNegative && n < 0) return null;
  if (!allowZero && n === 0) return null;
  return round3(n);
}

const isComboProduct = (p) => Array.isArray(p?.components) && p.components.length > 0;

// ---------- validação / cálculo puro (testável sem Firestore) ----------

export function validateIngredientInput(input = {}) {
  const name = cleanName(input.name);
  if (!name) throw new ProductionError('Informe o nome do insumo.');
  if (!INGREDIENT_UNITS.includes(input.unit)) {
    throw new ProductionError('Unidade inválida: use ml, g ou un.');
  }
  let minQuantity = null;
  if (input.minQuantity !== null && input.minQuantity !== undefined && input.minQuantity !== '') {
    minQuantity = validQuantity(input.minQuantity);
    if (minQuantity === null) {
      throw new ProductionError('Estoque mínimo inválido: informe um número maior ou igual a zero, ou deixe vazio.');
    }
  }
  return { name, unit: input.unit, minQuantity };
}

export function validateRecipeItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ProductionError('A receita precisa de pelo menos um insumo.');
  }
  if (items.length > 50) throw new ProductionError('Receita com insumos demais (máximo 50).');
  const seen = new Set();
  return items.map((item) => {
    const ingredientId = typeof item?.ingredientId === 'string' ? item.ingredientId.trim() : '';
    if (!ingredientId || ingredientId.length > 100) {
      throw new ProductionError('Insumo da receita inválido.');
    }
    if (seen.has(ingredientId)) {
      throw new ProductionError('O mesmo insumo aparece duas vezes na receita. Junte as quantidades numa linha só.');
    }
    seen.add(ingredientId);
    const quantityPerUnit = validQuantity(item?.quantityPerUnit, { allowZero: false });
    if (quantityPerUnit === null || quantityPerUnit <= 0) {
      throw new ProductionError('Quantidade por dindin inválida: informe um número maior que zero em cada insumo da receita.');
    }
    return { ingredientId, quantityPerUnit };
  });
}

// Prévia/débito: receita × quantidade produzida, com saldo antes/depois.
export function computeDebits(recipe, ingredientsById, quantity) {
  const qty = Number(quantity);
  if (!recipe || !Array.isArray(recipe.items) || recipe.items.length === 0) return [];
  return recipe.items.map((item) => {
    const ingredient = ingredientsById?.[item.ingredientId];
    if (!ingredient) {
      throw new ProductionError(
        'A receita usa um insumo que não existe mais. Abra a receita do sabor e corrija antes de dar entrada.',
        'recipe_ingredient_missing'
      );
    }
    const debit = round3(Number(item.quantityPerUnit) * qty);
    const balanceBefore = round3(Number(ingredient.quantity) || 0);
    const balanceAfter = round3(balanceBefore - debit);
    return {
      ingredientId: item.ingredientId,
      ingredientName: ingredient.name,
      unit: ingredient.unit,
      quantityPerUnit: Number(item.quantityPerUnit),
      quantity: debit,
      balanceBefore,
      balanceAfter,
      insufficient: balanceAfter < 0,
    };
  });
}

// Lista de compras: abaixo do mínimo OU negativo. `missing` é quanto falta
// para voltar ao mínimo (ou zerar o negativo, se não houver mínimo).
export function buildShoppingList(ingredients) {
  return (ingredients || [])
    .map((ing) => {
      const quantity = round3(Number(ing.quantity) || 0);
      const min =
        ing.minQuantity === null || ing.minQuantity === undefined
          ? null
          : round3(Number(ing.minQuantity) || 0);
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
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function formatQuantity(n) {
  const v = round3(Number(n) || 0);
  return v.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}

export function formatShoppingListText(list, date = new Date()) {
  const day = date.toLocaleDateString('pt-BR');
  if (!list?.length) return `🛒 Lista de compras — Dindins Gourmet (${day})\n\nNada faltando no estoque de produção. ✅`;
  const lines = list.map(
    (item) =>
      `• ${item.name}: comprar ${formatQuantity(item.missing)} ${item.unit} (tem ${formatQuantity(item.quantity)} ${item.unit}` +
      `${item.minQuantity !== null ? `, mínimo ${formatQuantity(item.minQuantity)} ${item.unit}` : ''})`
  );
  return `🛒 Lista de compras — Dindins Gourmet (${day})\n\n${lines.join('\n')}`;
}

// ---------- leitura de estado ----------

const docData = (snap) => ({ ...snap.data(), id: snap.id });

export async function getProductionState(db, { movementsLimit = 100 } = {}) {
  const [ingredientsSnap, recipesSnap, movementsSnap, productsSnap] = await Promise.all([
    db.collection('production_ingredients').get(),
    db.collection('production_recipes').get(),
    db.collection('production_movements').orderBy('createdAt', 'desc').limit(movementsLimit).get(),
    db.collection('products').get(),
  ]);
  const ingredients = ingredientsSnap.docs
    .map(docData)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const recipes = recipesSnap.docs.map(docData);
  const movements = movementsSnap.docs.map(docData);
  const products = productsSnap.docs
    .map((snap) => {
      const d = snap.data() || {};
      return {
        id: snap.id,
        name: d.name || snap.id,
        stock: Number.isInteger(d.stock) ? d.stock : 0,
        available: d.available !== false,
        isCombo: isComboProduct(d),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return { ingredients, recipes, movements, products, shoppingList: buildShoppingList(ingredients) };
}

// ---------- insumos ----------

export async function saveIngredient(db, input = {}, { now = Date.now() } = {}) {
  const data = validateIngredientInput(input);
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : null;
  if (id) {
    // Edição muda nome/unidade/mínimo. A quantidade só muda por compra ou
    // ajuste (com histórico) — nunca em silêncio pela edição do cadastro.
    const ref = db.collection('production_ingredients').doc(id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new ProductionError('Insumo não encontrado.', 'not_found');
      const current = snap.data() || {};
      if (data.unit !== current.unit) {
        const recipesSnap = await tx.get(db.collection('production_recipes'));
        const used = recipesSnap.docs.some((doc) =>
          (doc.data()?.items || []).some((item) => item.ingredientId === id)
        );
        if (used) {
          throw new ProductionError(
            'Este insumo já está em receita de algum sabor; trocar a unidade quebraria as quantidades. Ajuste as receitas antes ou cadastre um insumo novo.'
          );
        }
      }
      tx.set(ref, { ...data, updatedAt: now }, { merge: true });
      return { ingredient: { ...current, ...data, id, updatedAt: now } };
    });
  }
  const quantity = validQuantity(input.quantity ?? 0, { allowNegative: true });
  if (quantity === null) {
    throw new ProductionError('Quantidade atual inválida: informe um número (pode ser zero).');
  }
  const ref = db.collection('production_ingredients').doc();
  const ingredient = { ...data, quantity, createdAt: now, updatedAt: now };
  await ref.set(ingredient);
  return { ingredient: { ...ingredient, id: ref.id } };
}

export async function deleteIngredient(db, ingredientId) {
  const id = typeof ingredientId === 'string' ? ingredientId.trim() : '';
  if (!id) throw new ProductionError('Insumo inválido.');
  const ref = db.collection('production_ingredients').doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new ProductionError('Insumo não encontrado.', 'not_found');
    const recipesSnap = await tx.get(db.collection('production_recipes'));
    const usedIn = recipesSnap.docs
      .filter((doc) => (doc.data()?.items || []).some((item) => item.ingredientId === id))
      .map((doc) => doc.data()?.productName || doc.id);
    if (usedIn.length) {
      throw new ProductionError(
        `Este insumo está na receita de: ${usedIn.join(', ')}. Tire ele dessas receitas antes de excluir.`
      );
    }
    tx.delete(ref);
    return { deleted: true };
  });
}

// Entrada de compra: soma quantidade ao insumo, com histórico.
export async function registerPurchase(db, input = {}, { now = Date.now() } = {}) {
  const id = typeof input.ingredientId === 'string' ? input.ingredientId.trim() : '';
  const quantity = validQuantity(input.quantity, { allowZero: false });
  if (!id) throw new ProductionError('Escolha o insumo da compra.');
  if (quantity === null || quantity <= 0) {
    throw new ProductionError('Quantidade da compra inválida: informe um número maior que zero, na unidade do insumo.');
  }
  const note = cleanName(input.note);
  const ref = db.collection('production_ingredients').doc(id);
  const movementRef = db.collection('production_movements').doc();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new ProductionError('Insumo não encontrado.', 'not_found');
    const current = snap.data() || {};
    const balanceAfter = round3((Number(current.quantity) || 0) + quantity);
    tx.set(ref, { quantity: balanceAfter, updatedAt: now }, { merge: true });
    tx.set(movementRef, {
      type: 'purchase',
      createdAt: now,
      ingredientId: id,
      ingredientName: current.name,
      unit: current.unit,
      delta: quantity,
      balanceAfter,
      ...(note ? { note } : {}),
    });
    return { ingredient: { ...current, id, quantity: balanceAfter }, movementId: movementRef.id };
  });
}

// Ajuste manual: define a quantidade atual (contagem real), com histórico.
export async function registerAdjustment(db, input = {}, { now = Date.now() } = {}) {
  const id = typeof input.ingredientId === 'string' ? input.ingredientId.trim() : '';
  const quantity = validQuantity(input.quantity, { allowNegative: true });
  if (!id) throw new ProductionError('Escolha o insumo do ajuste.');
  if (quantity === null) {
    throw new ProductionError('Quantidade do ajuste inválida: informe a quantidade atual contada.');
  }
  const note = cleanName(input.note);
  const ref = db.collection('production_ingredients').doc(id);
  const movementRef = db.collection('production_movements').doc();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new ProductionError('Insumo não encontrado.', 'not_found');
    const current = snap.data() || {};
    const before = round3(Number(current.quantity) || 0);
    tx.set(ref, { quantity, updatedAt: now }, { merge: true });
    tx.set(movementRef, {
      type: 'adjustment',
      createdAt: now,
      ingredientId: id,
      ingredientName: current.name,
      unit: current.unit,
      delta: round3(quantity - before),
      balanceAfter: quantity,
      ...(note ? { note } : {}),
    });
    return { ingredient: { ...current, id, quantity }, movementId: movementRef.id };
  });
}

// ---------- receitas ----------

export async function saveRecipe(db, input = {}, { now = Date.now() } = {}) {
  const productId = typeof input.productId === 'string' ? input.productId.trim() : '';
  if (!productId) throw new ProductionError('Escolha o sabor da receita.');
  const items = validateRecipeItems(input.items);
  const productRef = db.collection('products').doc(productId);
  const recipeRef = db.collection('production_recipes').doc(productId);
  return db.runTransaction(async (tx) => {
    const productSnap = await tx.get(productRef);
    if (!productSnap.exists) throw new ProductionError('Produto não encontrado.', 'not_found');
    const product = productSnap.data() || {};
    if (isComboProduct(product)) {
      throw new ProductionError('Combo não tem receita própria: ele é montado dos sabores. Cadastre a receita de cada sabor.');
    }
    for (const item of items) {
      const ingSnap = await tx.get(db.collection('production_ingredients').doc(item.ingredientId));
      if (!ingSnap.exists) {
        throw new ProductionError('Um insumo da receita não existe mais. Recarregue a página e tente de novo.', 'not_found');
      }
    }
    const recipe = { productId, productName: product.name || productId, items, updatedAt: now };
    tx.set(recipeRef, recipe);
    return { recipe: { ...recipe, id: productId } };
  });
}

export async function deleteRecipe(db, productId) {
  const id = typeof productId === 'string' ? productId.trim() : '';
  if (!id) throw new ProductionError('Sabor inválido.');
  await db.collection('production_recipes').doc(id).delete();
  return { deleted: true };
}

// ---------- entrada de produção (atômica) ----------

export async function registerProduction(db, input = {}, { now = Date.now() } = {}) {
  const productId = typeof input.productId === 'string' ? input.productId.trim() : '';
  const quantity = Number(input.quantity);
  if (!productId) throw new ProductionError('Escolha o sabor produzido.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PRODUCTION_QTY) {
    throw new ProductionError('Quantidade produzida inválida: informe um número inteiro maior que zero.');
  }
  // Idempotência: duplo clique/retry com a mesma chave não entra duas vezes.
  const key =
    typeof input.idempotencyKey === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(input.idempotencyKey)
      ? input.idempotencyKey
      : null;
  const productRef = db.collection('products').doc(productId);
  const recipeRef = db.collection('production_recipes').doc(productId);
  const movementRef = key
    ? db.collection('production_movements').doc(`prod_${key}`)
    : db.collection('production_movements').doc();

  return db.runTransaction(async (tx) => {
    if (key) {
      const existing = await tx.get(movementRef);
      if (existing.exists) return { already: true, movement: docData(existing) };
    }
    const productSnap = await tx.get(productRef);
    if (!productSnap.exists) throw new ProductionError('Produto não encontrado.', 'not_found');
    const product = productSnap.data() || {};
    if (isComboProduct(product)) {
      throw new ProductionError('Combo não entra em produção: dê entrada nos sabores que montam o combo.');
    }
    const recipeSnap = await tx.get(recipeRef);
    const recipe = recipeSnap.exists ? recipeSnap.data() : null;
    const hasRecipe = Boolean(recipe?.items?.length);

    const ingredientsById = {};
    const ingredientRefs = {};
    if (hasRecipe) {
      for (const item of recipe.items) {
        const ref = db.collection('production_ingredients').doc(item.ingredientId);
        ingredientRefs[item.ingredientId] = ref;
        const snap = await tx.get(ref);
        if (snap.exists) ingredientsById[item.ingredientId] = { ...snap.data(), id: snap.id };
      }
    }
    // Lança erro claro (e nada muda) se a receita aponta para insumo sumido.
    const debits = hasRecipe ? computeDebits(recipe, ingredientsById, quantity) : [];

    const stockBefore = Number.isInteger(product.stock) ? product.stock : 0;
    const stockAfter = stockBefore + quantity;
    tx.set(productRef, { stock: stockAfter }, { merge: true });
    for (const debit of debits) {
      tx.set(
        ingredientRefs[debit.ingredientId],
        { quantity: debit.balanceAfter, updatedAt: now },
        { merge: true }
      );
    }
    const movement = {
      type: 'production',
      createdAt: now,
      productId,
      productName: product.name || productId,
      quantity,
      stockAfter,
      noRecipe: !hasRecipe,
      debits: debits.map(({ ingredientId, ingredientName, unit, quantity: q, balanceAfter }) => ({
        ingredientId,
        ingredientName,
        unit,
        quantity: q,
        balanceAfter,
      })),
    };
    tx.set(movementRef, movement);
    return {
      already: false,
      movement: { ...movement, id: movementRef.id },
      product: { id: productId, name: movement.productName, stock: stockAfter },
      debits,
      noRecipe: !hasRecipe,
      insufficient: debits.filter((d) => d.insufficient),
    };
  });
}

// Handler HTTP (chamado por api/stock-logs.js via rewrite /api/production).
// Não é um arquivo de função próprio porque o plano da Vercel aceita no
// máximo 12 funções e a loja já usa as 12 — a 13ª quebra o deploy.
// verifyAdmin/rate-limit são injetados por quem chama (api/_lib.js).
const PRODUCTION_ACTIONS = {
  saveIngredient: (db, body) => saveIngredient(db, body),
  deleteIngredient: (db, body) => deleteIngredient(db, body.ingredientId),
  purchase: (db, body) => registerPurchase(db, body),
  adjustment: (db, body) => registerAdjustment(db, body),
  saveRecipe: (db, body) => saveRecipe(db, body),
  deleteRecipe: (db, body) => deleteRecipe(db, body.productId),
  production: (db, body) => registerProduction(db, body),
};

export async function handleProductionRequest(req, res, { db, readBody }) {
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, ...(await getProductionState(db)) });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }
  const body = readBody(req);
  const run = PRODUCTION_ACTIONS[body.action];
  if (!run) return res.status(400).json({ error: 'Ação inválida.' });
  const result = await run(db, body);
  return res.status(200).json({ ok: true, ...result });
}
