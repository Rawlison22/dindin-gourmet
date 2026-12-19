import { checkRateLimit, clientIp, getDb } from './_lib.js';
import { sweepExpired } from './_stock.js';

// O site chama ao abrir: pedidos vencidos e não pagos (online ou dinheiro não
// confirmado pela loja) devolvem o estoque. Rate limit por IP para não virar
// loop público; acima do limite responde ok sem varrer (o front ignora).
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    const db = getDb();
    const rl = await checkRateLimit(db, `sweep-expired:ip:${clientIp(req)}`, {
      limit: 60,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) return res.status(200).json({ released: 0, skipped: true });
    const { released, errors } = await sweepExpired(db);
    return res.status(200).json({ released, errors });
  } catch (err) {
    console.error('sweep-expired', err);
    return res.status(500).json({ error: 'Erro.' });
  }
}
