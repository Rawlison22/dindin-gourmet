import { makeDeps, readBody, clean, isOrderId } from './_lib.js';
import { processOrder } from './_notify.js';

// A InfinitePay avisa aqui quando um pagamento é aprovado (mesmo se o cliente não voltar ao site).
// O aviso não tem assinatura: só usamos os identificadores e conferimos no payment_check.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ success: false });
  try {
    const body = readBody(req);
    if (!isOrderId(body.order_nsu)) return res.status(400).json({ success: false });
    await processOrder(makeDeps(), body.order_nsu, {
      transactionNsu: clean(body.transaction_nsu, 80),
      slug: clean(body.invoice_slug || body.slug, 80),
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('infinitepay-webhook', err);
    return res.status(400).json({ success: false });
  }
}
