import { checkRateLimit, clean, clientIp, getDb, readBody, verifyAdmin } from './_lib.js';
import { ProductionError, handleProductionRequest } from './_production.js';
import { isSameSiteRequest } from './_session.js';

const COLLECTION = 'stock_logs';
const VALID_DIRECTIONS = new Set(['in', 'out']);
const VALID_REASONS = new Set([
  'manual_adjust',
  'product_create',
  'product_edit',
  'product_delete',
  'seed_import',
]);

function formatPtBrDate(ms) {
  return new Date(ms).toLocaleString('pt-BR', {
    timeZone: 'America/Fortaleza',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function sanitizeItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  for (const raw of rawItems.slice(0, 60)) {
    const productId = clean(raw?.productId, 100);
    const productName = clean(raw?.productName, 100);
    const quantity = Math.max(0, Math.floor(Number(raw?.quantity) || 0));
    const unitPriceRaw = Number(raw?.unitPrice);
    const unitPrice = Number.isFinite(unitPriceRaw) && unitPriceRaw >= 0 ? Math.round(unitPriceRaw * 100) / 100 : 0;
    if (!productName || quantity <= 0) continue;
    const lineTotal = Math.round(unitPrice * quantity * 100) / 100;
    out.push({
      productId,
      productName,
      quantity,
      unitPrice,
      lineTotal,
    });
  }
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST' && !isSameSiteRequest(req)) {
    return res.status(403).json({ error: 'Origem não permitida.' });
  }
  try {
    const isAdmin = await verifyAdmin(req.headers.authorization);
    if (!isAdmin) return res.status(403).json({ error: 'Acesso negado.' });

    const db = getDb();

    // Estoque de produção (/api/production via rewrite): mesmo endpoint
    // físico porque o plano da Vercel aceita no máximo 12 funções.
    if (req.query?.production) {
      const rl = await checkRateLimit(db, `production:ip:${clientIp(req)}`, {
        limit: 600,
        windowMs: 60 * 60 * 1000,
      });
      if (!rl.ok) {
        return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
      }
      try {
        return await handleProductionRequest(req, res, { db, readBody });
      } catch (err) {
        if (err instanceof ProductionError) {
          return res
            .status(err.code === 'not_found' ? 404 : 409)
            .json({ error: err.message, code: err.code });
        }
        throw err;
      }
    }

    const col = db.collection(COLLECTION);

    if (req.method === 'GET') {
      const limit = Math.max(1, Math.min(200, Math.floor(Number(req.query?.limit) || 200)));
      const snap = await col.orderBy('createdAtTimestamp', 'desc').limit(limit).get();
      const logs = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      return res.status(200).json({ logs });
    }

    if (req.method === 'POST') {
      const body = readBody(req);
      const direction = clean(body.direction, 10);
      const reason = clean(body.reason, 40);
      const reasonLabel = clean(body.reasonLabel, 120);
      const items = sanitizeItems(body.items);

      if (!VALID_DIRECTIONS.has(direction) || !VALID_REASONS.has(reason) || items.length === 0) {
        return res.status(400).json({ error: 'Registro de movimentação inválido.' });
      }

      const totalUnits = items.reduce((acc, item) => acc + item.quantity, 0);
      const itemsSubtotal = Math.round(items.reduce((acc, item) => acc + item.lineTotal, 0) * 100) / 100;
      const now = Date.now();

      const entry = {
        direction,
        reason,
        reasonLabel: reasonLabel || (direction === 'in' ? 'Entrada manual' : 'Saída manual'),
        totalUnits,
        items,
        itemsSubtotal,
        hasShipping: false,
        shippingFee: 0,
        shippingNote: 'Sem frete (movimentação manual)',
        totalCost: itemsSubtotal,
        createdAt: formatPtBrDate(now),
        createdAtTimestamp: now,
      };

      const ref = await col.add(entry);
      return res.status(200).json({ log: { id: ref.id, ...entry } });
    }

    return res.status(405).json({ error: 'Método não permitido.' });
  } catch (err) {
    console.error('api/stock-logs', err);
    return res.status(500).json({ error: 'Erro ao processar log de estoque.' });
  }
}
