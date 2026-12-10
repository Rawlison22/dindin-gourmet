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
  paymentMethod,
}: CreateCheckoutParams): Promise<string> {
  const rawHandle = import.meta.env.VITE_INFINITEPAY_HANDLE || 'rawlison22';
  const handle = rawHandle.replace(/^\$/, '').trim();

  if (!handle) {
    throw new Error('InfiniteTag não configurada (VITE_INFINITEPAY_HANDLE).');
  }

  const lineItems = items.map((item) => ({
    name: item.product.name,
    price: Math.round(item.product.price * 100),
    quantity: item.quantity,
  }));

  if (deliveryFee > 0) {
    lineItems.push({
      name: `Taxa de entrega (${customer.distanceKm} km)`,
      price: Math.round(deliveryFee * 100),
      quantity: 1,
    });
  }

  const redirectUrl = `${window.location.origin}/?order_id=${encodeURIComponent(
    orderId
  )}&payment=${paymentMethod}`;

  const response = await fetch(INFINITEPAY_CHECKOUT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      handle,
      order_nsu: orderId,
      redirect_url: redirectUrl,
      items: lineItems,
      customer: {
        name: customer.name,
        phone_number: customer.whatsapp.replace(/\D/g, ''),
      },
      address: {
        street: customer.street,
        number: customer.number,
        neighborhood: customer.neighborhood,
        city: customer.city,
        postal_code: customer.cep.replace(/\D/g, ''),
        complement: customer.complement || '',
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(
      `Falha ao gerar link na InfinitePay (${response.status}). Verifique se o Checkout Integrado está ativo na conta. ${errorText}`
    );
  }

  const data = await response.json();
  const checkoutUrl = data?.url || data?.checkout_url || data?.payment_link;

  if (!checkoutUrl) {
    throw new Error('A InfinitePay não retornou a URL de checkout.');
  }

  return checkoutUrl;
}
