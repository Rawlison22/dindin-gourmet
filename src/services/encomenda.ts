// Encomenda para festa/evento (mini/baby ~5 cm): constantes e payload puros,
// usados pela tela de encomenda e pelos testes de contrato que alimentam o
// placeEncomenda real do servidor (api/_encomenda.js) — nunca monte payload
// de teste copiado à mão. Preços/regras do Luan: fruta R$ 2,00, gourmet
// R$ 2,50, mínimo 20, de 5 em 5 por sabor, até 4 sabores. Caixas de isopor:
// o cliente escolhe "Não quero ficar com as caixas" (devolução obrigatória
// no mesmo estado) ou "Quero caixas personalizadas" (compra; só então
// escolhe tamanho/quantidade e a tag personalizada fica disponível). Os
// valores das caixas personalizadas aprovados pelo Luan em 2026-12-28,
// já com a personalização inclusa: pequena R$ 39,90, média R$ 49,90 e
// grande R$ 69,90 — mesma tabela no servidor (api/_encomenda.js), somando
// no total, no sinal de 50%/100% e no saldo.
import { maskWhatsappBR } from './shippingService.ts';

export interface MiniFlavor {
  id: string;
  name: string;
  kind: 'fruta' | 'gourmet';
  price: number;
}

export const MINI_FLAVORS: MiniFlavor[] = [
  { id: 'acerola', name: 'Acerola', kind: 'fruta', price: 2 },
  { id: 'manga', name: 'Manga', kind: 'fruta', price: 2 },
  { id: 'tamarindo', name: 'Tamarindo', kind: 'fruta', price: 2 },
  { id: 'delicia-de-abacaxi', name: 'Delícia de Abacaxi', kind: 'fruta', price: 2 },
  { id: 'mousse-de-limao', name: 'Mousse de Limão', kind: 'fruta', price: 2 },
  { id: 'mousse-de-maracuja', name: 'Mousse de Maracujá', kind: 'fruta', price: 2 },
  { id: 'ninho-com-nutela', name: 'Ninho com Nutela', kind: 'gourmet', price: 2.5 },
  { id: 'ninho-com-morango', name: 'Ninho com Morango', kind: 'gourmet', price: 2.5 },
  { id: 'iogurte-com-morango', name: 'Iogurte com Morango', kind: 'gourmet', price: 2.5 },
  { id: 'oreo', name: 'Oreo', kind: 'gourmet', price: 2.5 },
  { id: 'pudim', name: 'Pudim', kind: 'gourmet', price: 2.5 },
  { id: 'churros-com-doce-de-leite', name: 'Churros com Doce de Leite', kind: 'gourmet', price: 2.5 },
];

export const ENCOMENDA_MIN_UNITS = 20;
export const ENCOMENDA_MAX_FLAVORS = 4;

export type BoxOption = 'return' | 'buy';
export type BoxSizeId = 'pequena' | 'media' | 'grande';

export interface BoxSize {
  id: BoxSizeId;
  name: string;
  // valor com personalização inclusa; null só se um dia voltar a "a confirmar"
  priceCents: number | null;
}

export const BOX_SIZES: BoxSize[] = [
  { id: 'pequena', name: 'Caixa pequena', priceCents: 3990 },
  { id: 'media', name: 'Caixa média', priceCents: 4990 },
  { id: 'grande', name: 'Caixa grande', priceCents: 6990 },
];

export const BOX_RETURN_NOTICE =
  'É obrigatória a devolução das caixas no mesmo estado em que foram entregues.';

export interface EncomendaInput {
  name: string;
  whatsapp: string;
  eventDate: string;
  eventTime?: string;
  quantities: Record<string, number>;
  boxOption: BoxOption;
  boxQuantities?: Partial<Record<BoxSizeId, number>>;
  tagText?: string;
  // Foto de referência da personalização (data URL JPEG comprimida no
  // aparelho); opcional e só com caixas personalizadas compradas.
  referenceImage?: string;
  fulfillment: 'flash' | 'pickup';
  cep?: string;
  number?: string;
  street?: string;
  neighborhood?: string;
  city?: string;
  complement?: string;
  notes?: string;
  payPlan: 'half' | 'full';
  paymentMethod: 'pix' | 'credit_card';
  // Frete flash cotado na tela (mesma base do checkout normal); o servidor
  // recalcula e o valor dele é o que vale — aqui é só para exibir o total.
  deliveryFeeCents?: number;
}

export function encomendaTotals(
  quantities: Record<string, number>,
  boxOption: BoxOption = 'return',
  boxQuantities: Partial<Record<BoxSizeId, number>> = {},
  deliveryFeeCents = 0
) {
  let units = 0;
  let itemsCents = 0;
  let flavorCount = 0;
  for (const flavor of MINI_FLAVORS) {
    const qty = Math.max(0, Math.floor(Number(quantities[flavor.id]) || 0));
    if (qty > 0) flavorCount += 1;
    units += qty;
    itemsCents += qty * Math.round(flavor.price * 100);
  }
  let boxCount = 0;
  let boxesCents = 0;
  let boxesPricePending = false;
  if (boxOption === 'buy') {
    for (const size of BOX_SIZES) {
      const qty = Math.max(0, Math.floor(Number(boxQuantities[size.id]) || 0));
      boxCount += qty;
      if (qty > 0) {
        if (size.priceCents == null) boxesPricePending = true;
        else boxesCents += qty * size.priceCents;
      }
    }
  }
  const feeCents = Math.max(0, Math.floor(Number(deliveryFeeCents) || 0));
  return {
    units,
    itemsCents,
    flavorCount,
    boxCount,
    boxesCents,
    boxesPricePending,
    deliveryFeeCents: feeCents,
    totalCents: itemsCents + boxesCents + feeCents,
  };
}

// Payload sem orderId/idempotencyKey (a tela acrescenta os dois ao enviar).
export function buildEncomendaPayload(input: EncomendaInput) {
  const buy = input.boxOption === 'buy';
  return {
    action: 'place-encomenda',
    customer: {
      name: input.name.trim(),
      whatsapp: maskWhatsappBR(input.whatsapp),
    },
    paymentMethod: input.paymentMethod,
    encomenda: {
      eventDate: input.eventDate,
      eventTime: input.eventTime || '',
      flavors: MINI_FLAVORS.map((f) => ({
        flavorId: f.id,
        quantity: Math.max(0, Math.floor(Number(input.quantities[f.id]) || 0)),
      })).filter((l) => l.quantity > 0),
      boxOption: buy ? 'buy' : 'return',
      boxes: buy
        ? BOX_SIZES.map((s) => ({
            sizeId: s.id,
            quantity: Math.max(0, Math.floor(Number(input.boxQuantities?.[s.id]) || 0)),
          })).filter((b) => b.quantity > 0)
        : [],
      // Tag personalizada só com compra das caixas personalizadas.
      tagText: buy ? (input.tagText || '').trim().slice(0, 80) : '',
      // Foto de referência só com compra das caixas personalizadas.
      referenceImage: buy ? (input.referenceImage || '').trim() : '',
      fulfillment: input.fulfillment,
      cep: input.fulfillment === 'flash' ? (input.cep || '').replace(/\D/g, '') : '',
      number: input.fulfillment === 'flash' ? (input.number || '').trim().slice(0, 20) : '',
      street: input.fulfillment === 'flash' ? (input.street || '').trim().slice(0, 160) : '',
      neighborhood:
        input.fulfillment === 'flash' ? (input.neighborhood || '').trim().slice(0, 100) : '',
      city: input.fulfillment === 'flash' ? (input.city || '').trim().slice(0, 100) : '',
      // Complemento é do endereço de entrega: na retirada não vai no payload.
      complement:
        input.fulfillment === 'flash' ? (input.complement || '').trim().slice(0, 80) : '',
      notes: (input.notes || '').trim().slice(0, 300),
      payPlan: input.payPlan,
    },
  };
}
