import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Banknote, CreditCard, ExternalLink, Minus, PartyPopper, Plus, QrCode, Snowflake, Tag } from 'lucide-react';
import {
  BOX_RETURN_NOTICE,
  BOX_SIZES,
  ENCOMENDA_MAX_FLAVORS,
  ENCOMENDA_MIN_UNITS,
  MINI_FLAVORS,
  buildEncomendaPayload,
  encomendaTotals,
  type BoxOption,
  type BoxSizeId,
  type EncomendaInput,
} from '../services/encomenda';
import {
  calculateShippingByCep,
  formatBRL,
  formatKm,
  isValidWhatsappBR,
  lookupAddressByCepDetailed,
  maskCep,
  maskWhatsappBR,
  type ShippingResult,
} from '../services/shippingService';

interface Props {
  initialName: string;
  initialWhatsapp: string;
  initialCep?: string;
  initialNumber?: string;
  initialStreet?: string;
  initialNeighborhood?: string;
  initialCity?: string;
  storeOpen: boolean;
  closedMessage?: string;
  onClose: () => void;
  onSubmit: (payload: ReturnType<typeof buildEncomendaPayload>) => Promise<void>;
}

const inputCls =
  'w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-fuchsia-300 dark:focus:ring-fuchsia-500';
const errorInputCls = ' border-rose-500 dark:border-rose-400 ring-2 ring-rose-500/70 dark:ring-rose-400/70';
const labelCls = 'block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1';
const sectionCls =
  'bg-white dark:bg-slate-900 rounded-3xl border border-slate-100 dark:border-slate-700 shadow-sm p-4 sm:p-5 space-y-3';
const sectionTitleCls = 'font-extrabold text-slate-800 dark:text-slate-100';
const optionCls = (selected: boolean) =>
  `rounded-2xl border px-3 py-2.5 text-sm font-bold active:scale-95 ${
    selected
      ? 'border-fuchsia-400 dark:border-fuchsia-400 bg-fuchsia-50 dark:bg-fuchsia-950 text-fuchsia-700 dark:text-fuchsia-200'
      : 'border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-200'
  }`;

type FieldKey =
  | 'name'
  | 'whatsapp'
  | 'eventDate'
  | 'flavors'
  | 'boxes'
  | 'cep'
  | 'number'
  | 'street'
  | 'neighborhood'
  | 'city'
  | 'shipping';

const FIELD_ORDER: FieldKey[] = [
  'name',
  'whatsapp',
  'eventDate',
  'flavors',
  'boxes',
  'cep',
  'number',
  'street',
  'neighborhood',
  'city',
  'shipping',
];

export function EncomendaPage({
  initialName,
  initialWhatsapp,
  initialCep = '',
  initialNumber = '',
  initialStreet = '',
  initialNeighborhood = '',
  initialCity = '',
  storeOpen,
  closedMessage,
  onClose,
  onSubmit,
}: Props) {
  const [name, setName] = useState(initialName);
  const [whatsapp, setWhatsapp] = useState(initialWhatsapp);
  const [eventDate, setEventDate] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [boxOption, setBoxOption] = useState<BoxOption>('return');
  const [boxQuantities, setBoxQuantities] = useState<Partial<Record<BoxSizeId, number>>>({});
  const [tagText, setTagText] = useState('');
  const [fulfillment, setFulfillment] = useState<'flash' | 'pickup'>('flash');
  const [cep, setCep] = useState(maskCep(initialCep));
  const [number, setNumber] = useState(initialNumber);
  const [street, setStreet] = useState(initialStreet);
  const [neighborhood, setNeighborhood] = useState(initialNeighborhood);
  const [city, setCity] = useState(initialCity);
  const [complement, setComplement] = useState('');
  const [notes, setNotes] = useState('');
  const [payPlan, setPayPlan] = useState<'half' | 'full'>('half');
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'credit_card' | 'cash'>('pix');
  const [quote, setQuote] = useState<ShippingResult | null>(null);
  const [quoteKey, setQuoteKey] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Uma barra de rolagem só: trava a página atrás enquanto a encomenda está
  // aberta; quem rola é só este overlay.
  useEffect(() => {
    const prevBody = document.body.style.overflow;
    const prevHtml = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBody;
      document.documentElement.style.overflow = prevHtml;
    };
  }, []);

  const addressKey = [cep.replace(/\D/g, ''), number.trim(), street.trim(), neighborhood.trim(), city.trim()]
    .join('|')
    .toLowerCase();
  const activeQuote = fulfillment === 'flash' && quote && quoteKey === addressKey ? quote : null;
  const deliveryFeeCents = activeQuote ? Math.round(activeQuote.flashFee * 100) : 0;

  const totals = useMemo(
    () => encomendaTotals(quantities, boxOption, boxQuantities, deliveryFeeCents),
    [quantities, boxOption, boxQuantities, deliveryFeeCents]
  );
  const dueNowCents = payPlan === 'full' ? totals.totalCents : Math.round(totals.totalCents / 2);
  const balanceCents = totals.totalCents - dueNowCents;
  const today = useMemo(
    () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' }),
    []
  );

  const clearFieldError = (key: FieldKey) =>
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  const bump = (id: string, delta: number) => {
    setError('');
    clearFieldError('flavors');
    setQuantities((prev) => {
      const next = { ...prev };
      const current = next[id] || 0;
      if (delta > 0 && current === 0 && totals.flavorCount >= ENCOMENDA_MAX_FLAVORS) {
        setError(`Escolha até ${ENCOMENDA_MAX_FLAVORS} sabores por encomenda.`);
        return prev;
      }
      const value = Math.max(0, current + delta);
      if (value === 0) delete next[id];
      else next[id] = value;
      return next;
    });
  };

  const bumpBox = (id: BoxSizeId, delta: number) => {
    clearFieldError('boxes');
    setBoxQuantities((prev) => ({
      ...prev,
      [id]: Math.max(0, (prev[id] || 0) + delta),
    }));
  };

  const handleCepChange = (value: string) => {
    const masked = maskCep(value);
    setCep(masked);
    clearFieldError('cep');
    clearFieldError('shipping');
    if (masked.replace(/\D/g, '').length === 8) {
      void lookupAddressByCepDetailed(masked).then((result) => {
        if (result.status !== 'ok') return;
        setStreet((prev) => prev || result.address.street);
        setNeighborhood((prev) => prev || result.address.neighborhood);
        setCity((prev) => prev || result.address.city);
        if (result.address.street) clearFieldError('street');
        if (result.address.neighborhood) clearFieldError('neighborhood');
        if (result.address.city) clearFieldError('city');
      });
    }
  };

  const quoteShipping = async (): Promise<ShippingResult | null> => {
    setQuoting(true);
    setError('');
    try {
      const result = await calculateShippingByCep({
        cep,
        number,
        deliveryMode: 'flash',
        street,
        neighborhood,
        city,
      });
      setQuote(result);
      setQuoteKey(addressKey);
      if (result.street) setStreet(result.street);
      if (result.neighborhood) setNeighborhood(result.neighborhood);
      if (result.city) setCity(result.city);
      clearFieldError('shipping');
      return result;
    } catch (err) {
      setQuote(null);
      setQuoteKey('');
      setFieldErrors((prev) => ({
        ...prev,
        shipping:
          err instanceof Error ? err.message : 'Não foi possível calcular a entrega flash.',
      }));
      return null;
    } finally {
      setQuoting(false);
    }
  };

  const scrollToField = (key: FieldKey) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-enc-field="${key}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const focusable =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? el
        : el.querySelector<HTMLElement>('input, textarea, button');
    window.setTimeout(() => focusable?.focus({ preventScroll: true }), 350);
  };

  const validate = (): Partial<Record<FieldKey, string>> => {
    const errors: Partial<Record<FieldKey, string>> = {};
    if (name.trim().length < 3) errors.name = 'Informe seu nome.';
    if (!isValidWhatsappBR(whatsapp)) {
      errors.whatsapp = 'WhatsApp inválido: informe DDD + número (ex.: (83) 99999-9999).';
    }
    if (!eventDate) errors.eventDate = 'Informe a data da festa/evento.';
    else if (eventDate < today) errors.eventDate = 'A data da festa/evento já passou. Escolha uma data futura.';
    if (totals.units < ENCOMENDA_MIN_UNITS) {
      errors.flavors = `Encomenda mínima de ${ENCOMENDA_MIN_UNITS} mini dindins — faltam ${ENCOMENDA_MIN_UNITS - totals.units}.`;
    } else if (totals.flavorCount > ENCOMENDA_MAX_FLAVORS) {
      errors.flavors = `Escolha até ${ENCOMENDA_MAX_FLAVORS} sabores por encomenda.`;
    }
    if (boxOption === 'buy' && totals.boxCount === 0) {
      errors.boxes = 'Escolha o tamanho e a quantidade das caixas personalizadas.';
    }
    if (fulfillment === 'flash') {
      if (cep.replace(/\D/g, '').length !== 8) errors.cep = 'Informe o CEP da entrega (8 números).';
      if (!number.trim()) errors.number = 'Informe o número do endereço.';
      if (street.trim().length < 3) errors.street = 'Informe a rua da entrega.';
      if (!neighborhood.trim()) errors.neighborhood = 'Informe o bairro.';
      if (!city.trim()) errors.city = 'Informe a cidade.';
      if (!errors.cep && !errors.number && !errors.street && !activeQuote) {
        errors.shipping = 'Calcule a entrega flash para ver o frete e confirmar a encomenda.';
      }
    }
    return errors;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!storeOpen) {
      setError(closedMessage || 'A loja está fechada no momento.');
      return;
    }
    const errors = validate();
    setFieldErrors(errors);
    const first = FIELD_ORDER.find((key) => errors[key]);
    if (first) {
      setError(errors[first] || 'Confira os campos marcados em vermelho.');
      scrollToField(first);
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const input: EncomendaInput = {
        name,
        whatsapp,
        eventDate,
        eventTime,
        quantities,
        boxOption,
        boxQuantities,
        tagText: boxOption === 'buy' ? tagText : '',
        fulfillment,
        cep,
        number,
        street,
        neighborhood,
        city,
        complement,
        notes,
        payPlan,
        paymentMethod,
        deliveryFeeCents,
      };
      await onSubmit(buildEncomendaPayload(input));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar a encomenda. Tente novamente.');
      setSubmitting(false);
    }
  };

  const fieldError = (key: FieldKey) =>
    fieldErrors[key] ? (
      <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-300 mt-1">
        {fieldErrors[key]}
      </p>
    ) : null;

  const flavorGroup = (kind: 'fruta' | 'gourmet', title: string, price: number) => (
    <div>
      <h3 className="font-extrabold text-slate-800 dark:text-slate-100 text-sm">
        {title} <span className="text-fuchsia-600 dark:text-fuchsia-300">· {formatBRL(price)} cada</span>
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
        {MINI_FLAVORS.filter((f) => f.kind === kind).map((flavor) => {
          const qty = quantities[flavor.id] || 0;
          return (
            <div
              key={flavor.id}
              className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 ${
                qty > 0
                  ? 'border-fuchsia-300 dark:border-fuchsia-500 bg-fuchsia-50 dark:bg-fuchsia-950'
                  : 'border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800'
              }`}
            >
              <span className="text-sm font-semibold text-slate-700 dark:text-slate-100">{flavor.name}</span>
              <span className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  aria-label={`Tirar 5 de ${flavor.name}`}
                  onClick={() => bump(flavor.id, -5)}
                  disabled={qty === 0}
                  className="w-8 h-8 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-100 flex items-center justify-center disabled:opacity-40 active:scale-95"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <strong className="w-8 text-center text-sm text-slate-800 dark:text-slate-100">{qty}</strong>
                <button
                  type="button"
                  aria-label={`Adicionar 5 de ${flavor.name}`}
                  onClick={() => bump(flavor.id, 5)}
                  className="w-8 h-8 rounded-full bg-fuchsia-600 text-white flex items-center justify-center active:scale-95"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      ref={scrollRef}
      role="dialog"
      aria-modal="true"
      aria-label="Encomenda para festa ou evento"
      className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 overflow-y-auto overscroll-contain"
    >
      <div className="max-w-3xl mx-auto px-3 sm:px-4 py-4 pb-28">
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 text-sm font-bold text-slate-600 dark:text-slate-300 mb-3 active:scale-95"
        >
          <ArrowLeft className="w-4 h-4" /> Voltar à loja
        </button>

        <div className="rounded-3xl bg-gradient-to-br from-indigo-950 via-fuchsia-900 to-rose-600 text-white p-5 sm:p-7 shadow-lg">
          <span className="inline-flex items-center gap-1.5 bg-white/15 text-[11px] font-bold uppercase tracking-wide px-2.5 py-1 rounded-full">
            <PartyPopper className="w-3.5 h-3.5" /> Serviços / Encomendas
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold mt-3 leading-tight">
            Mini dindins para a sua festa 🎉
          </h2>
          <p className="text-sm text-white/85 mt-2 leading-relaxed">
            Mini/baby de cerca de 5 cm, todos gourmet. Fruta <strong>R$ 2,00</strong> e gourmet{' '}
            <strong>R$ 2,50</strong>. Acima de 20 unidades são 5 de cada sabor, em até 4 sabores.
          </p>
          <ul className="text-xs sm:text-sm text-white/85 mt-3 space-y-1.5 leading-relaxed">
            <li>🧊 Caixas: devolva no mesmo estado ou compre as personalizadas (com tag).</li>
            <li>🛵 Entrega flash calculada pelo seu endereço, ou retirada no local.</li>
            <li>💳 Confirme com 50% agora e o restante na entrega — ou pague tudo de uma vez.</li>
          </ul>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
          <section className={sectionCls}>
            <h3 className={sectionTitleCls}>Seus dados e a festa</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="enc-name" className={labelCls}>Seu nome</label>
                <input
                  id="enc-name"
                  data-enc-field="name"
                  aria-invalid={Boolean(fieldErrors.name)}
                  className={inputCls + (fieldErrors.name ? errorInputCls : '')}
                  value={name}
                  onChange={(e) => { setName(e.target.value); clearFieldError('name'); }}
                  autoComplete="name"
                />
                {fieldError('name')}
              </div>
              <div>
                <label htmlFor="enc-whatsapp" className={labelCls}>WhatsApp</label>
                <input
                  id="enc-whatsapp"
                  data-enc-field="whatsapp"
                  aria-invalid={Boolean(fieldErrors.whatsapp)}
                  className={inputCls + (fieldErrors.whatsapp ? errorInputCls : '')}
                  value={whatsapp}
                  onChange={(e) => { setWhatsapp(maskWhatsappBR(e.target.value)); clearFieldError('whatsapp'); }}
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(83) 99999-9999"
                />
                {fieldError('whatsapp')}
              </div>
              <div>
                <label htmlFor="enc-date" className={labelCls}>Data da festa/evento</label>
                <input
                  id="enc-date"
                  data-enc-field="eventDate"
                  aria-invalid={Boolean(fieldErrors.eventDate)}
                  type="date"
                  min={today}
                  className={inputCls + (fieldErrors.eventDate ? errorInputCls : '')}
                  value={eventDate}
                  onChange={(e) => { setEventDate(e.target.value); clearFieldError('eventDate'); }}
                />
                {fieldError('eventDate')}
              </div>
              <div>
                <label htmlFor="enc-time" className={labelCls}>Horário (opcional)</label>
                <input id="enc-time" type="time" className={inputCls} value={eventTime} onChange={(e) => setEventTime(e.target.value)} />
              </div>
            </div>
          </section>

          <section
            data-enc-field="flavors"
            className={sectionCls + (fieldErrors.flavors ? ' ring-2 ring-rose-500/70 dark:ring-rose-400/70' : '')}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className={sectionTitleCls}>Escolha os sabores</h3>
              <span className={`text-xs font-bold px-2.5 py-1 rounded-full ${totals.units >= ENCOMENDA_MIN_UNITS ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'}`}>
                {totals.units} minis · {totals.flavorCount}/{ENCOMENDA_MAX_FLAVORS} sabores
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 -mt-2">Quantidade de 5 em 5 por sabor, mínimo de {ENCOMENDA_MIN_UNITS} no total.</p>
            {flavorGroup('fruta', 'Sabores de fruta', 2)}
            {flavorGroup('gourmet', 'Sabores gourmet', 2.5)}
            {fieldError('flavors')}
          </section>

          <section
            data-enc-field="boxes"
            className={sectionCls + (fieldErrors.boxes ? ' ring-2 ring-rose-500/70 dark:ring-rose-400/70' : '')}
          >
            <h3 className={sectionTitleCls}>
              <Snowflake className="w-4 h-4 inline -mt-0.5 text-sky-500 dark:text-sky-300" /> Caixas de isopor
            </h3>
            <div className="grid sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => { setBoxOption('return'); clearFieldError('boxes'); }}
                className={optionCls(boxOption === 'return') + ' text-left'}
              >
                Não quero ficar com as caixas
                <span className="block text-xs font-semibold opacity-80 mt-0.5">
                  {BOX_RETURN_NOTICE}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setBoxOption('buy')}
                className={optionCls(boxOption === 'buy') + ' text-left'}
              >
                Quero caixas personalizadas
                <span className="block text-xs font-semibold opacity-80 mt-0.5">
                  Você compra as caixas e libera a tag personalizada.
                </span>
              </button>
            </div>

            {boxOption === 'return' ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                ⚠️ {BOX_RETURN_NOTICE} Ao chegar, mantenha os mini dindins congelados na caixa.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {BOX_SIZES.map((size) => {
                    const qty = boxQuantities[size.id] || 0;
                    return (
                      <div
                        key={size.id}
                        className={`rounded-2xl border px-3 py-2.5 ${
                          qty > 0
                            ? 'border-fuchsia-300 dark:border-fuchsia-500 bg-fuchsia-50 dark:bg-fuchsia-950'
                            : 'border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800'
                        }`}
                      >
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-100">{size.name}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {size.priceCents == null ? 'Valor a confirmar' : formatBRL(size.priceCents / 100)}
                        </p>
                        <div className="flex items-center gap-2 mt-2">
                          <button
                            type="button"
                            aria-label={`Tirar uma ${size.name}`}
                            onClick={() => bumpBox(size.id, -1)}
                            disabled={qty === 0}
                            className="w-8 h-8 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-100 flex items-center justify-center disabled:opacity-40 active:scale-95"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                          <strong className="w-8 text-center text-sm text-slate-800 dark:text-slate-100">{qty}</strong>
                          <button
                            type="button"
                            aria-label={`Adicionar uma ${size.name}`}
                            onClick={() => bumpBox(size.id, 1)}
                            className="w-8 h-8 rounded-full bg-fuchsia-600 text-white flex items-center justify-center active:scale-95"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {totals.boxesPricePending && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    O valor das caixas ainda será confirmado pela loja e não entra neste total.
                  </p>
                )}
                <div>
                  <label htmlFor="enc-tag" className={labelCls}>
                    <span className="inline-flex items-center gap-1"><Tag className="w-3.5 h-3.5" /> Texto da tag personalizada (opcional)</span>
                  </label>
                  <input
                    id="enc-tag"
                    className={inputCls}
                    value={tagText}
                    maxLength={80}
                    onChange={(e) => setTagText(e.target.value)}
                    placeholder="Ex.: Aniversário da Maria — 5 anos"
                  />
                </div>
              </div>
            )}
            {fieldError('boxes')}
          </section>

          <section className={sectionCls}>
            <h3 className={sectionTitleCls}>Entrega flash ou retirada</h3>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setFulfillment('flash')} className={optionCls(fulfillment === 'flash')}>
                🛵 Entrega Flash
              </button>
              <button type="button" onClick={() => setFulfillment('pickup')} className={optionCls(fulfillment === 'pickup')}>
                🏪 Retirada no local
              </button>
            </div>
            {fulfillment === 'flash' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label htmlFor="enc-cep" className={labelCls}>CEP</label>
                    <input
                      id="enc-cep"
                      data-enc-field="cep"
                      aria-invalid={Boolean(fieldErrors.cep)}
                      className={inputCls + (fieldErrors.cep ? errorInputCls : '')}
                      value={cep}
                      onChange={(e) => handleCepChange(e.target.value)}
                      inputMode="numeric"
                      autoComplete="postal-code"
                      placeholder="58000-000"
                    />
                    {fieldError('cep')}
                  </div>
                  <div>
                    <label htmlFor="enc-number" className={labelCls}>Número</label>
                    <input
                      id="enc-number"
                      data-enc-field="number"
                      aria-invalid={Boolean(fieldErrors.number)}
                      className={inputCls + (fieldErrors.number ? errorInputCls : '')}
                      value={number}
                      onChange={(e) => { setNumber(e.target.value); clearFieldError('number'); clearFieldError('shipping'); }}
                      autoComplete="address-line2"
                    />
                    {fieldError('number')}
                  </div>
                  <div className="col-span-2">
                    <label htmlFor="enc-street" className={labelCls}>Rua</label>
                    <input
                      id="enc-street"
                      data-enc-field="street"
                      aria-invalid={Boolean(fieldErrors.street)}
                      className={inputCls + (fieldErrors.street ? errorInputCls : '')}
                      value={street}
                      onChange={(e) => { setStreet(e.target.value); clearFieldError('street'); clearFieldError('shipping'); }}
                      autoComplete="street-address"
                    />
                    {fieldError('street')}
                  </div>
                  <div className="col-span-2 sm:col-span-2">
                    <label htmlFor="enc-neighborhood" className={labelCls}>Bairro</label>
                    <input
                      id="enc-neighborhood"
                      data-enc-field="neighborhood"
                      aria-invalid={Boolean(fieldErrors.neighborhood)}
                      className={inputCls + (fieldErrors.neighborhood ? errorInputCls : '')}
                      value={neighborhood}
                      onChange={(e) => { setNeighborhood(e.target.value); clearFieldError('neighborhood'); clearFieldError('shipping'); }}
                    />
                    {fieldError('neighborhood')}
                  </div>
                  <div className="col-span-2 sm:col-span-2">
                    <label htmlFor="enc-city" className={labelCls}>Cidade</label>
                    <input
                      id="enc-city"
                      data-enc-field="city"
                      aria-invalid={Boolean(fieldErrors.city)}
                      className={inputCls + (fieldErrors.city ? errorInputCls : '')}
                      value={city}
                      onChange={(e) => { setCity(e.target.value); clearFieldError('city'); clearFieldError('shipping'); }}
                      placeholder="João Pessoa - PB"
                    />
                    {fieldError('city')}
                  </div>
                </div>
                <div>
                  <label htmlFor="enc-complement" className={labelCls}>Complemento (opcional) — apto, bloco, ponto de referência</label>
                  <input id="enc-complement" className={inputCls} value={complement} maxLength={80} onChange={(e) => setComplement(e.target.value)} />
                </div>
                <div data-enc-field="shipping">
                  <button
                    type="button"
                    disabled={quoting}
                    onClick={() => void quoteShipping()}
                    className={`w-full rounded-full border font-extrabold text-sm py-3 active:scale-[0.98] disabled:opacity-60 ${
                      fieldErrors.shipping
                        ? 'border-rose-500 dark:border-rose-400 ring-2 ring-rose-500/70 text-rose-600 dark:text-rose-300 bg-white dark:bg-slate-800'
                        : 'border-fuchsia-300 dark:border-fuchsia-500 text-fuchsia-700 dark:text-fuchsia-200 bg-fuchsia-50 dark:bg-fuchsia-950'
                    }`}
                  >
                    {quoting ? 'Calculando entrega flash...' : activeQuote ? 'Recalcular entrega flash' : 'Calcular entrega flash'}
                  </button>
                  {activeQuote && (
                    <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">
                      🛵 Entrega Flash: <strong>{formatBRL(activeQuote.flashFee)}</strong> ·{' '}
                      {formatKm(activeQuote.distanceKm)}
                      {activeQuote.durationMin ? ` · ~${activeQuote.durationMin} min` : ''}
                    </p>
                  )}
                  {activeQuote?.mapsUrl && (
                    <a
                      href={activeQuote.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-bold underline text-amber-900 dark:text-amber-200 mt-1"
                    >
                      <span>Ver rota no Google Maps</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {fieldError('shipping')}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">Retirada na portaria do Cond. Bosque Tropical, Muçumago — combine o horário com a loja. Sem taxa de entrega.</p>
            )}
            <div>
              <label htmlFor="enc-notes" className={labelCls}>Observações (opcional)</label>
              <textarea id="enc-notes" className={inputCls} rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Algo que a loja precisa saber?" />
            </div>
          </section>

          <section className={sectionCls}>
            <h3 className={sectionTitleCls}>Pagamento</h3>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setPayPlan('half')} className={optionCls(payPlan === 'half') + ' text-left px-3 py-3'}>
                <strong className="block text-sm">50% agora</strong>
                <span className="text-xs font-semibold opacity-80">
                  {formatBRL(dueNowCents / 100)} para confirmar e {formatBRL(balanceCents / 100)} na entrega
                </span>
              </button>
              <button type="button" onClick={() => setPayPlan('full')} className={optionCls(payPlan === 'full') + ' text-left px-3 py-3'}>
                <strong className="block text-sm">Pagar tudo agora</strong>
                <span className="text-xs font-semibold opacity-80">{formatBRL(totals.totalCents / 100)} e nada na entrega</span>
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'pix', label: 'Pix', icon: QrCode },
                  { id: 'credit_card', label: 'Cartão', icon: CreditCard },
                  { id: 'cash', label: 'Dinheiro', icon: Banknote },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPaymentMethod(opt.id)}
                  className={optionCls(paymentMethod === opt.id) + ' px-2 py-2.5 flex flex-col items-center gap-1'}
                >
                  <opt.icon className="w-5 h-5" /> {opt.label}
                </button>
              ))}
            </div>
            {paymentMethod === 'cash' ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Em dinheiro, a loja confirma o recebimento do {payPlan === 'half' ? 'sinal de 50%' : 'valor integral'} com você pelo WhatsApp.
              </p>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Você será redirecionado ao ambiente seguro da <strong>InfinitePay</strong> para pagar {formatBRL(dueNowCents / 100)}.
              </p>
            )}
            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 p-3 text-sm space-y-1 text-slate-700 dark:text-slate-200">
              <p className="flex justify-between"><span>{totals.units} mini dindins</span><strong>{formatBRL(totals.itemsCents / 100)}</strong></p>
              {boxOption === 'buy' && totals.boxCount > 0 && (
                <p className="flex justify-between">
                  <span>{totals.boxCount} caixa(s) personalizada(s)</span>
                  <strong>{totals.boxesPricePending ? 'a confirmar' : formatBRL(totals.boxesCents / 100)}</strong>
                </p>
              )}
              {fulfillment === 'flash' && (
                <p className="flex justify-between">
                  <span>Entrega Flash{activeQuote ? ` (${formatKm(activeQuote.distanceKm)})` : ''}</span>
                  <strong>{activeQuote ? formatBRL(deliveryFeeCents / 100) : 'calcular'}</strong>
                </p>
              )}
              <p className="flex justify-between border-t border-slate-200 dark:border-slate-700 pt-1">
                <span>Total</span><strong>{formatBRL(totals.totalCents / 100)}</strong>
              </p>
              <p className="flex justify-between text-slate-600 dark:text-slate-300"><span>{payPlan === 'half' ? 'Sinal de 50% agora' : 'Total agora'}</span><strong>{formatBRL(dueNowCents / 100)}</strong></p>
              {payPlan === 'half' && (
                <p className="flex justify-between text-slate-600 dark:text-slate-300"><span>Restante na entrega</span><strong>{formatBRL(balanceCents / 100)}</strong></p>
              )}
              {totals.boxesPricePending && (
                <p className="text-[11px] text-slate-400 dark:text-slate-500">Valor das caixas a confirmar pela loja, fora deste total.</p>
              )}
            </div>
          </section>

          {error && (
            <div role="alert" className="rounded-2xl bg-rose-50 dark:bg-rose-950 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-sm font-semibold px-4 py-3">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-full bg-gradient-to-r from-fuchsia-600 to-rose-500 text-white font-extrabold text-base py-4 shadow-lg shadow-fuchsia-200 dark:shadow-none active:scale-[0.98] disabled:opacity-60"
          >
            {submitting
              ? 'Enviando encomenda...'
              : paymentMethod === 'cash'
                ? `Enviar encomenda · ${formatBRL(dueNowCents / 100)}`
                : `Pagar ${formatBRL(dueNowCents / 100)} e encomendar`}
          </button>
        </form>
      </div>
    </div>
  );
}
