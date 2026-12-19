import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ImagePlus,
  MessageSquareWarning,
  Send,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';

export interface FeedbackItem {
  id: string;
  name: string;
  issues: string[];
  description: string;
  rating: number;
  attachmentPreview?: string;
  attachmentName?: string;
  attachmentType?: string;
  stillHappeningCount: number;
  resolvedCount: number;
  emailSentOnConfirm?: boolean;
  createdAt: string;
}

const SUGGESTED_ISSUES = [
  'Cálculo de frete / CEP incorreto',
  'Erro ao finalizar pedido / pagamento (PIX ou Cartão)',
  'Produto com estoque errado ou indisponível',
  'Botão que não funciona ou tela travando',
  'Problema visual no celular / layout quebrado',
  'Demora ou falha nas notificações do pedido',
];

const SAD_EMOJIS = ['😢', '😟', '😞', '🥺', '😥'];
const HAPPY_EMOJIS = ['😄', '🥳', '😊', '🎉', '😁', '✨'];

interface FeedbackModalProps {
  open: boolean;
  onClose: () => void;
  defaultName?: string;
}

export const FeedbackModal: React.FC<FeedbackModalProps> = ({
  open,
  onClose,
  defaultName = '',
}) => {
  const [tab, setTab] = useState<'report' | 'list'>('report');
  const [name, setName] = useState(defaultName);
  const [nameEdited, setNameEdited] = useState(false);
  const effectiveName = nameEdited ? name : (name || defaultName);
  const [selectedIssues, setSelectedIssues] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [rating, setRating] = useState<number>(10);
  const [attachmentDataUrl, setAttachmentDataUrl] = useState<string>('');
  const [attachmentName, setAttachmentName] = useState<string>('');
  const [attachmentType, setAttachmentType] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');

  const [feedbacks, setFeedbacks] = useState<FeedbackItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);

  // Controle por carregamento de página: quais feedbacks já foram votados nesta sessão/página
  const [votedMap, setVotedMap] = useState<Record<string, 'yes' | 'no'>>({});
  // Controle de qual feedback está exibindo a explosão animada no momento (apenas 1x por clique)
  const [burstState, setBurstState] = useState<
    Record<string, { type: 'yes' | 'no'; key: number } | undefined>
  >({});
  // Aviso temporário da carinha triste ao clicar em Sim
  const [sadBannerId, setSadBannerId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetch('/api/feedback')
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (active && ok && Array.isArray(data.feedbacks)) {
          setFeedbacks(
            (data.feedbacks as unknown[])
              .filter(
                (f): f is Record<string, unknown> =>
                  typeof f === 'object' && f !== null && !Array.isArray(f)
              )
              .map((f) => ({
                id: String(f.id || ''),
                name: String(f.name || 'Cliente'),
                issues: Array.isArray(f.issues) ? f.issues.map(String) : [],
                description: String(f.description || ''),
                rating: Number(f.rating) || 0,
                attachmentPreview:
                  typeof f.attachmentPreview === 'string' ? f.attachmentPreview : undefined,
                attachmentName:
                  typeof f.attachmentName === 'string' ? f.attachmentName : undefined,
                attachmentType:
                  typeof f.attachmentType === 'string' ? f.attachmentType : undefined,
                stillHappeningCount: Number(f.stillHappeningCount) || 0,
                resolvedCount: Number(f.resolvedCount) || 0,
                emailSentOnConfirm: f.emailSentOnConfirm === true,
                createdAt: String(f.createdAt || ''),
              }))
              .filter((f) => f.id)
          );
        }
      })
      .catch(() => {
        // silencioso
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => {
      active = false;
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

  const toggleIssue = (issue: string) => {
    setSelectedIssues((prev) =>
      prev.includes(issue) ? prev.filter((i) => i !== issue) : [...prev, issue]
    );
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3.5 * 1024 * 1024) {
      setSubmitError('O arquivo de imagem ou vídeo deve ter no máximo 3,5 MB.');
      e.target.value = '';
      return;
    }
    setSubmitError('');
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachmentDataUrl(reader.result);
        setAttachmentName(file.name);
        setAttachmentType(file.type);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccess('');

    if (!effectiveName.trim()) {
      setSubmitError('Digite seu nome antes de enviar.');
      return;
    }
    if (!description.trim() && selectedIssues.length === 0) {
      setSubmitError('Selecione ao menos um item da lista ou descreva o erro.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          name: effectiveName.trim(),
          issues: selectedIssues,
          description: description.trim(),
          rating,
          attachmentDataUrl,
          attachmentName,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Não foi possível enviar o relatório.');
      }

      if (data.feedback) {
        if (data.feedback?.id) setFeedbacks((prev) => [data.feedback, ...prev]);
      }
      setSelectedIssues([]);
      setDescription('');
      setRating(10);
      setAttachmentDataUrl('');
      setAttachmentName('');
      setAttachmentType('');
      setSubmitSuccess('Relatório enviado com sucesso para o administrador!');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Erro ao enviar.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVote = async (feedbackId: string, vote: 'yes' | 'no') => {
    const currentVote = votedMap[feedbackId];
    // Evita cliques repetidos no mesmo botão durante o mesmo carregamento de página
    if (currentVote === vote) return;
    // Se já clicou em "Não", bloqueia novas animações; se clicou em "Sim", permite trocar para "Não" caso tenha marcado errado
    if (currentVote === 'no') return;

    setVotedMap((prev) => ({ ...prev, [feedbackId]: vote }));
    setBurstState((prev) => ({
      ...prev,
      [feedbackId]: { type: vote, key: Date.now() },
    }));

    if (vote === 'yes') {
      setSadBannerId(feedbackId);
      window.setTimeout(() => {
        setSadBannerId((curr) => (curr === feedbackId ? null : curr));
      }, 3600);
    } else {
      setSadBannerId((curr) => (curr === feedbackId ? null : curr));
    }

    // Limpa o elemento visual da explosão após terminar a animação (1x)
    window.setTimeout(() => {
      setBurstState((prev) => ({ ...prev, [feedbackId]: undefined }));
    }, 1100);

    try {
      await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'vote',
          feedbackId,
          vote,
        }),
      });
      setFeedbacks((prev) =>
        prev.map((item) =>
          item.id === feedbackId
            ? {
                ...item,
                stillHappeningCount:
                  vote === 'yes' ? item.stillHappeningCount + 1 : item.stillHappeningCount,
                resolvedCount: vote === 'no' ? item.resolvedCount + 1 : item.resolvedCount,
                emailSentOnConfirm: vote === 'yes' ? true : item.emailSentOnConfirm,
              }
            : item
        )
      );
    } catch {
      // silencioso
    }
  };

  const getRatingBadge = (val: number) => {
    if (val >= 8) return { text: 'Está Ótimo', color: 'text-emerald-600 bg-emerald-50 border-emerald-200' };
    if (val >= 4) return { text: 'Pode Melhorar', color: 'text-amber-600 bg-amber-50 border-amber-200' };
    return { text: 'Está Péssimo', color: 'text-rose-600 bg-rose-50 border-rose-200' };
  };

  const activeBadge = getRatingBadge(rating);

  return (
    <div className="fixed inset-0 z-50 pt-[env(safe-area-inset-top)] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in">
      <style>{`
        @keyframes emojiPopFade {
          0% { transform: translate(0, 0) scale(0.5); opacity: 1; }
          70% { opacity: 1; }
          100% { transform: translate(var(--tx), var(--ty)) scale(1.35); opacity: 0; }
        }
        @keyframes sadNoticePop {
          0% { transform: scale(0.9); opacity: 0; }
          15% { transform: scale(1); opacity: 1; }
          85% { transform: scale(1); opacity: 1; }
          100% { transform: scale(0.95); opacity: 0; }
        }
      `}</style>

      <div className="bg-white w-full max-w-xl max-h-[90dvh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-sheet-up">
        {/* Cabeçalho */}
        <div className="bg-gradient-to-r from-rose-500 via-pink-500 to-orange-500 text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <MessageSquareWarning className="w-5 h-5 shrink-0" />
            <div>
              <h2 className="font-extrabold text-base leading-tight">Central de Erros e Avaliações</h2>
              <p className="text-[11px] text-pink-100">Sua opinião ajuda a melhorar nosso atendimento</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="bg-white/20 hover:bg-white/30 p-1.5 rounded-full transition-colors"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Abas */}
        <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 p-1.5 gap-1.5">
          <button
            type="button"
            onClick={() => setTab('report')}
            className={`py-2 rounded-2xl text-xs font-bold transition-all ${
              tab === 'report'
                ? 'bg-rose-500 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            Informar um Erro
          </button>
          <button
            type="button"
            onClick={() => setTab('list')}
            className={`py-2 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              tab === 'list'
                ? 'bg-rose-500 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            <span>Avaliações</span>
            {feedbacks.length > 0 && (
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                  tab === 'list' ? 'bg-white/25 text-white' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {feedbacks.length}
              </span>
            )}
          </button>
        </div>

        {/* Conteúdo com rolagem */}
        <div key={tab} className="p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 overflow-y-auto space-y-4 animate-tab-enter">
          {tab === 'report' ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Seu nome *</label>
                <input
                  type="text"
                  maxLength={80}
                  value={effectiveName}
                  onChange={(e) => {
                    setNameEdited(true);
                    setName(e.target.value);
                  }}
                  placeholder="Digite seu nome"
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-400"
                />
              </div>

              <div>
                <p className="text-xs font-bold text-slate-700 mb-2">
                  Sugestões rápidas (marque o que aconteceu):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {SUGGESTED_ISSUES.map((issue) => {
                    const checked = selectedIssues.includes(issue);
                    return (
                      <label
                        key={issue}
                        className={`flex items-start gap-2 p-2.5 rounded-2xl border text-xs cursor-pointer transition-all ${
                          checked
                            ? 'bg-rose-50 border-rose-300 text-rose-800 font-semibold'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleIssue(issue)}
                          className="mt-0.5 accent-rose-500"
                        />
                        <span>{issue}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Descreva o erro ou detalhe o que aconteceu *
                </label>
                <textarea
                  rows={4}
                  maxLength={2000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Explique aqui o erro encontrado, CEP digitado, botão ou tela onde aconteceu..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-400"
                />
              </div>

              {/* Anexo de imagem ou vídeo */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Anexar print ou vídeo (opcional, até 3,5 MB)
                </label>
                <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-rose-400 rounded-2xl p-3 text-xs font-semibold text-slate-600 cursor-pointer bg-slate-50 transition-colors">
                  <ImagePlus className="w-4 h-4 text-rose-500" />
                  <span>{attachmentName ? `Arquivo: ${attachmentName}` : 'Clique para anexar imagem ou vídeo'}</span>
                  <input
                    type="file"
                    accept="image/*,video/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
                {attachmentDataUrl && attachmentType.startsWith('image/') && (
                  <div className="mt-2 relative inline-block">
                    <img
                      src={attachmentDataUrl}
                      alt="Prévia do anexo"
                      className="max-h-28 rounded-xl border border-slate-200"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setAttachmentDataUrl('');
                        setAttachmentName('');
                        setAttachmentType('');
                      }}
                      className="absolute -top-2 -right-2 bg-slate-800 text-white rounded-full p-1"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              {/* Escala horizontal de 0 a 10 */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Nota para o restante do site:
                  </span>
                  <span className={`text-xs font-extrabold px-2.5 py-0.5 rounded-full border ${activeBadge.color}`}>
                    {rating} / 10 — {activeBadge.text}
                  </span>
                </div>

                <input
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={rating}
                  onChange={(e) => setRating(Number(e.target.value))}
                  className="w-full accent-rose-500 cursor-pointer"
                />

                <div className="flex justify-between text-[11px] font-semibold text-slate-500 pt-0.5">
                  <div className="text-left">
                    <span className="block font-extrabold text-rose-600">0</span>
                    <span>Está Péssimo</span>
                  </div>
                  <div className="text-center">
                    <span className="block font-extrabold text-amber-600">5</span>
                    <span>Pode Melhorar</span>
                  </div>
                  <div className="text-right">
                    <span className="block font-extrabold text-emerald-600">10</span>
                    <span>Está Ótimo</span>
                  </div>
                </div>
              </div>

              {submitError && (
                <div className="flex items-center gap-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-2xl p-3">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              {submitSuccess && (
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl p-3">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{submitSuccess}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full bg-gradient-to-r from-rose-500 to-orange-500 text-white font-extrabold py-3 rounded-full text-sm shadow-md active:scale-98 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Send className="w-4 h-4" />
                <span>{submitting ? 'Enviando relatório...' : 'Enviar relatório'}</span>
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              {loadingList ? (
                <p className="text-center text-xs text-slate-500 py-8">Carregando feedbacks...</p>
              ) : feedbacks.length === 0 ? (
                <p className="text-center text-xs text-slate-500 py-8">
                  Nenhum erro relatado ainda. Se notar algo, envie na aba ao lado!
                </p>
              ) : (
                feedbacks.map((fb) => {
                  const userVote = votedMap[fb.id];
                  const burst = burstState[fb.id];
                  const badge = getRatingBadge(fb.rating);

                  return (
                    <div
                      key={fb.id}
                      className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5 relative overflow-hidden"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="font-bold text-sm text-slate-800">{fb.name}</p>
                          <p className="text-[11px] text-slate-400">{fb.createdAt}</p>
                        </div>
                        <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${badge.color}`}>
                          Nota {fb.rating}/10 ({badge.text})
                        </span>
                      </div>

                      {fb.issues.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {fb.issues.map((iss) => (
                            <span
                              key={iss}
                              className="bg-rose-100 text-rose-700 text-[10px] font-bold px-2 py-0.5 rounded-full"
                            >
                              {iss}
                            </span>
                          ))}
                        </div>
                      )}

                      {fb.description && (
                        <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed">
                          {fb.description}
                        </p>
                      )}

                      {fb.attachmentPreview && (
                        <img
                          src={fb.attachmentPreview}
                          alt="Anexo do feedback"
                          className="max-h-36 rounded-xl border border-slate-200"
                        />
                      )}

                      {/* Pergunta: Ainda está com esse problema? */}
                      <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 relative">
                        <span className="text-xs font-bold text-slate-700">
                          Ainda está com esse problema?
                        </span>

                        <div className="flex items-center gap-2 relative">
                          {/* Explosão de emojis ao clicar (executa 1 vez por clique) */}
                          {burst && (
                            <div
                              key={burst.key}
                              className="pointer-events-none absolute inset-0 flex items-center justify-center z-20"
                            >
                              {(burst.type === 'yes' ? SAD_EMOJIS : HAPPY_EMOJIS).map((em, idx) => {
                                const angle = (idx / 5) * Math.PI * 2;
                                const tx = `${Math.round(Math.cos(angle) * 48)}px`;
                                const ty = `${Math.round(Math.sin(angle) * 38 - 14)}px`;
                                return (
                                  <span
                                    key={idx}
                                    style={
                                      {
                                        '--tx': tx,
                                        '--ty': ty,
                                        animation: 'emojiPopFade 0.95s ease-out forwards',
                                      } as React.CSSProperties
                                    }
                                    className="absolute text-lg select-none"
                                  >
                                    {em}
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          {/* Botão Sim: desaparece quando clicado */}
                          {userVote !== 'yes' && userVote !== 'no' && (
                            <button
                              type="button"
                              onClick={() => handleVote(fb.id, 'yes')}
                              className="inline-flex items-center gap-1 bg-amber-100 hover:bg-amber-200 text-amber-800 font-bold text-xs px-3 py-1.5 rounded-full transition-all active:scale-90"
                            >
                              <ThumbsUp className="w-3.5 h-3.5" />
                              <span>👍 Sim</span>
                            </button>
                          )}

                          {/* Botão Não: continua disponível mesmo se "Sim" foi clicado (caso tenha marcado errado) */}
                          {userVote !== 'no' && (
                            <button
                              type="button"
                              onClick={() => handleVote(fb.id, 'no')}
                              className="inline-flex items-center gap-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 font-bold text-xs px-3 py-1.5 rounded-full transition-all active:scale-90"
                            >
                              <ThumbsDown className="w-3.5 h-3.5" />
                              <span>👎 Não</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Carinha triste + aviso temporário quando clica em Sim */}
                      {sadBannerId === fb.id && (
                        <div
                          style={{ animation: 'sadNoticePop 3.5s ease-in-out forwards' }}
                          className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-3 py-2 text-xs font-semibold flex items-center gap-2"
                        >
                          <span className="text-base">😢</span>
                          <span>O Administrador foi informado</span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
