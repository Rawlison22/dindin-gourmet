import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  MessageSquareHeart,
  Send,
  Star,
  X,
} from 'lucide-react';
import { comboIncludes, isCombo } from '../stock';
import type { Order, Product, ProductReview } from '../types';

const STAR_LABELS: Record<number, string> = {
  1: 'Péssimo',
  2: 'Ruim',
  3: 'Regular',
  4: 'Muito bom',
  5: 'Excelente!',
};

interface ReviewsModalProps {
  open: boolean;
  onClose: () => void;
  defaultName?: string;
  pendingOrders: Order[];
  products: Product[];
  initialOrderId?: string | null;
  initialTab?: 'list' | 'rate';
  onOrderReviewed: (orderId: string, review: ProductReview) => void;
}

export const ReviewsModal: React.FC<ReviewsModalProps> = ({
  open,
  onClose,
  defaultName = '',
  pendingOrders,
  products,
  initialOrderId = null,
  initialTab,
  onOrderReviewed,
}) => {
  const [tab, setTab] = useState<'list' | 'rate'>('list');
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [name, setName] = useState<string>(defaultName);
  const [rating, setRating] = useState<number>(5);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [comment, setComment] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');

  const [reviews, setReviews] = useState<ProductReview[]>([]);
  const [averageRating, setAverageRating] = useState<number>(0);
  const [loadingList, setLoadingList] = useState(false);
  const hasLoadedOnceRef = useRef(false);
  const lastSignatureRef = useRef<string>('');
  const latestMetaRef = useRef<{ ts: number; count: number }>({ ts: 0, count: 0 });

  const openContextRef = useRef({
    pendingOrders,
    initialOrderId,
    initialTab,
    defaultName,
  });
  useEffect(() => {
    openContextRef.current = { pendingOrders, initialOrderId, initialTab, defaultName };
  }, [pendingOrders, initialOrderId, initialTab, defaultName]);

  useEffect(() => {
    if (!open) return;

    const ctx = openContextRef.current;
    const targetOrder =
      (ctx.initialOrderId && ctx.pendingOrders.find((o) => o.id === ctx.initialOrderId)) ||
      ctx.pendingOrders[0];
    setSelectedOrderId(targetOrder ? targetOrder.id : '');
    setName((prev) => targetOrder?.customer?.name || prev || ctx.defaultName);
    setSubmitError('');
    setSubmitSuccess('');

    if (ctx.initialTab) {
      setTab(ctx.initialTab);
    } else {
      setTab(ctx.pendingOrders.length > 0 ? 'rate' : 'list');
    }

    let cancelled = false;
    const syncReviewsIfNeeded = () => {
      const firstLoad = !hasLoadedOnceRef.current;
      if (firstLoad) {
        setLoadingList(true);
      }

      const query = firstLoad
        ? '/api/feedback?kind=reviews'
        : `/api/feedback?kind=reviews&after=${latestMetaRef.current.ts}&count=${latestMetaRef.current.count}`;

      fetch(query)
        .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
        .then(({ ok, data }) => {
          if (cancelled || !ok || data?.unchanged || !Array.isArray(data.reviews)) return;
          const nextList = (data.reviews as unknown[])
            .filter(
              (r): r is Record<string, unknown> =>
                typeof r === 'object' && r !== null && !Array.isArray(r)
            )
            .map((r) => ({
              id: String(r.id || ''),
              orderId: String(r.orderId || ''),
              name: String(r.name || 'Cliente'),
              rating: Math.max(1, Math.min(5, Number(r.rating) || 5)),
              comment: String(r.comment || ''),
              items: Array.isArray(r.items) ? (r.items as ProductReview['items']) : [],
              createdAt: String(r.createdAt || ''),
              createdAtTimestamp: Number(r.createdAtTimestamp) || 0,
            }))
            .filter((r) => r.id);
          const nextSig = `${nextList.length}:${nextList[0]?.id ?? ''}:${nextList[0]?.createdAtTimestamp ?? 0}`;
          hasLoadedOnceRef.current = true;
          if (nextSig !== lastSignatureRef.current) {
            lastSignatureRef.current = nextSig;
            latestMetaRef.current = {
              ts: Number(nextList[0]?.createdAtTimestamp || 0),
              count: nextList.length,
            };
            setReviews(nextList);
            setAverageRating(Number(data.averageRating || 0));
          }
        })
        .catch(() => {
          // silencioso
        })
        .finally(() => {
          if (!cancelled && firstLoad) setLoadingList(false);
        });
    };

    syncReviewsIfNeeded();
    const pollTimer = window.setInterval(syncReviewsIfNeeded, 20_000);

    return () => {
      cancelled = true;
      window.clearInterval(pollTimer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selectedOrder =
    pendingOrders.find((o) => o.id === selectedOrderId) || pendingOrders[0] || null;

  const handleSelectOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    const found = pendingOrders.find((o) => o.id === orderId);
    if (found?.customer?.name && !name.trim()) {
      setName(found.customer.name);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccess('');

    if (!selectedOrder) {
      setSubmitError('Você precisa ter um pedido entregue para poder avaliar.');
      return;
    }
    if (!name.trim()) {
      setSubmitError('Informe seu nome antes de enviar a avaliação.');
      return;
    }
    if (rating < 1 || rating > 5) {
      setSubmitError('Escolha uma nota de 1 a 5 estrelas.');
      return;
    }
    if (!comment.trim()) {
      setSubmitError('Escreva um comentário contando o que achou dos seus dindins.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create-review',
          orderId: selectedOrder.id,
                  name: name.trim(),
          rating,
          comment: comment.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Não foi possível enviar sua avaliação.');
      }

      if (data.review) {
        const nextReview = data.review as ProductReview;
        const nextList = [nextReview, ...reviews];
        hasLoadedOnceRef.current = true;
        lastSignatureRef.current = `${nextList.length}:${nextList[0]?.id ?? ''}:${nextList[0]?.createdAtTimestamp ?? 0}`;
        latestMetaRef.current = {
          ts: Number(nextList[0]?.createdAtTimestamp || 0),
          count: nextList.length,
        };
        setReviews(nextList);
        const avg =
          nextList.length > 0
            ? Number((nextList.reduce((sum, r) => sum + r.rating, 0) / nextList.length).toFixed(1))
            : 0;
        setAverageRating(avg);
        onOrderReviewed(selectedOrder.id, nextReview);
      }

      setComment('');
      setRating(5);
      setSubmitSuccess(
        data.pending
          ? 'Obrigado! Sua avaliação foi enviada e aparecerá após a aprovação da loja.'
          : 'Obrigado! Sua avaliação foi publicada e já está visível para todos.'
      );
      setTab('list');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Erro ao enviar avaliação.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeStars = hoverRating || rating;

  return (
    <div className="fixed inset-0 z-50 pt-[env(safe-area-inset-top)] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in">
      <div className="bg-white w-full max-w-xl max-h-[90dvh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-sheet-up">
        {/* Cabeçalho */}
        <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 text-white px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <MessageSquareHeart className="w-5 h-5 shrink-0" />
            <div className="min-w-0">
              <h2 className="font-extrabold text-base leading-tight">Central de Avaliações</h2>
              <p className="text-[11px] text-amber-50 truncate">
                {reviews.length > 0
                  ? `Média ★ ${averageRating.toFixed(1)} (${reviews.length} ${reviews.length === 1 ? 'avaliação' : 'avaliações'})`
                  : 'Avaliações reais de clientes que já pediram'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="bg-white/20 hover:bg-white/30 p-1.5 rounded-full transition-colors shrink-0"
            aria-label="Fechar central de avaliações"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Abas */}
        <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 p-1.5 gap-1.5">
          <button
            type="button"
            onClick={() => setTab('list')}
            className={`py-2 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              tab === 'list'
                ? 'bg-amber-500 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            <span>Avaliações</span>
            {reviews.length > 0 && (
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                  tab === 'list' ? 'bg-white/25 text-white' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {reviews.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('rate')}
            className={`py-2 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              tab === 'rate'
                ? 'bg-amber-500 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            <span>Avaliar Pedido</span>
            {pendingOrders.length > 0 ? (
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded-full font-extrabold ${
                  tab === 'rate' ? 'bg-white text-amber-600' : 'bg-rose-500 text-white'
                }`}
              >
                {pendingOrders.length}
              </span>
            ) : (
              <Lock className="w-3 h-3 opacity-70" />
            )}
          </button>
        </div>

        {/* Conteúdo com rolagem */}
        <div key={tab} className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 overflow-y-auto space-y-4 animate-tab-enter">
          {submitSuccess && tab === 'list' && (
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl p-3">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{submitSuccess}</span>
            </div>
          )}

          {tab === 'rate' ? (
            !selectedOrder ? (
              <div className="bg-slate-50 border border-slate-200 rounded-3xl p-5 text-center space-y-3">
                <div className="mx-auto w-12 h-12 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center">
                  <Lock className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-extrabold text-sm text-slate-800">
                    Avaliação disponível somente após o pedido entregue
                  </h3>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Para garantir avaliações reais, você só pode avaliar depois de finalizar um
                    pedido, receber e consumir seus dindins (status <strong>Entregue</strong>). A
                    avaliação ficará vinculada exatamente aos sabores ou combos que você pediu.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('list')}
                  className="bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs px-5 py-2.5 rounded-full transition-colors"
                >
                  Ver avaliações dos clientes
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {pendingOrders.length > 1 && (
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Qual pedido entregue você deseja avaliar?
                    </label>
                    <select
                      value={selectedOrder.id}
                      onChange={(e) => handleSelectOrder(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-400"
                    >
                      {pendingOrders.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.id} — {o.items.map((it) => `${it.quantity}x ${it.product.name}`).join(', ')}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Sabores / combos vinculados */}
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-amber-800">
                      Pedido {selectedOrder.id} • Sabores vinculados
                    </span>
                    <span className="text-[10px] font-bold bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">
                      Entregue
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedOrder.items.map((item) => {
                      const comboText = isCombo(item.product)
                        ? comboIncludes(item.product, products)
                        : '';
                      return (
                        <span
                          key={item.product.id}
                          className="bg-white border border-amber-200 text-slate-700 text-[11px] font-semibold px-2.5 py-1 rounded-full"
                        >
                          {item.quantity}x {item.product.name}
                          {comboText ? ` (${comboText})` : ''}
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Seu nome *</label>
                  <input
                    type="text"
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Digite seu nome"
                    className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                </div>

                {/* Seletor de 5 estrelas */}
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700">Sua nota (1 a 5 estrelas) *</span>
                    <span className="text-xs font-extrabold text-amber-600">
                      {activeStars}/5 — {STAR_LABELS[activeStars]}
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-2 py-1">
                    {[1, 2, 3, 4, 5].map((starValue) => {
                      const filled = starValue <= activeStars;
                      return (
                        <button
                          key={starValue}
                          type="button"
                          onClick={() => setRating(starValue)}
                          onMouseEnter={() => setHoverRating(starValue)}
                          onMouseLeave={() => setHoverRating(0)}
                          aria-label={`${starValue} ${starValue === 1 ? 'estrela' : 'estrelas'}`}
                          className="p-1.5 rounded-full transition-transform active:scale-90 hover:scale-110 focus:outline-none"
                        >
                          <Star
                            className={`w-8 h-8 transition-colors ${
                              filled
                                ? 'fill-amber-400 text-amber-400 drop-shadow-xs'
                                : 'text-slate-300'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Comentário sobre seu pedido *
                  </label>
                  <textarea
                    rows={4}
                    maxLength={1500}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="Conte o que achou da cremosidade, sabor, entrega..."
                    className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                </div>

                {submitError && (
                  <div className="flex items-center gap-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl p-3">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{submitError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full bg-gradient-to-r from-amber-500 to-rose-500 text-white font-extrabold py-3 rounded-full text-sm shadow-md active:scale-98 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Send className="w-4 h-4" />
                  <span>{submitting ? 'Publicando avaliação...' : 'Publicar avaliação'}</span>
                </button>
              </form>
            )
          ) : (
            <div className="space-y-3">
              {pendingOrders.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-amber-900">
                      Você tem {pendingOrders.length}{' '}
                      {pendingOrders.length === 1 ? 'pedido entregue aguardando avaliação!' : 'pedidos entregues aguardando avaliação!'}
                    </p>
                    <p className="text-[11px] text-amber-700">
                      Conte como foi sua experiência com suas 5 estrelas.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('rate')}
                    className="shrink-0 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs px-3.5 py-2 rounded-full transition-colors"
                  >
                    Avaliar agora
                  </button>
                </div>
              )}

              {loadingList ? (
                <p className="text-center text-xs text-slate-500 py-8">Carregando avaliações...</p>
              ) : reviews.length === 0 ? (
                <p className="text-center text-xs text-slate-500 py-8">
                  Ainda não há avaliações publicadas. Assim que um cliente receber seu pedido e avaliar, o comentário aparece aqui!
                </p>
              ) : (
                reviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-slate-800 break-words">{rev.name}</p>
                        <p className="text-[11px] text-slate-400">{rev.createdAt}</p>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0 bg-white border border-amber-200 px-2 py-1 rounded-full">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <Star
                            key={n}
                            className={`w-3.5 h-3.5 ${
                              n <= rev.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'
                            }`}
                          />
                        ))}
                        <span className="ml-1 text-[11px] font-extrabold text-amber-700">
                          {rev.rating}/5
                        </span>
                      </div>
                    </div>

                    {rev.items.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {rev.items.map((it, idx) => (
                          <span
                            key={`${it.productId}-${idx}`}
                            className="bg-rose-100 text-rose-700 text-[10px] font-bold px-2.5 py-0.5 rounded-full"
                          >
                            {it.quantity}x {it.productName}
                            {it.componentsSummary ? ` (${it.componentsSummary})` : ''}
                          </span>
                        ))}
                      </div>
                    )}

                    {rev.comment && (
                      <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed break-words">
                        {rev.comment}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
