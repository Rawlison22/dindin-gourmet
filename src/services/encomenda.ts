// Encomenda para festa/evento (mini/baby ~5 cm): constantes e payload puros,
// usados pela tela de encomenda e pelos testes de contrato que alimentam o
// placeEncomenda real do servidor (api/_encomenda.js) — nunca monte payload
// de teste copiado à mão. Preços/regras do Luan: fruta R$ 2,00, gourmet
// R$ 2,50, mínimo 20, de 5 em 5 por sabor, até 4 sabores, tagzinha, caixa de
// isopor com taxa à combinar (isenta ao devolver), entrega à combinar.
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

export interface EncomendaInput {
  name: string;
  whatsapp: string;
  eventDate: string;
  eventTime?: string;
  quantities: Record<string, number>;
  tagText?: string;
  styrofoamBox: boolean;
  fulfillment: 'delivery' | 'pickup';
  address?: string;
  complement?: string;
  notes?: string;
  payPlan: 'half' | 'full';
  paymentMethod: 'pix' | 'credit_card' | 'cash';
}

export function encomendaTotals(quantities: Record<string, number>) {
  let units = 0;
  let totalCents = 0;
  let flavorCount = 0;
  for (const flavor of MINI_FLAVORS) {
    const qty = Math.max(0, Math.floor(Number(quantities[flavor.id]) || 0));
    if (qty > 0) flavorCount += 1;
    units += qty;
    totalCents += qty * Math.round(flavor.price * 100);
  }
  return { units, totalCents, flavorCount };
}

// Payload sem orderId/idempotencyKey (a tela acrescenta os dois ao enviar).
export function buildEncomendaPayload(input: EncomendaInput) {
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
      tagText: (input.tagText || '').trim().slice(0, 80),
      styrofoamBox: input.styrofoamBox,
      fulfillment: input.fulfillment,
      address: input.fulfillment === 'delivery' ? (input.address || '').trim() : '',
      complement: (input.complement || '').trim().slice(0, 80),
      notes: (input.notes || '').trim().slice(0, 300),
      payPlan: input.payPlan,
    },
  };
}
