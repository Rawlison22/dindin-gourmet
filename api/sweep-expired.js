import { checkRateLimit, clientIp, getDb } from './_lib.js';
import { sweepExpired, sweepQueuePriority } from './_stock.js';
import { sendAdminQueuePriorityPush } from './_push.js';

// O site chama ao abrir (e o admin repete a cada minuto com o painel
// aberto): pedidos vencidos e não pagos devolvem o estoque, e pedido na
// fila há mais de 10 minutos dispara a notificação de prioridade ao
// admin (uma vez por pedido). Sem cron no plano atual, é a primeira
// atividade depois dos 10 min que dispara. Rate limit por IP para não
// virar loop público; acima do limite responde ok sem varrer.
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
    // Prioridade é oportunista: falha aqui nunca quebra a varredura nem o
    // site — o claim é liberado e a próxima chamada tenta de novo.
    const priority = await sweepQueuePriority(db, {
      notify: (order, waitMinutes) => sendAdminQueuePriorityPush(order, waitMinutes),
    }).catch((err) => {
      console.error('sweepQueuePriority', err);
      return { notified: 0, failed: 1 };
    });
    return res.status(200).json({ released, errors, priorityNotified: priority.notified });
  } catch (err) {
    console.error('sweep-expired', err);
    return res.status(500).json({ error: 'Erro.' });
  }
}
