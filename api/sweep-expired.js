import { getDb } from './_lib.js';
import { sweepExpired } from './_stock.js';

// O site chama ao abrir: pedidos Pix/cartão vencidos e não pagos devolvem o estoque.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });
  try {
    return res.status(200).json(await sweepExpired(getDb()));
  } catch (err) {
    console.error('sweep-expired', err);
    return res.status(500).json({ error: 'Erro.' });
  }
}
