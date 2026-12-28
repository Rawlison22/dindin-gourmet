import React, { useMemo, useState } from 'react';
import { ArrowLeft, Banknote, CreditCard, Minus, PartyPopper, Plus, QrCode, Snowflake, Tag } from 'lucide-react';
import {
  ENCOMENDA_MAX_FLAVORS,
  ENCOMENDA_MIN_UNITS,
  MINI_FLAVORS,
  buildEncomendaPayload,
  encomendaTotals,
  type EncomendaInput,
} from '../services/encomenda';
import { formatBRL, isValidWhatsappBR, maskWhatsappBR } from '../services/shippingService';

interface Props {
  initialName: string;
  initialWhatsapp: string;
  storeOpen: boolean;
  closedMessage?: string;
  onClose: () => void;
  onSubmit: (payload: ReturnType<typeof buildEncomendaPayload>) => Promise<void>;
}

const inputCls =
  'w-full bg-white border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-fuchsia-300';
const labelCls = 'block text-xs font-bold text-slate-600 mb-1';

export function EncomendaPage({ initialName, initialWhatsapp, storeOpen, closedMessage, onClose, onSubmit }: Props) {
  const [name, setName] = useState(initialName);
  const [whatsapp, setWhatsapp] = useState(initialWhatsapp);
  const [eventDate, setEventDate] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [tagText, setTagText] = useState('');
  const [styrofoamBox, setStyrofoamBox] = useState(true);
  const [fulfillment, setFulfillment] = useState<'delivery' | 'pickup'>('delivery');
  const [address, setAddress] = useState('');
  const [complement, setComplement] = useState('');
  const [notes, setNotes] = useState('');
  const [payPlan, setPayPlan] = useState<'half' | 'full'>('half');
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'credit_card' | 'cash'>('pix');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const totals = useMemo(() => encomendaTotals(quantities), [quantities]);
  const dueNowCents = payPlan === 'full' ? totals.totalCents : Math.round(totals.totalCents / 2);
  const balanceCents = totals.totalCents - dueNowCents;
  const today = useMemo(
    () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' }),
    []
  );

  const bump = (id: string, delta: number) => {
    setError('');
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!storeOpen) {
      setError(closedMessage || 'A loja está fechada no momento.');
      return;
    }
    if (name.trim().length < 3) return setError('Informe seu nome.');
    if (!isValidWhatsappBR(whatsapp)) return setError('WhatsApp inválido: informe DDD + número (ex.: (83) 99999-9999).');
    if (!eventDate) return setError('Informe a data da festa/evento.');
    if (eventDate < today) return setError('A data da festa/evento já passou. Escolha uma data futura.');
    if (totals.units < ENCOMENDA_MIN_UNITS) {
      return setError(`Encomenda mínima de ${ENCOMENDA_MIN_UNITS} mini dindins — faltam ${ENCOMENDA_MIN_UNITS - totals.units}.`);
    }
    if (totals.flavorCount > ENCOMENDA_MAX_FLAVORS) {
      return setError(`Escolha até ${ENCOMENDA_MAX_FLAVORS} sabores por encomenda.`);
    }
    if (fulfillment === 'delivery' && address.trim().length < 8) {
      return setError('Informe o endereço de entrega da encomenda.');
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
        tagText,
        styrofoamBox,
        fulfillment,
        address,
        complement,
        notes,
        payPlan,
        paymentMethod,
      };
      await onSubmit(buildEncomendaPayload(input));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar a encomenda. Tente novamente.');
      setSubmitting(false);
    }
  };

  const flavorGroup = (kind: 'fruta' | 'gourmet', title: string, price: number) => (
    <div>
      <h3 className="font-extrabold text-slate-800 text-sm">
        {title} <span className="text-fuchsia-600">· {formatBRL(price)} cada</span>
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
        {MINI_FLAVORS.filter((f) => f.kind === kind).map((flavor) => {
          const qty = quantities[flavor.id] || 0;
          return (
            <div
              key={flavor.id}
              className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 ${
                qty > 0 ? 'border-fuchsia-300 bg-fuchsia-50' : 'border-slate-200 bg-white'
              }`}
            >
              <span className="text-sm font-semibold text-slate-700">{flavor.name}</span>
              <span className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  aria-label={`Tirar 5 de ${flavor.name}`}
                  onClick={() => bump(flavor.id, -5)}
                  disabled={qty === 0}
                  className="w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center disabled:opacity-40 active:scale-95"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <strong className="w-8 text-center text-sm">{qty}</strong>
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
    <div role="dialog" aria-modal="true" aria-label="Encomenda para festa ou evento" className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-3 sm:px-4 py-4 pb-28">
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 text-sm font-bold text-slate-600 mb-3 active:scale-95"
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
            Mini/baby de cerca de 5 cm, todos gourmet, com tagzinha personalizada. Fruta{' '}
            <strong>R$ 2,00</strong> e gourmet <strong>R$ 2,50</strong>. Acima de 20 unidades são
            5 de cada sabor, em até 4 sabores.
          </p>
          <ul className="text-xs sm:text-sm text-white/85 mt-3 space-y-1.5 leading-relaxed">
            <li>🧊 Caixa de isopor tem taxa, isenta se você devolver a caixa.</li>
            <li>🛵 Entrega à combinar com a loja; ao chegar, mantenha congelado na caixa.</li>
            <li>💳 Confirme com 50% agora e o restante na entrega — ou pague tudo de uma vez.</li>
          </ul>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-4 sm:p-5 space-y-3">
            <h3 className="font-extrabold text-slate-800">Seus dados e a festa</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="enc-name" className={labelCls}>Seu nome</label>
                <input id="enc-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              </div>
              <div>
                <label htmlFor="enc-whatsapp" className={labelCls}>WhatsApp</label>
                <input
                  id="enc-whatsapp"
                  className={inputCls}
                  value={whatsapp}
                  onChange={(e) => setWhatsapp(maskWhatsappBR(e.target.value))}
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(83) 99999-9999"
                />
              </div>
              <div>
                <label htmlFor="enc-date" className={labelCls}>Data da festa/evento</label>
                <input id="enc-date" type="date" min={today} className={inputCls} value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
              </div>
              <div>
                <label htmlFor="enc-time" className={labelCls}>Horário (opcional)</label>
                <input id="enc-time" type="time" className={inputCls} value={eventTime} onChange={(e) => setEventTime(e.target.value)} />
              </div>
            </div>
          </section>

          <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-extrabold text-slate-800">Escolha os sabores</h3>
              <span className={`text-xs font-bold px-2.5 py-1 rounded-full ${totals.units >= ENCOMENDA_MIN_UNITS ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                {totals.units} minis · {totals.flavorCount}/{ENCOMENDA_MAX_FLAVORS} sabores
              </span>
            </div>
            <p className="text-xs text-slate-500 -mt-2">Quantidade de 5 em 5 por sabor, mínimo de {ENCOMENDA_MIN_UNITS} no total.</p>
            {flavorGroup('fruta', 'Sabores de fruta', 2)}
            {flavorGroup('gourmet', 'Sabores gourmet', 2.5)}
            <div>
              <label htmlFor="enc-tag" className={labelCls}>
                <span className="inline-flex items-center gap-1"><Tag className="w-3.5 h-3.5" /> Texto da tagzinha (opcional)</span>
              </label>
              <input id="enc-tag" className={inputCls} value={tagText} maxLength={80} onChange={(e) => setTagText(e.target.value)} placeholder="Ex.: Aniversário da Maria — 5 anos" />
            </div>
            <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={styrofoamBox} onChange={(e) => setStyrofoamBox(e.target.checked)} className="mt-0.5 w-4 h-4 accent-fuchsia-600" />
              <span>
                <Snowflake className="w-4 h-4 inline -mt-0.5 text-sky-500" /> Quero a caixa de isopor
                <span className="block text-xs text-slate-500">Tem taxa combinada com a loja e fica isenta se você devolver a caixa.</span>
              </span>
            </label>
          </section>

          <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-4 sm:p-5 space-y-3">
            <h3 className="font-extrabold text-slate-800">Entrega ou retirada</h3>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'delivery', label: '🛵 Entrega à combinar' },
                  { id: 'pickup', label: '🏪 Retirada no local' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFulfillment(opt.id)}
                  className={`rounded-2xl border px-3 py-2.5 text-sm font-bold active:scale-95 ${
                    fulfillment === opt.id ? 'border-fuchsia-400 bg-fuchsia-50 text-fuchsia-700' : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {fulfillment === 'delivery' ? (
              <div className="grid sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="enc-address" className={labelCls}>Endereço de entrega</label>
                  <input id="enc-address" className={inputCls} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Rua, número, bairro, cidade" />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="enc-complement" className={labelCls}>Complemento (opcional) — apto, bloco, ponto de referência</label>
                  <input id="enc-complement" className={inputCls} value={complement} maxLength={80} onChange={(e) => setComplement(e.target.value)} />
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Retirada na portaria do Cond. Bosque Tropical, Muçumago — combine o horário com a loja.</p>
            )}
            <div>
              <label htmlFor="enc-notes" className={labelCls}>Observações (opcional)</label>
              <textarea id="enc-notes" className={inputCls} rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Algo que a loja precisa saber?" />
            </div>
          </section>

          <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-4 sm:p-5 space-y-3">
            <h3 className="font-extrabold text-slate-800">Pagamento</h3>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPayPlan('half')}
                className={`rounded-2xl border px-3 py-3 text-left active:scale-95 ${payPlan === 'half' ? 'border-fuchsia-400 bg-fuchsia-50' : 'border-slate-200 bg-white'}`}
              >
                <strong className="block text-sm text-slate-800">50% agora</strong>
                <span className="text-xs text-slate-500">
                  {formatBRL(dueNowCents / 100)} para confirmar e {formatBRL(balanceCents / 100)} na entrega
                </span>
              </button>
              <button
                type="button"
                onClick={() => setPayPlan('full')}
                className={`rounded-2xl border px-3 py-3 text-left active:scale-95 ${payPlan === 'full' ? 'border-fuchsia-400 bg-fuchsia-50' : 'border-slate-200 bg-white'}`}
              >
                <strong className="block text-sm text-slate-800">Pagar tudo agora</strong>
                <span className="text-xs text-slate-500">{formatBRL(totals.totalCents / 100)} e nada na entrega</span>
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
                  className={`rounded-2xl border px-2 py-2.5 text-sm font-bold flex flex-col items-center gap-1 active:scale-95 ${
                    paymentMethod === opt.id ? 'border-fuchsia-400 bg-fuchsia-50 text-fuchsia-700' : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  <opt.icon className="w-5 h-5" /> {opt.label}
                </button>
              ))}
            </div>
            {paymentMethod === 'cash' ? (
              <p className="text-xs text-slate-500">
                Em dinheiro, a loja confirma o recebimento do {payPlan === 'half' ? 'sinal de 50%' : 'valor integral'} com você pelo WhatsApp.
              </p>
            ) : (
              <p className="text-xs text-slate-500">
                Você será redirecionado ao ambiente seguro da <strong>InfinitePay</strong> para pagar {formatBRL(dueNowCents / 100)}.
              </p>
            )}
            <div className="rounded-2xl bg-slate-50 border border-slate-100 p-3 text-sm space-y-1">
              <p className="flex justify-between"><span>{totals.units} mini dindins</span><strong>{formatBRL(totals.totalCents / 100)}</strong></p>
              <p className="flex justify-between text-slate-600"><span>{payPlan === 'half' ? 'Sinal de 50% agora' : 'Total agora'}</span><strong>{formatBRL(dueNowCents / 100)}</strong></p>
              {payPlan === 'half' && (
                <p className="flex justify-between text-slate-600"><span>Restante na entrega</span><strong>{formatBRL(balanceCents / 100)}</strong></p>
              )}
              <p className="text-[11px] text-slate-400">Caixa de isopor e entrega são combinadas com a loja e não entram neste total.</p>
            </div>
          </section>

          {error && (
            <div role="alert" className="rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold px-4 py-3">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-full bg-gradient-to-r from-fuchsia-600 to-rose-500 text-white font-extrabold text-base py-4 shadow-lg shadow-fuchsia-200 active:scale-[0.98] disabled:opacity-60"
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
