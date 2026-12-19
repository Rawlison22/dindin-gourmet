import { checkRateLimit, getDb, makeDeps, readBody, clean, isOrderId } from './_lib.js';
import { processOrder } from './_notify.js';

// A InfinitePay avisa aqui quando um pagamento é aprovado (mesmo se o cliente
// não voltar ao site). O aviso não tem assinatura: só usamos os identificadores
// e conferimos no payment_check.
// Erro transitório ao conferir (ou payment_check dizendo "não pago" logo após
// o webhook) responde NÃO-2xx para a InfinitePay reenviar (A4) — responder
// 200 sem confirmar fazia o pedido pago expirar e devolver o estoque.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ success: false });
  try {
    const body = readBody(req);
    const orderId = body.order_nsu || body.orderNsu;
    if (!isOrderId(orderId)) return res.status(400).json({ success: false });
    const transactionNsu = clean(body.transaction_nsu || body.transactionNsu, 80);
    const slug = clean(body.invoice_slug || body.slug || body.invoiceSlug, 80);
    if (!transactionNsu || !slug) return res.status(400).json({ success: false });

    const rl = await checkRateLimit(getDb(), `webhook:order:${orderId}`, {
      limit: 60,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.ok) return res.status(429).json({ success: false });

    const result = await processOrder(makeDeps(), orderId, { transactionNsu, slug });
    if (result.transient) return res.status(503).json({ success: false });
    if (!result.ok && result.reason === 'not_found') {
      // Pedido inexistente não melhora com retry.
      return res.status(200).json({ success: true });
    }
    if (result.skipped?.includes('pagamento_nao_confirmado')) {
      // Webhook diz que pagou, payment_check ainda não: pede reenvio.
      return res.status(503).json({ success: false });
    }
    // Confirmado, já confirmado ou marcado para atenção do admin
    // (valor divergente / pago após cancelamento): retry não resolve.
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('infinitepay-webhook', err);
    return res.status(503).json({ success: false });
  }
}
