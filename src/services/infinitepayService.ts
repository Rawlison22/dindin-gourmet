import type { CartItem, CustomerProfile } from '../types';

const INFINITEPAY_CHECKOUT_URL = 'https://api.checkout.infinitepay.io/links';

interface CreateCheckoutParams {
  orderId: string;
  customer: CustomerProfile;
  items: CartItem[];
  deliveryFee: number;
  paymentMethod: 'pix' | 'credit_card';
}

export async function createInfinitePayCheckout({
  orderId,
  customer,
  items,
  deliveryFee,
}: CreateCheckoutParams): Promise<string> {
  const rawHandle = (import.meta.env.VITE_INFINITEPAY_HANDLE as string | undefined) || 'rawlison22';
  const handle = rawHandle.replace(/^\$/, '').trim();

  if (!handle) {
    throw new Error('InfiniteTag não configurada (VITE_INFINITEPAY_HANDLE).');
  }

  const lineItems = items
    .map((item) => {
      const cleanName = item.product.name.trim().slice(0, 80) || 'Dindin Gourmet';
      const cleanDescription =
        item.product.description?.trim().slice(0, 120) || cleanName;

      return {
        name: cleanName,
        description: cleanDescription,
        price: Math.max(1, Math.round(Number(item.product.price) * 100)),
        quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
      };
    })
    .filter((item) => Number.isFinite(item.price) && item.price > 0);

  const feeCents = Math.round(Number(deliveryFee) * 100);
  if (Number.isFinite(feeCents) && feeCents > 0) {
    const desc = `Entrega (${customer.distanceKm} km)`;
    lineItems.push({
      name: desc,
      description: desc,
      price: feeCents,
      quantity: 1,
    });
  }

  if (lineItems.length === 0) {
    throw new Error('Carrinho vazio ou valor inválido para pagamento.');
  }

  const cleanOrderNsu = orderId.replace(/[^a-zA-Z0-9_-]/g, '');
  const redirectUrl = `${window.location.origin}/?order_id=${encodeURIComponent(
    cleanOrderNsu
  )}&paid=1`;

  const response = await fetch(INFINITEPAY_CHECKOUT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      handle,
      order_nsu: cleanOrderNsu,
      redirect_url: redirectUrl,
      webhook_url: `${window.location.origin}/api/infinitepay-webhook`,
      items: lineItems,
    }),
  });

  if (!response.ok) {
    const rawBody = await response.text().catch(() => '');
    throw new Error(`InfinitePay ${response.status}: ${rawBody || 'erro de validação'}`);
  }

  const data = await response.json();
  const checkoutUrl = data?.url || data?.checkout_url || data?.payment_link || data?.link;

  if (!checkoutUrl || typeof checkoutUrl !== 'string') {
    throw new Error('A InfinitePay não retornou uma URL válida de checkout.');
  }

  return checkoutUrl;
}
