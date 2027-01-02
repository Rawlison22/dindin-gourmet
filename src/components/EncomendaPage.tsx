import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Camera, CreditCard, ExternalLink, Minus, PartyPopper, Plus, QrCode, Snowflake, Tag, X } from 'lucide-react';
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
  addressQuoteKey,
  calculateShippingByCep,
  clearedAddressErrors,
  formatBRL,
  formatKm,
  isValidWhatsappBR,
  lookupAddressByCepDetailed,
  maskCep,
  maskWhatsappBR,
  mergeLookedUpAddress,
  reconcileAddressFieldErrors,
  type ShippingResult,
} from '../services/shippingService';
import { processReferencePhoto } from '../services/mediaService';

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

// text-base (16px) igual ao tamanho efetivo dos inputs da loja normal
// (regra global em index.css): abaixo de 16px o iPhone dá zoom ao focar.
const inputCls =
  'w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-2xl px-3.5 py-2.5 text-base leading-5 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-fuchsia-300 dark:focus:ring-fuchsia-500';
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
  const [referenceImage, setReferenceImage] = useState('');
  const [referenceName, setReferenceName] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [fulfillment, setFulfillment] = useState<'flash' | 'pickup'>('flash');
  const [cep, setCep] = useState(maskCep(initialCep));
  const [number, setNumber] = useState(initialNumber);
  const [street, setStreet] = useState(initialStreet);
  const [neighborhood, setNeighborhood] = useState(initialNeighborhood);
  const [city, setCity] = useState(initialCity);
  const [complement, setComplement] = useState('');
  const [notes, setNotes] = useState('');
  const [payPlan, setPayPlan] = useState<'half' | 'full'>('half');
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'credit_card'>('pix');
  const [quote, setQuote] = useState<ShippingResult | null>(null);
  const [quoteKey, setQuoteKey] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [error, setError] = useState('');
  const [flavorNotice, setFlavorNotice] = useState('');
  const [cepNotice, setCepNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef(false);
  // Anti-corrida da cotação/CEP (igual ao checkout normal): resposta velha
  // de endereço já trocado é descartada.
  const quoteRequestRef = useRef(0);
  const cepLookupRef = useRef(0);
  const lastLookupCepRef = useRef('');
  const manualAddressRef = useRef({ street: false, neighborhood: false, city: false });
  const addressRef = useRef({ cep, number, street, neighborhood, city });
  useEffect(() => {
    addressRef.current = { cep, number, street, neighborhood, city };
  }, [cep, number, street, neighborhood, city]);
  // Erro de endereço não sobrevive ao campo preenchido (CEP/cotação/digitação).
  useEffect(() => {
    setFieldErrors((prev) =>
      reconcileAddressFieldErrors(prev as Record<string, string>, {
        cep,
        number,
        street,
        neighborhood,
        city,
      }) as Partial<Record<FieldKey, string>>
    );
  }, [cep, number, street, neighborhood, city]);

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

  // Mesma chave do checkout normal (addressQuoteKey): a cotação vale para o
  // endereço já mesclado/normalizado que ela mesma preencheu.
  const addressKey = addressQuoteKey({ cep, number, street, neighborhood, city });
  const activeQuote = fulfillment === 'flash' && quote && quoteKey === addressKey ? quote : null;
  const deliveryFeeCents = activeQuote ? Math.round(activeQuote.flashFee * 100) : 0;

  const totals = useMemo(
    () => encomendaTotals(quantities, boxOption, boxQuantities, deliveryFeeCents),
    [quantities, boxOption, boxQuantities, deliveryFeeCents]
  );
  const dueNowCents = payPlan === 'full' ? totals.totalCents : Math.round(totals.totalCents / 2);
  const balanceCents = totals.totalCents - dueNowCents;
  // Botão "50% agora" sempre mostra os valores do plano 50%, mesmo com o
  // plano integral selecionado.
  const halfDueCents = Math.round(totals.totalCents / 2);
  const halfBalanceCents = totals.totalCents - halfDueCents;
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
    if (delta > 0 && (quantities[id] || 0) === 0 && totals.flavorCount >= ENCOMENDA_MAX_FLAVORS) {
      // Erro do 5º sabor aparece na própria seção, onde a pessoa clicou.
      const msg = `Você já escolheu ${ENCOMENDA_MAX_FLAVORS} sabores. Tire um sabor para adicionar outro.`;
      setFlavorNotice(msg);
      setFieldErrors((prev) => ({ ...prev, flavors: msg }));
      return;
    }
    setFlavorNotice('');
    setQuantities((prev) => {
      const next = { ...prev };
      const current = next[id] || 0;
      const value = Math.max(0, current + delta);
      if (value === 0) delete next[id];
      else next[id] = value;
      return next;
    });
  };

  const bumpBox = (id: BoxSizeId, delta: number) => {
    setError('');
    clearFieldError('boxes');
    setBoxQuantities((prev) => ({
      ...prev,
      [id]: Math.max(0, (prev[id] || 0) + delta),
    }));
  };

  const handleReferencePhoto = async (file: File | undefined) => {
    setPhotoError('');
    setError('');
    if (!file) return;
    setPhotoProcessing(true);
    try {
      const dataUrl = await processReferencePhoto(file);
      setReferenceImage(dataUrl);
      setReferenceName(file.name);
    } catch (err) {
      setReferenceImage('');
      setReferenceName('');
      setPhotoError(
        err instanceof Error ? err.message : 'Não foi possível usar essa foto. Tente outra imagem.'
      );
    } finally {
      setPhotoProcessing(false);
    }
  };

  const removeReferencePhoto = () => {
    setReferenceImage('');
    setReferenceName('');
    setPhotoError('');
  };

  // Editar o endereço descarta cotação em andamento (resposta velha não
  // volta por cima do endereço novo).
  const invalidateQuoteRequest = () => {
    quoteRequestRef.current += 1;
    setQuoting(false);
  };

  const applyLookedUpAddress = (
    addr: { street: string; neighborhood: string; city: string },
    force: boolean
  ) => {
    const manual = force
      ? { street: false, neighborhood: false, city: false }
      : manualAddressRef.current;
    const { next } = mergeLookedUpAddress(addressRef.current, addr, manual);
    if (force) manualAddressRef.current = { street: false, neighborhood: false, city: false };
    setStreet(next.street);
    setNeighborhood(next.neighborhood);
    setCity(next.city);
    setFieldErrors((prev) =>
      clearedAddressErrors(
        clearedAddressErrors(prev as Record<string, string>, next),
        addr
      ) as Partial<Record<FieldKey, string>>
    );
    return next;
  };

  const handleCepChange = (value: string) => {
    const masked = maskCep(value);
    setCep(masked);
    setError('');
    setCepNotice('');
    clearFieldError('cep');
    clearFieldError('shipping');
    invalidateQuoteRequest();
    const digits = masked.replace(/\D/g, '');
    const token = ++cepLookupRef.current;
    if (digits.length === 8) {
      void lookupAddressByCepDetailed(masked).then((result) => {
        // Resposta velha: o CEP já mudou de novo.
        if (token !== cepLookupRef.current) return;
        if (addressRef.current.cep.replace(/\D/g, '') !== digits) return;
        if (result.status === 'ok') {
          // Troca de CEP atualiza rua/bairro/cidade; mesmo CEP de novo não
          // sobrescreve correção manual feita depois da consulta.
          const force = lastLookupCepRef.current !== digits;
          lastLookupCepRef.current = digits;
          applyLookedUpAddress(result.address, force);
        } else if (result.status === 'not_found') {
          setCepNotice(
            'CEP não encontrado. Confira os números ou preencha rua e bairro manualmente abaixo.'
          );
        } else {
          setCepNotice(
            'Não foi possível consultar o CEP agora. Você pode preencher rua e bairro manualmente abaixo.'
          );
        }
      });
    }
  };

  const quoteShipping = async (): Promise<ShippingResult | null> => {
    // CEP/número inválidos marcam os próprios campos (contorno + mensagem).
    const errors: Partial<Record<FieldKey, string>> = {};
    if (cep.replace(/\D/g, '').length !== 8) errors.cep = 'Informe o CEP da entrega (8 números).';
    if (!number.trim()) errors.number = 'Informe o número do endereço.';
    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, ...errors }));
      setError('Confira o CEP e o número destacados para calcular a entrega flash.');
      scrollToField(errors.cep ? 'cep' : 'number');
      return null;
    }
    const snapshot = addressKey;
    const token = ++quoteRequestRef.current;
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
      // Endereço mudou durante o cálculo: descarta a resposta velha.
      if (
        token !== quoteRequestRef.current ||
        addressQuoteKey(addressRef.current) !== snapshot
      ) {
        return null;
      }
      // Chave do endereço já mesclado (o que a cotação preencheu/normalizou
      // não invalida a própria cotação), igual ao checkout normal.
      const merged = applyLookedUpAddress(result, false);
      setQuote(result);
      setQuoteKey(addressQuoteKey({ cep, number, ...merged }));
      clearFieldError('shipping');
      return result;
    } catch (err) {
      if (token !== quoteRequestRef.current) return null;
      setQuote(null);
      setQuoteKey('');
      setFieldErrors((prev) => ({
        ...prev,
        shipping:
          err instanceof Error ? err.message : 'Não foi possível calcular a entrega flash.',
      }));
      return null;
    } finally {
      if (token === quoteRequestRef.current) setQuoting(false);
    }
  };

  const scrollToField = (key: FieldKey) => {
    // Seções (sabores/caixas) rolam até a mensagem de erro da seção, sem
    // focar botão que altera a escolha (ex.: o "+" de um sabor).
    const errorEl = scrollRef.current?.querySelector<HTMLElement>(
      `[data-enc-error="${key}"]`
    );
    const el =
      errorEl ||
      scrollRef.current?.querySelector<HTMLElement>(`[data-enc-field="${key}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      window.setTimeout(() => el.focus({ preventScroll: true }), 350);
    }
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
    if (boxOption === 'buy' && photoProcessing) {
      errors.boxes = 'Aguarde a foto de referência terminar de carregar.';
    } else if (boxOption === 'buy' && photoError) {
      errors.boxes = photoError;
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
    if (submittingRef.current) return;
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
    submittingRef.current = true;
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
        referenceImage: boxOption === 'buy' ? referenceImage : '',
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
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const fieldError = (key: FieldKey) =>
    fieldErrors[key] ? (
      <p
        role="alert"
        data-enc-error={key}
        className="text-xs font-semibold text-rose-600 dark:text-rose-300 mt-1"
      >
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
      className="fixed inset-0 z-50 safe-modal-overlay bg-slate-50 dark:bg-slate-950 overflow-y-auto overscroll-contain"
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

        <form
          onSubmit={handleSubmit}
          onKeyDown={(e) => {
            // Enter em campo de texto não envia a encomenda sem querer.
            if (
              e.key === 'Enter' &&
              e.target instanceof HTMLInputElement &&
              e.target.type !== 'submit'
            ) {
              e.preventDefault();
            }
          }}
          noValidate
          className="mt-4 space-y-4"
        >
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
                  onChange={(e) => { setName(e.target.value); clearFieldError('name'); setError(''); }}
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
                  onChange={(e) => { setWhatsapp(maskWhatsappBR(e.target.value)); clearFieldError('whatsapp'); setError(''); }}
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
                  onChange={(e) => { setEventDate(e.target.value); clearFieldError('eventDate'); setError(''); }}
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
            {flavorNotice && (
              <p role="alert" className="text-xs font-bold text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950 border border-rose-200 dark:border-rose-800 rounded-2xl px-3 py-2">
                {flavorNotice}
              </p>
            )}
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
                onClick={() => { setBoxOption('return'); clearFieldError('boxes'); setError(''); }}
                className={optionCls(boxOption === 'return') + ' text-left'}
              >
                Não quero ficar com as caixas
                <span className="block text-xs font-semibold opacity-80 mt-0.5">
                  {BOX_RETURN_NOTICE}
                </span>
              </button>
              <button
                type="button"
                onClick={() => { setBoxOption('buy'); setError(''); }}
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
                          {size.priceCents == null ? 'Valor a confirmar' : `${formatBRL(size.priceCents / 100)} · personalização inclusa`}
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
                <div>
                  <span className={labelCls}>
                    <span className="inline-flex items-center gap-1"><Camera className="w-3.5 h-3.5" /> Foto de referência da personalização (opcional)</span>
                  </span>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                    Adicione uma foto para usarmos como base no tema das caixas ou para mostrar como
                    você quer a personalização. A foto vai junto com a encomenda para a loja ver.
                  </p>
                  {referenceImage ? (
                    <div className="flex items-start gap-3">
                      <img
                        src={referenceImage}
                        alt="Foto de referência escolhida para a personalização"
                        className="w-24 h-24 object-cover rounded-2xl border border-fuchsia-200 dark:border-fuchsia-700"
                      />
                      <div className="space-y-2">
                        <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 break-all">
                          {referenceName || 'Foto escolhida'} ✓
                        </p>
                        <label className="inline-flex items-center gap-1 text-xs font-bold text-fuchsia-700 dark:text-fuchsia-300 underline cursor-pointer">
                          Trocar a foto
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              void handleReferencePhoto(e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={removeReferencePhoto}
                          className="flex items-center gap-1 text-xs font-bold text-rose-600 dark:text-rose-300 active:scale-95"
                        >
                          <X className="w-3.5 h-3.5" /> Remover a foto
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label
                      className={`flex items-center justify-center gap-2 rounded-2xl border border-dashed px-3 py-3.5 text-sm font-bold cursor-pointer active:scale-[0.98] ${
                        photoError
                          ? 'border-rose-500 dark:border-rose-400 ring-2 ring-rose-500/70 text-rose-600 dark:text-rose-300 bg-white dark:bg-slate-800'
                          : 'border-fuchsia-300 dark:border-fuchsia-600 text-fuchsia-700 dark:text-fuchsia-200 bg-fuchsia-50 dark:bg-fuchsia-950'
                      }`}
                    >
                      <Camera className="w-5 h-5" />
                      {photoProcessing ? 'Carregando a foto...' : 'Adicionar foto de referência'}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={photoProcessing}
                        onChange={(e) => {
                          void handleReferencePhoto(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )}
                  {photoError && (
                    <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-300 mt-1">
                      {photoError}
                    </p>
                  )}
                </div>
              </div>
            )}
            {fieldError('boxes')}
          </section>

          <section className={sectionCls}>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-800 dark:text-slate-100">Você vai Retirar ou Receber ?</h3>
            {/* Caixas lado a lado em uma linha, igual ao checkout normal */}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={fulfillment === 'flash'} onClick={() => { setFulfillment('flash'); setError(''); }} className={optionCls(fulfillment === 'flash') + ' text-left flex flex-row items-center gap-2.5 h-full' + (fulfillment === 'flash' ? ' border-2 ring-2 ring-fuchsia-200 dark:ring-fuchsia-800' : '')}>
                <span className="text-xl leading-none shrink-0" aria-hidden="true">🛵</span>
                <span className="flex flex-col gap-1 min-w-0">
                  <span>Entrega Flash</span>
                  <span className="text-[11px] font-semibold leading-tight opacity-80">Calculada pelo endereço · a partir de R$ 5,00</span>
                </span>
              </button>
              <button type="button" aria-pressed={fulfillment === 'pickup'} onClick={() => { setFulfillment('pickup'); setError(''); }} className={optionCls(fulfillment === 'pickup') + ' text-left flex flex-row items-center gap-2.5 h-full' + (fulfillment === 'pickup' ? ' border-2 ring-2 ring-fuchsia-200 dark:ring-fuchsia-800' : '')}>
                <span className="text-xl leading-none shrink-0" aria-hidden="true">🏪</span>
                <span className="flex flex-col gap-1 min-w-0">
                  <span>Retirada no local</span>
                  <span className="text-[11px] font-semibold leading-tight opacity-80">Condomínio Bosque Tropical · sem taxa de entrega</span>
                </span>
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
                    {cepNotice && (
                      <p role="alert" className="text-xs font-semibold text-amber-600 dark:text-amber-300 mt-1">
                        {cepNotice}
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="enc-number" className={labelCls}>Número</label>
                    <input
                      id="enc-number"
                      data-enc-field="number"
                      aria-invalid={Boolean(fieldErrors.number)}
                      className={inputCls + (fieldErrors.number ? errorInputCls : '')}
                      value={number}
                      onChange={(e) => { setNumber(e.target.value); clearFieldError('number'); clearFieldError('shipping'); setError(''); invalidateQuoteRequest(); }}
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
                      onChange={(e) => { manualAddressRef.current.street = true; setStreet(e.target.value); clearFieldError('street'); clearFieldError('shipping'); setError(''); invalidateQuoteRequest(); }}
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
                      onChange={(e) => { manualAddressRef.current.neighborhood = true; setNeighborhood(e.target.value); clearFieldError('neighborhood'); clearFieldError('shipping'); setError(''); invalidateQuoteRequest(); }}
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
                      onChange={(e) => { manualAddressRef.current.city = true; setCity(e.target.value); clearFieldError('city'); clearFieldError('shipping'); setError(''); invalidateQuoteRequest(); }}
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
              <div className="space-y-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Retirada na portaria do <strong>Condomínio Bosque Tropical</strong>, Muçumago —
                  combine o horário com a loja. Sem taxa de entrega.
                </p>
                <a
                  href="https://maps.app.goo.gl/L7UogDXRbxsNtcvz6"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3.5 py-2 rounded-full transition-colors"
                >
                  📍 Local de Retirada
                </a>
              </div>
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
                  {formatBRL(halfDueCents / 100)} para confirmar e {formatBRL(halfBalanceCents / 100)} na entrega
                </span>
              </button>
              <button type="button" onClick={() => setPayPlan('full')} className={optionCls(payPlan === 'full') + ' text-left px-3 py-3'}>
                <strong className="block text-sm">Pagar tudo agora</strong>
                <span className="text-xs font-semibold opacity-80">{formatBRL(totals.totalCents / 100)} e nada na entrega</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'pix', label: 'Pix', icon: QrCode },
                  { id: 'credit_card', label: 'Cartão', icon: CreditCard },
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
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Encomenda só no Pix ou cartão. Você será redirecionado ao ambiente seguro da <strong>InfinitePay</strong> para pagar {formatBRL(dueNowCents / 100)}.
            </p>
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
              : `Pagar ${formatBRL(dueNowCents / 100)} e encomendar`}
          </button>
        </form>
      </div>
    </div>
  );
}
