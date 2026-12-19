export interface NotifyOptions {
  transactionNsu?: string; // devolvidos pela InfinitePay na volta do pagamento
  slug?: string;
}

export interface NotifyOrderResult {
  ok: boolean;
  sentCount: number;
  failedCount: number;
  skipped?: string[];
}

const notifiedInSession = new Set<string>();

// Pede ao servidor para avisar a loja (e disparar notificações/e-mail) sobre o pedido.
// Nunca quebra o fluxo do cliente: se falhar, o pedido continua normal.
export async function notifyOrder(
  orderId: string,
  options: NotifyOptions = {}
): Promise<NotifyOrderResult> {
  const cleanOrderId = orderId.trim();
  if (!cleanOrderId) {
    return { ok: false, sentCount: 0, failedCount: 0 };
  }

  const transactionNsu = options.transactionNsu?.trim() || '';
  const slug = options.slug?.trim() || '';
  const dedupeKey = `${cleanOrderId}:${transactionNsu}:${slug}`;

  if (notifiedInSession.has(dedupeKey)) {
    return { ok: true, sentCount: 0, failedCount: 0, skipped: ['already_notified_in_session'] };
  }

  try {
    const res = await fetch('/api/notify-order', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        orderId: cleanOrderId,
        transaction_nsu: transactionNsu || undefined,
        slug: slug || undefined,
      }),
    });

    const data = await res.json().catch(() => null);

    if (!res.ok) {
      console.warn('[notifyOrder] Falha na resposta do servidor:', res.status, data);
      return {
        ok: false,
        sentCount: 0,
        failedCount: 1,
      };
    }

    notifiedInSession.add(dedupeKey);

    const sentCount = Number(data?.enviados ?? data?.sentCount ?? 0);
    const failedCount = Number(data?.falhas ?? data?.failedCount ?? 0);

    if (failedCount > 0) {
      console.warn('[notifyOrder] Aviso com falha parcial no servidor:', data);
    }

    return {
      ok: Boolean(data?.ok ?? true),
      sentCount,
      failedCount,
      skipped: Array.isArray(data?.skipped) ? data.skipped : undefined,
    };
  } catch (err) {
    console.warn('[notifyOrder] Erro de rede ao notificar pedido:', err);
    return { ok: false, sentCount: 0, failedCount: 1 };
  }
}
