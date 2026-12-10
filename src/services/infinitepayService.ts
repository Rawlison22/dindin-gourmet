import type { CartItem, CustomerProfile } from '../types';

const INFINITEPAY_CHECKOUT_URL = 'https://api.checkout.infinitepay.io/links';

interface CreateCheckoutParams {
  orderId: string;
  customer: CustomerProfile;
  items: CartItem[];
  deliveryFee: number;
  paymentMethod: 'pix' | 'credit_card';
}

function normalizePhone(rawPhone: string): string | undefined {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return digits;
  }
  return undefined;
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
    .map((item) => ({
      name: item.product.name.slice(0, 120),
      price: Math.max(1, Math.round(Number(item.product.price) * 100)),
      quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
    }))
    .filter((item) => Number.isFinite(item.price) && item.price > 0);

  const feeCents = Math.round(Number(deliveryFee) * 100);
  if (Number.isFinite(feeCents) && feeCents > 0) {
    lineItems.push({
      name: `Taxa de entrega (${customer.distanceKm} km)`,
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

  const payload: Record<string, unknown> = {
    handle,
    order_nsu: cleanOrderNsu,
    redirect_url: redirectUrl,
    items: lineItems,
  };

  const phone = normalizePhone(customer.whatsapp || '');
  const cleanName = customer.name.trim();
  if (cleanName || phone) {
    payload.customer = {
      ...(cleanName ? { name: cleanName } : {}),
      ...(phone ? { phone_number: phone } : {}),
    };
  }

  const cleanCep = (customer.cep || '').replace(/\D/g, '');
  if (cleanCep.length === 8 && customer.street.trim() && customer.number.trim()) {
    payload.address = {
      street: customer.street.trim(),
      number: customer.number.trim(),
      postal_code: cleanCep,
      ...(customer.complement?.trim() ? { complement: customer.complement.trim() } : {}),
    };
  }

  const response = await fetch(INFINITEPAY_CHECKOUT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let detail = '';
    try {
      const errJson = await response.json();
      detail = JSON.stringify(errJson);
    } catch {
      detail = await response.text().catch(() => '');
    }
    throw new Error(
      `InfinitePay recusou os dados (${response.status}): ${detail || 'verifique os campos do pedido'}`
    );
  }

  const data = await response.json();
  const checkoutUrl = data?.url || data?.checkout_url || data?.payment_link || data?.link;

  if (!checkoutUrl || typeof checkoutUrl !== 'string') {
    throw new Error('A InfinitePay não retornou uma URL válida de checkout.');
  }

  return checkoutUrl;
}
