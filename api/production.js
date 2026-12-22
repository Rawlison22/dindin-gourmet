import { checkRateLimit, clientIp, getDb, readBody, verifyAdmin } from './_lib.js';
import {
  ProductionError,
  deleteIngredient,
  deleteRecipe,
  getProductionState,
  registerAdjustment,
  registerProduction,
  registerPurchase,
  saveIngredient,
  saveRecipe,
} from './_production.js';

// Estoque de produção (insumos/receitas/entrada/lista de compras).
// SOMENTE admin autenticado — cliente nunca lê nem escreve aqui.
// GET  -> estado completo (insumos, receitas, histórico, produtos, lista)
// POST -> { action: 'saveIngredient'|'deleteIngredient'|'purchase'|
//           'adjustment'|'saveRecipe'|'deleteRecipe'|'production', ... }
const ACTIONS = {
  saveIngredient: (db, body) => saveIngredient(db, body),
  deleteIngredient: (db, body) => deleteIngredient(db, body.ingredientId),
  purchase: (db, body) => registerPurchase(db, body),
  adjustment: (db, body) => registerAdjustment(db, body),
  saveRecipe: (db, body) => saveRecipe(db, body),
  deleteRecipe: (db, body) => deleteRecipe(db, body.productId),
  production: (db, body) => registerProduction(db, body),
};

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }
  try {
    if (!(await verifyAdmin(req.headers.authorization))) {
      return res.status(403).json({ error: 'Acesso restrito ao administrador.' });
    }
    const db = getDb();
    const rl = await checkRateLimit(db, `production:ip:${clientIp(req)}`, {
      limit: 600,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) {
      return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
    }
    if (req.method === 'GET') {
      return res.status(200).json({ ok: true, ...(await getProductionState(db)) });
    }
    const body = readBody(req);
    const run = ACTIONS[body.action];
    if (!run) return res.status(400).json({ error: 'Ação inválida.' });
    const result = await run(db, body);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof ProductionError) {
      return res.status(err.code === 'not_found' ? 404 : 409).json({ error: err.message, code: err.code });
    }
    console.error('production', err);
    return res.status(500).json({ error: 'Erro no estoque de produção. Nada foi alterado; tente de novo.' });
  }
}
