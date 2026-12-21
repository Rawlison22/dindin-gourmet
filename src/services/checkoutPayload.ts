// Montagem do payload do checkout — função pura usada pelo App em produção
// e pelos testes de contrato (tests/complemento-toggle-tracking.test.mjs),
// que alimentam o placeOrder real do servidor com este payload. Nunca monte
// payload de teste copiado à mão: foi assim que o incidente "pedido
// inválido" de 2026-12-20 passou pelos testes.
import type { CustomerProfile, DeliveryMode, Order } from '../types';
import { maskCep, maskWhatsappBR } from './shippingService.ts';

export interface CheckoutPayloadInput {
  profile: CustomerProfile;
  deliveryMode: DeliveryMode;
  scheduledDate?: string;
  scheduledTime?: string;
  items: { productId: string; quantity: number }[];
  deliveryFee: number;
  distanceKm?: number;
  paymentMethod: Order['paymentMethod'];
  // Troco já formatado para exibição (ex.: "R$ 50,00") ou undefined.
  changeFor?: string;
  couponCode?: string;
}

export function buildCustomerData(input: CheckoutPayloadInput): CustomerProfile {
  const { profile, deliveryMode } = input;
  if (deliveryMode === 'pickup') {
    return {
      ...profile,
      guestId: '',
      name: profile.name.trim(),
      whatsapp: maskWhatsappBR(profile.whatsapp),
      pickup: true,
      deliveryMode: 'pickup',
      street: 'Retirada no local — Cond. Bosque Tropical',
      neighborhood: 'Muçumago',
      city: 'João Pessoa - PB',
      number: 'Retirada',
      complement: '',
      distanceKm: 0,
    };
  }
  return {
    ...profile,
    guestId: '',
    name: profile.name.trim(),
    whatsapp: maskWhatsappBR(profile.whatsapp),
    cep: maskCep(profile.cep),
    street: profile.street.trim(),
    neighborhood: profile.neighborhood.trim(),
    city: profile.city.trim(),
    number: profile.number.trim(),
    // Complemento é opcional: vazio continua vazio e não bloqueia o pedido.
    complement: (profile.complement || '').trim().slice(0, 80),
    pickup: false,
    deliveryMode,
    distanceKm: input.distanceKm ?? profile.distanceKm,
    ...(deliveryMode === 'scheduled'
      ? { scheduledDate: input.scheduledDate, scheduledTime: input.scheduledTime }
      : {}),
  };
}

// Payload sem orderId/idempotencyKey (o App acrescenta os dois ao enviar).
export function buildCheckoutPayload(input: CheckoutPayloadInput) {
  const pickupMode = input.deliveryMode === 'pickup';
  return {
    pickup: pickupMode,
    deliveryMode: input.deliveryMode,
    ...(input.deliveryMode === 'scheduled'
      ? { scheduledDate: input.scheduledDate, scheduledTime: input.scheduledTime }
      : {}),
    customer: buildCustomerData(input),
    items: input.items,
    deliveryFee: pickupMode ? 0 : input.deliveryFee,
    paymentMethod: input.paymentMethod,
    changeFor: input.paymentMethod === 'cash' ? input.changeFor : undefined,
    couponCode: input.couponCode,
  };
}
