// Estoque de produção (2026-12-21): insumos, receitas por sabor, entrada de
// produção com débito automático e lista de compras. Cobre o núcleo do
// servidor (api/_production.js) com Firestore falso transacional, a lógica
// pura do front (prévia/lista) e a fiação (produção como seção do admin,
// /producao redirecionando para /admin, endpoint só admin).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  ProductionError,
  buildShoppingList as buildShoppingListServer,
  computeDebits,
  deleteIngredient,
  formatShoppingListText as formatShoppingListTextServer,
  getProductionState,
  registerAdjustment,
  registerProduction,
  registerPurchase,
  saveIngredient,
  saveRecipe,
} from '../api/_production.js';
import {
  buildShoppingList,
  formatShoppingListText,
  parseQuantityBR,
  previewProduction,
} from '../src/services/productionLogic.ts';

// ---------- Firestore falso transacional (rollback em erro) ----------
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

class FakeDocRef {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split('/').at(-1);
  }
  async get() {
    return this.db.snapshot(this);
  }
  async set(data, opts) {
    this.db.write(this.path, data, opts);
  }
  async delete() {
    this.db.store.delete(this.path);
  }
}

class FakeCollection {
  constructor(db, path, order = null, limitN = null) {
    this.db = db;
    this.path = path;
    this.order = order;
    this.limitN = limitN;
  }
  doc(id) {
    return new FakeDocRef(this.db, `${this.path}/${id || `auto-${++this.db.seq}`}`);
  }
  orderBy(field, dir = 'asc') {
    return new FakeCollection(this.db, this.path, { field, dir }, this.limitN);
  }
  limit(n) {
    return new FakeCollection(this.db, this.path, this.order, n);
  }
  async get() {
    const prefix = `${this.path}/`;
    let docs = [...this.db.store.entries()]
      .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
      .map(([path, data]) => ({ path, data }));
    if (this.order) {
      const { field, dir } = this.order;
      docs.sort((a, b) => (a.data[field] - b.data[field]) * (dir === 'desc' ? -1 : 1));
    }
    if (this.limitN != null) docs = docs.slice(0, this.limitN);
    const snaps = docs.map(({ path }) => this.db.snapshot(new FakeDocRef(this.db, path)));
    return { docs: snaps, size: snaps.length, empty: snaps.length === 0 };
  }
}

class FakeDb {
  constructor(seed = {}) {
    this.store = new Map(Object.entries(clone(seed)));
    this.seq = 0;
  }
  collection(name) {
    return new FakeCollection(this, name);
  }
  snapshot(ref) {
    const data = this.store.get(ref.path);
    return {
      id: ref.id,
      exists: data !== undefined,
      data: () => clone(data),
    };
  }
  write(path, data, opts) {
    if (opts?.merge && this.store.has(path)) {
      this.store.set(path, { ...this.store.get(path), ...clone(data) });
    } else {
      this.store.set(path, clone(data));
    }
  }
  // Transação com rollback: se a função lança, NADA do que ela escreveu fica.
  async runTransaction(fn) {
    const backup = new Map([...this.store.entries()].map(([k, v]) => [k, clone(v)]));
    const tx = {
      get: (refOrQuery) => refOrQuery.get(),
      set: (ref, data, opts) => this.write(ref.path, data, opts),
      delete: (ref) => this.store.delete(ref.path),
    };
    try {
      return await fn(tx);
    } catch (err) {
      this.store = backup;
      throw err;
    }
  }
  get(path) {
    return clone(this.store.get(path));
  }
}

function seedDb() {
  return new FakeDb({
    'products/maracuja': { name: 'Mousse de Maracujá', price: 3.5, stock: 0, available: true },
    'products/manga': { name: 'Manga', price: 3, stock: 7, available: true },
    'products/combo': {
      name: 'Combo A Culpa é do Ninho',
      price: 9,
      available: true,
      components: [{ productId: 'manga', quantity: 1 }],
    },
  });
}

async function seedIngredientsAndRecipe(db) {
  const leite = (await saveIngredient(db, { name: 'Leite', unit: 'ml', quantity: 2000, minQuantity: 1000 })).ingredient;
  const condensado = (await saveIngredient(db, { name: 'Leite condensado', unit: 'g', quantity: 395 })).ingredient;
  const maracuja = (await saveIngredient(db, { name: 'Maracujá', unit: 'un', quantity: 3, minQuantity: 5 })).ingredient;
  await saveRecipe(db, {
    productId: 'maracuja',
    items: [
      { ingredientId: leite.id, quantityPerUnit: 60 },
      { ingredientId: condensado.id, quantityPerUnit: 25 },
      { ingredientId: maracuja.id, quantityPerUnit: 0.5 },
    ],
  });
  return { leite, condensado, maracuja };
}

// ---------- débito por receita × quantidade ----------

test('entrada de produção soma no sabor e debita insumos receita × quantidade', async () => {
  const db = seedDb();
  const { leite, condensado, maracuja } = await seedIngredientsAndRecipe(db);
  const result = await registerProduction(db, { productId: 'maracuja', quantity: 10 });
  assert.equal(result.noRecipe, false);
  assert.equal(db.get('products/maracuja').stock, 10);
  assert.equal(db.get(`production_ingredients/${leite.id}`).quantity, 1400); // 2000 - 60*10
  assert.equal(db.get(`production_ingredients/${condensado.id}`).quantity, 145); // 395 - 25*10
  assert.equal(db.get(`production_ingredients/${maracuja.id}`).quantity, -2); // 3 - 0,5*10
  assert.deepEqual(result.insufficient.map((d) => d.ingredientName), ['Maracujá']);
  const state = await getProductionState(db);
  const movement = state.movements.find((m) => m.type === 'production');
  assert.equal(movement.quantity, 10);
  assert.equal(movement.debits.length, 3);
});

test('computeDebits e prévia do front concordam (mesma conta)', async () => {
  const db = seedDb();
  const { leite } = await seedIngredientsAndRecipe(db);
  const state = await getProductionState(db);
  const recipe = state.recipes.find((r) => r.productId === 'maracuja');
  const byId = Object.fromEntries(state.ingredients.map((i) => [i.id, i]));
  const server = computeDebits(recipe, byId, 4);
  const preview = previewProduction(recipe, state.ingredients, 4);
  assert.equal(server.find((d) => d.ingredientId === leite.id).quantity, 240);
  assert.equal(preview.find((d) => d.ingredientId === leite.id).debit, 240);
  assert.equal(preview.find((d) => d.ingredientId === leite.id).balanceAfter, 1760);
});

test('saldo negativo é permitido, visível e entra na lista de compras', async () => {
  const db = seedDb();
  await seedIngredientsAndRecipe(db);
  await registerProduction(db, { productId: 'maracuja', quantity: 10 });
  const state = await getProductionState(db);
  const list = buildShoppingList(state.ingredients);
  // Maracujá: tem -2, mínimo 5 -> comprar 7. Leite 1400 >= mínimo 1000: fora.
  assert.deepEqual(list.map((i) => [i.name, i.missing]), [['Maracujá', 7]]);
  assert.deepEqual(buildShoppingListServer(state.ingredients), list);
  const text = formatShoppingListText(list, new Date('2026-12-22T12:00:00'));
  assert.match(text, /Maracujá: comprar 7 un/);
  assert.equal(formatShoppingListTextServer(list, new Date('2026-12-22T12:00:00')), text);
});

test('lista de compras: abaixo do mínimo entra, ok fica fora, sem mínimo negativo entra', () => {
  const list = buildShoppingList([
    { id: 'a', name: 'Leite', unit: 'ml', quantity: 500, minQuantity: 1000 },
    { id: 'b', name: 'Açúcar', unit: 'g', quantity: 2000, minQuantity: 1000 },
    { id: 'c', name: 'Saquinho', unit: 'un', quantity: -3, minQuantity: null },
    { id: 'd', name: 'Tang', unit: 'un', quantity: 0, minQuantity: null },
  ]);
  assert.deepEqual(
    list.map((i) => [i.name, i.missing]),
    [['Leite', 500], ['Saquinho', 3]]
  );
});

// ---------- sem receita / combo / validações ----------

test('entrada sem receita soma no estoque, não debita e avisa (noRecipe)', async () => {
  const db = seedDb();
  const leite = (await saveIngredient(db, { name: 'Leite', unit: 'ml', quantity: 2000 })).ingredient;
  const result = await registerProduction(db, { productId: 'manga', quantity: 5 });
  assert.equal(result.noRecipe, true);
  assert.deepEqual(result.debits, []);
  assert.equal(db.get('products/manga').stock, 12);
  assert.equal(db.get(`production_ingredients/${leite.id}`).quantity, 2000);
});

test('combo não tem receita nem entrada de produção', async () => {
  const db = seedDb();
  const leite = (await saveIngredient(db, { name: 'Leite', unit: 'ml', quantity: 100 })).ingredient;
  await assert.rejects(
    saveRecipe(db, { productId: 'combo', items: [{ ingredientId: leite.id, quantityPerUnit: 10 }] }),
    /Combo não tem receita/
  );
  await assert.rejects(registerProduction(db, { productId: 'combo', quantity: 1 }), /Combo não entra/);
});

test('validações: unidade, quantidade, receita duplicada e produto inexistente', async () => {
  const db = seedDb();
  await assert.rejects(saveIngredient(db, { name: 'X', unit: 'kg' }), ProductionError);
  await assert.rejects(saveIngredient(db, { name: '  ', unit: 'ml' }), /nome do insumo/);
  const leite = (await saveIngredient(db, { name: 'Leite', unit: 'ml', quantity: 100 })).ingredient;
  await assert.rejects(
    saveRecipe(db, {
      productId: 'manga',
      items: [
        { ingredientId: leite.id, quantityPerUnit: 10 },
        { ingredientId: leite.id, quantityPerUnit: 5 },
      ],
    }),
    /duas vezes/
  );
  await assert.rejects(registerProduction(db, { productId: 'manga', quantity: 0 }), /Quantidade produzida/);
  await assert.rejects(registerProduction(db, { productId: 'nada', quantity: 1 }), /não encontrado/);
  await assert.rejects(registerPurchase(db, { ingredientId: leite.id, quantity: -5 }), /compra inválida/);
});

// ---------- atomicidade / idempotência ----------

test('erro no meio não deixa meia-operação (receita com insumo sumido)', async () => {
  const db = seedDb();
  const { leite } = await seedIngredientsAndRecipe(db);
  // Simula insumo apagado por fora: a entrada deve falhar sem mudar nada.
  db.store.delete(`production_ingredients/${leite.id}`);
  const before = db.get('products/maracuja').stock;
  await assert.rejects(registerProduction(db, { productId: 'maracuja', quantity: 10 }), /não existe mais/);
  assert.equal(db.get('products/maracuja').stock, before);
  const state = await getProductionState(db);
  assert.equal(state.movements.filter((m) => m.type === 'production').length, 0);
});

test('dupla entrada com a mesma chave não debita duas vezes', async () => {
  const db = seedDb();
  const { leite } = await seedIngredientsAndRecipe(db);
  const first = await registerProduction(db, {
    productId: 'maracuja', quantity: 2, idempotencyKey: 'prod-teste-1234',
  });
  const second = await registerProduction(db, {
    productId: 'maracuja', quantity: 2, idempotencyKey: 'prod-teste-1234',
  });
  assert.equal(first.already, false);
  assert.equal(second.already, true);
  assert.equal(db.get('products/maracuja').stock, 2);
  assert.equal(db.get(`production_ingredients/${leite.id}`).quantity, 1880);
});

// ---------- compra, ajuste, edição, exclusão ----------

test('compra soma e ajuste define, ambos com histórico', async () => {
  const db = seedDb();
  const leite = (await saveIngredient(db, { name: 'Leite', unit: 'ml', quantity: 500 })).ingredient;
  await registerPurchase(db, { ingredientId: leite.id, quantity: 1000, note: 'caixa 1L' }, { now: 1000 });
  assert.equal(db.get(`production_ingredients/${leite.id}`).quantity, 1500);
  await registerAdjustment(db, { ingredientId: leite.id, quantity: 1400 }, { now: 2000 });
  assert.equal(db.get(`production_ingredients/${leite.id}`).quantity, 1400);
  const state = await getProductionState(db);
  assert.deepEqual(state.movements.map((m) => m.type), ['adjustment', 'purchase']);
  assert.equal(state.movements[0].delta, -100);
});

test('editar insumo não muda quantidade; excluir em receita é recusado', async () => {
  const db = seedDb();
  const { leite, condensado } = await seedIngredientsAndRecipe(db);
  await saveIngredient(db, { id: leite.id, name: 'Leite integral', unit: 'ml', minQuantity: 500, quantity: 99999 });
  const after = db.get(`production_ingredients/${leite.id}`);
  assert.equal(after.name, 'Leite integral');
  assert.equal(after.quantity, 2000);
  await assert.rejects(deleteIngredient(db, leite.id), /receita de: Mousse de Maracujá/);
  await assert.rejects(
    saveIngredient(db, { id: condensado.id, name: 'Leite condensado', unit: 'un' }),
    /trocar a unidade/
  );
  const solto = (await saveIngredient(db, { name: 'Canela', unit: 'g', quantity: 10 })).ingredient;
  await deleteIngredient(db, solto.id);
  assert.equal(db.get(`production_ingredients/${solto.id}`), undefined);
});

test('parseQuantityBR aceita formato brasileiro', () => {
  assert.equal(parseQuantityBR('1.000'), 1000);
  assert.equal(parseQuantityBR('1,5'), 1.5);
  assert.equal(parseQuantityBR('0,5'), 0.5);
  assert.equal(parseQuantityBR(''), null);
  assert.equal(parseQuantityBR('abc'), null);
});

// ---------- fiação: página separada, botão, endpoint só admin, regras ----------

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('produção é seção dentro do admin; /producao redireciona para /admin', () => {
  const main = read('src/main.tsx');
  assert.match(main, /'\/producao'/);
  assert.match(main, /secao', 'producao'/);
  const vercel = JSON.parse(read('vercel.json'));
  assert.ok(vercel.rewrites.some((r) => r.source === '/producao' && r.destination === '/index.html'));
  assert.ok(vercel.rewrites.some((r) => r.source === '/admin' && r.destination === '/admin.html'));
  const panel = read('src/components/AdminPanel.tsx');
  // Produção é aba do topo do painel (2026-12-22), sem botão amarelo.
  assert.match(panel, /<span>Estoque de produção<\/span>/);
  assert.doesNotMatch(panel, /Abrir estoque de produção/);
  assert.doesNotMatch(panel, /href="\/producao"/);
  const page = read('src/components/ProductionPage.tsx');
  // Sem login admin não mostra dados: formulário de login antes do conteúdo.
  assert.match(page, /if \(!unlocked\)/);
  assert.match(page, /Área do administrador/);
  // Nada de receita/insumo inventado gravado: página nasce vazia.
  assert.match(page, /Nenhum insumo cadastrado ainda/);
});

test('endpoint de produção exige admin e regras restringem as coleções', () => {
  // /api/production é rewrite para o endpoint existente (limite de 12
  // funções do plano): a autenticação admin continua valendo lá.
  const vercel = JSON.parse(read('vercel.json'));
  assert.ok(
    vercel.rewrites.some(
      (r) => r.source === '/api/production' && r.destination === '/api/stock-logs?production=1'
    )
  );
  const handler = read('api/stock-logs.js');
  assert.match(handler, /verifyAdmin\(req\.headers\.authorization\)/);
  assert.match(handler, /403/);
  assert.match(handler, /handleProductionRequest/);
  const rules = read('firestore.rules');
  for (const collection of ['production_ingredients', 'production_recipes', 'production_movements']) {
    assert.match(rules, new RegExp(`match /${collection}/\\{doc\\} \\{\\s*allow read, write: if isAdmin\\(\\);`));
  }
});
