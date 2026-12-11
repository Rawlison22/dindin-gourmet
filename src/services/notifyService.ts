interface NotifyOptions {
  transactionNsu?: string; // devolvidos pela InfinitePay na volta do pagamento
  slug?: string;
}

// Pede ao servidor para avisar a loja sobre o pedido. Nunca quebra o fluxo:
// se falhar, o pedido continua normal.
export async function notifyOrder(orderId: string, options: NotifyOptions = {}): Promise<void> {
  try {
    await fetch('/api/notify-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId,
        transaction_nsu: options.transactionNsu,
        slug: options.slug,
      }),
    });
  } catch {
    /* aviso é secundário */
  }
}
