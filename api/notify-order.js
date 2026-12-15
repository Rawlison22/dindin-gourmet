import { makeDeps, readBody, clean, isOrderId } from './_lib.js';
import { processOrder } from './_notify.js';

// Chamado pelo site logo após criar um pedido em dinheiro e quando o cliente volta do pagamento online.
// O conteúdo do aviso sempre vem do pedido salvo no Firestore, nunca do navegador.
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const body = readBody(req);
    const orderId = clean(body?.orderId, 40);

    if (!isOrderId(orderId)) {
      return res.status(400).json({ error: 'Pedido inválido.' });
    }

    const result = await processOrder(makeDeps(), orderId, {
      transactionNsu: clean(body?.transaction_nsu, 80),
      slug: clean(body?.slug, 80),
    });

    if (!result.ok && result.reason === 'not_found') {
      return res.status(404).json({ ok: false, error: 'Pedido não encontrado.' });
    }

    return res.status(200).json({
      ok: result.ok,
      enviados: result.sent.length,
      falhas: result.failed.length,
      canaisEnviados: result.sent,
      ignorados: result.skipped,
      erros: result.failed,
    });
  } catch (err) {
    console.error('notify-order', err);
    return res.status(500).json({ error: 'Erro ao enviar o aviso.' });
  }
}
