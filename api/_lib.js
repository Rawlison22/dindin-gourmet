import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { sendAlert, sendFeedbackEmail, sendOrderEmail, sendTelegramAlert } from './_messages.js';
import crypto from 'node:crypto';
import { confirmPaidOrder, reclaimStock } from './_stock.js';

const HANDLE = (process.env.INFINITEPAY_HANDLE || process.env.VITE_INFINITEPAY_HANDLE || '')
  .replace(/^\$/, '')
  .trim();

export function parseServiceAccount(rawValue) {
  let raw = String(rawValue || '').trim().replace(/^["']|["']$/g, '').trim();
  if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8').trim();
  const end = raw.lastIndexOf('}');
  if (raw.startsWith('{') && end !== -1) raw = raw.slice(0, end + 1);
  return JSON.parse(raw);
}

function app() {
  if (!getApps().length) {
    initializeApp({ credential: cert(parseServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
  return getApps()[0];
}

export function getDb() {
  return getFirestore(app());
}

// verifyIdToken com checkRevoked=true (N12): token revogado não vira admin.
// Só degrada para sem-revogação se o SDK nem suportar o argumento (erro não
// relacionado a auth); token revogado/inválido NUNCA cai no fallback.
export async function verifyIdTokenWithRevocation(auth, token) {
  try {
    return await auth.verifyIdToken(token, true);
  } catch (err) {
    const code = typeof err?.code === 'string' ? err.code : '';
    if (code.startsWith('auth/')) throw err;
    if (err instanceof TypeError || /checkRevoked|argument/i.test(String(err?.message || ''))) {
      console.warn('verifyIdToken sem suporte a checkRevoked, degradando:', err?.message || err);
      return auth.verifyIdToken(token);
    }
    throw err;
  }
}

export async function verifyAdmin(authHeader) {
  const adminUid = (process.env.ADMIN_UID || process.env.VITE_ADMIN_UID || '').trim();
  if (!adminUid || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  try {
    const decoded = await verifyIdTokenWithRevocation(getAuth(app()), authHeader.slice(7));
    return decoded.uid === adminUid;
  } catch {
    return false;
  }
}

export function readBody(req) {
  if (!req || !req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return typeof req.body === 'object' ? req.body : {};
}

export const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// Aceita PED- + 12+ chars cripto do front novo e IDs legados (D3/N4).
export const isOrderId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(v);

export function clientIp(req) {
  const fwd = req?.headers?.['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : String(fwd || '')).split(',')[0].trim();
  return first || req?.headers?.['x-real-ip'] || req?.socket?.remoteAddress || 'unknown';
}

// Rate limit com janela deslizante no Firestore (coleção rate_limits; o ID do
// documento é hash da chave para não gravar IP/WhatsApp em texto puro).
// - record:false só consulta (peek): usado no limite por WhatsApp, que conta
//   só pedidos CRIADOS (recordRateLimitHit depois da criação), para terceiros
//   não bloquearem a vítima com tentativas falsas (N2).
// - failClosed:true em erro do Firestore devolve ok:false+degraded. Usado na
//   criação de pedido: se o Firestore está falhando, a transação do pedido
//   provavelmente falharia também; melhor recusar com retry do que abrir a
//   porteira para travar estoque. Nos demais caminhos falha aberta.
export async function checkRateLimit(
  db,
  key,
  { limit, windowMs, now = Date.now(), record = true, failClosed = false }
) {
  try {
    const docId = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 48);
    const ref = db.collection('rate_limits').doc(docId);
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const hits = (snap.exists && Array.isArray(snap.data()?.hits) ? snap.data().hits : []).filter(
        (t) => now - t < windowMs
      );
      if (hits.length >= limit) return { ok: false, retryAfterMs: windowMs - (now - hits[0]) };
      if (record) tx.set(ref, { hits: [...hits, now], updatedAt: now });
      return { ok: true };
    });
  } catch (err) {
    console.error(
      failClosed ? 'checkRateLimit falhou (fechando):' : 'checkRateLimit falhou (liberando):',
      err?.message || err
    );
    return failClosed
      ? { ok: false, degraded: true, retryAfterMs: 60 * 1000 }
      : { ok: true, degraded: true };
  }
}

// Registra 1 hit sem conferir limite (ex.: pedido criado com sucesso).
export async function recordRateLimitHit(db, key, { windowMs, now = Date.now() }) {
  const docId = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 48);
  const ref = db.collection('rate_limits').doc(docId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const hits = (snap.exists && Array.isArray(snap.data()?.hits) ? snap.data().hits : []).filter(
      (t) => now - t < windowMs
    );
    tx.set(ref, { hits: [...hits, now], updatedAt: now });
    return { ok: true, count: hits.length + 1 };
  });
}

// Valores do payment_check em centavos. A InfinitePay devolve
// amount/paid_amount em centavos (inteiro); decimal com fração é tratado
// como reais e convertido. `amount` = valor do pedido; `paid_amount` pode
// ser maior no parcelado com juros (D1) — são campos DIFERENTES e não podem
// ser confundidos. Também extrai installments/capture_method (N5).
function centsField(data, fields) {
  for (const field of fields) {
    if (data[field] === undefined || data[field] === null || data[field] === '') continue;
    const v = Number(data[field]);
    if (Number.isFinite(v) && v > 0) {
      return Number.isInteger(v) ? v : Math.round(v * 100);
    }
  }
  return null;
}

export function extractPaymentDetails(data) {
  if (!data || typeof data !== 'object') {
    return { amountCents: null, paidAmountCents: null, installments: null, captureMethod: null };
  }
  const amountCents =
    centsField(data, ['amount_cents']) ??
    centsField(data, ['amount', 'total_amount', 'value']);
  const paidAmountCents =
    centsField(data, ['paid_amount_cents']) ?? centsField(data, ['paid_amount']);
  const inst = Number(data.installments ?? data.installment_count ?? data.parcelas);
  const captureRaw =
    data.capture_method ?? data.captureMethod ?? data.payment_method ?? data.method;
  return {
    amountCents,
    paidAmountCents,
    installments: Number.isInteger(inst) && inst >= 1 && inst <= 24 ? inst : null,
    captureMethod:
      typeof captureRaw === 'string' && captureRaw.trim()
        ? captureRaw.trim().slice(0, 40)
        : null,
  };
}

// Compatibilidade: valor efetivamente pago, ou o amount se só ele vier.
export function extractPaidAmountCents(data) {
  const { amountCents, paidAmountCents } = extractPaymentDetails(data);
  return paidAmountCents ?? amountCents;
}

const moneyLabel = (cents) =>
  `R$ ${(Number(cents || 0) / 100).toFixed(2).replace('.', ',')}`;

const ATTENTION_COPY = {
  refund_pending: 'Reembolso pendente',
  amount_mismatch: 'Valor pago divergente',
  paid_after_cancellation: 'Pagamento após cancelamento',
  paid_after_expiry_stock_shortage: 'Pago após expirar, sem estoque',
  coupon_reconsume_conflict: 'Conflito ao reconsumir cupom',
  coupon_missing_on_release: 'Cupom excluído/renomeado com uso pendente',
};

// Texto do alerta de atenção (D5): nunca "Pagamento Confirmado!" em
// divergência/reembolso. Função pura (testável).
export function buildAttentionAlert(order) {
  const reason = String(order?.attentionReason || 'needs_attention');
  const label = ATTENTION_COPY[reason] || 'Pedido precisa de atenção';
  // Encomenda: atenção/reembolso é pelo valor pago (sinal), não pelo total.
  const encPaidCents =
    order?.kind === 'encomenda' && Number(order?.encomenda?.paidCents) > 0
      ? Number(order.encomenda.paidCents)
      : 0;
  const amountCents =
    Number(order?.attentionAmountCents) > 0
      ? Number(order.attentionAmountCents)
      : Number(order?.refundPendingAmountCents) > 0
        ? Number(order.refundPendingAmountCents)
        : encPaidCents > 0
          ? encPaidCents
          : Math.round(Number(order?.total || 0) * 100);
  const title = `⚠ ${label} — ${order?.id || ''}`.trim();
  const body =
    `${order?.customer?.name || 'Cliente'} · ${moneyLabel(amountCents)}` +
    (reason === 'amount_mismatch'
      ? ` (total do pedido ${moneyLabel(Math.round(Number(order?.total || 0) * 100))})`
      : '') +
    '. Confira no painel antes de entregar/reembolsar.';
  return { reason, title, body, amountCents };
}

// Avisa o admin de uma atenção NOVA, com claim próprio por motivo (D5):
// atenção posterior com outro motivo avisa de novo; replay do mesmo motivo
// não repete. Cota global (S2): o e-mail consome aqui (canal 'payment' se
// deps.consumeAlertQuotaChannel existir, senão a cota legada); o push
// consome dentro de sendAdminPush (quotaChannel injetado por quem chama).
// Cota estourada libera o claim do e-mail para uma próxima tentativa.
export async function notifyAdminAttention(deps, order, { sendAdminPush } = {}) {
  const sent = [];
  const skipped = [];
  if (!order?.id || !order.needsAdminAttention || !order.attentionReason) {
    return { sent, skipped: ['sem_atencao'] };
  }
  const { reason, title, body } = buildAttentionAlert(order);
  const safeReason = reason.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
  const pushKey = `attention_${safeReason}_push`;
  const emailKey = `attention_${safeReason}_email`;
  const claimed = [];
  if (typeof sendAdminPush === 'function' && (await deps.claim(order.id, pushKey).catch(() => false))) {
    claimed.push(pushKey);
  }
  if (
    typeof deps.sendAttentionEmail === 'function' &&
    (await deps.claim(order.id, emailKey).catch(() => false))
  ) {
    claimed.push(emailKey);
  }
  if (claimed.length === 0) return { sent, skipped: ['ja_avisado'] };

  let emailWithinQuota = true;
  if (claimed.includes(emailKey)) {
    if (typeof deps.consumeAlertQuotaChannel === 'function') {
      emailWithinQuota = await deps
        .consumeAlertQuotaChannel('payment')
        .catch(() => true);
    } else {
      const consume = deps.consumeAlertQuota || deps.allowAlert;
      emailWithinQuota =
        typeof consume === 'function' ? await consume.call(deps).catch(() => false) : true;
    }
    if (!emailWithinQuota) {
      await deps.release(order.id, emailKey).catch(() => {});
      skipped.push('limite_por_hora');
    }
  }

  if (claimed.includes(pushKey)) {
    const res = await sendAdminPush({
      title,
      body,
      url: `/admin?adminOrder=${encodeURIComponent(order.id)}`,
      tag: `admin-attention-${order.id}-${safeReason}`,
    }).catch(() => ({ ok: false }));
    if (res?.ok) sent.push('attention_push');
    else await deps.release(order.id, pushKey).catch(() => {});
  }
  if (claimed.includes(emailKey) && emailWithinQuota) {
    const res = await deps
      .sendAttentionEmail({ subject: title, text: `${body}\n\nPedido: ${order.id}\nMotivo: ${reason}` })
      .catch(() => ({ ok: false }));
    if (res?.ok) sent.push('attention_email');
    else await deps.release(order.id, emailKey).catch(() => {});
  }
  return { sent, skipped };
}

// D8: só cancela por falha de link quando é a PRIMEIRA criação, a falha é
// definitiva (InfinitePay recusou; timeout/rede é ambíguo) e nenhum link
// existe/pode existir. Replay nunca cancela pedido pagável.
export function shouldCancelAfterLinkFailure({ isReplay, order, error } = {}) {
  if (isReplay) return false;
  if (order?.checkoutUrl || order?.checkoutLinkState === 'created') return false;
  if (order?.paidVerified) return false;
  return error?.definitive === true;
}

export function makeDeps() {
  const firestore = getDb();
  const orders = firestore.collection('orders');
  // Ponte D1/N5: guarda os detalhes do último payment_check por pedido para
  // o confirmPaidOrder receber amount/installments/capture_method mesmo se
  // quem chama (_notify) só repassar paidAmountCents.
  const lastPaymentDetails = new Map();

  return {
    async getOrder(id) {
      const snap = await orders.doc(id).get();
      return snap.exists ? { ...snap.data(), id } : null;
    },
    async updateOrder(id, patch) {
      await orders.doc(id).set(patch, { merge: true });
    },
    claim(id, key) {
      const ref = orders.doc(id);
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data()?.notified?.[key]) return false;
        const data = snap.data() || {};
        if (['Cancelado', 'Expirado'].includes(data.status) && !data.needsAdminAttention) return false;
        tx.set(ref, { notified: { [key]: true } }, { merge: true });
        return true;
      });
    },
    async release(id, key) {
      await orders.doc(id).set({ notified: { [key]: FieldValue.delete() } }, { merge: true });
    },
    // Consome 1 slot da cota global de alertas (60/h). Só deve ser chamado
    // quando um e-mail/push/Telegram vai realmente sair (A19/S2). Erro do
    // Firestore = sem cota (fail-closed do alerta, nunca da venda — N2).
    async consumeAlertQuota() {
      const ref = firestore.collection('alert_limits').doc('global');
      try {
        return await firestore.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const now = Date.now();
          const hits = (snap.exists && Array.isArray(snap.data()?.hits) ? snap.data().hits : []).filter(
            (t) => now - t < 3600 * 1000
          );
          if (hits.length >= 60) return false;
          tx.set(ref, { hits: [...hits, now] });
          return true;
        });
      } catch (err) {
        console.error('consumeAlertQuota falhou (sem alerta):', err?.message || err);
        return false;
      }
    },
    allowAlert() {
      return this.consumeAlertQuota();
    },
    sendEmail: sendOrderEmail,
    sendAttentionEmail: sendFeedbackEmail,
    sendTelegram: sendTelegramAlert,
    send: sendAlert,
    reclaimStock: (id) => reclaimStock(firestore, id),
    confirmPaidOrder: (id, opts = {}) => {
      const stashed = lastPaymentDetails.get(id) || {};
      lastPaymentDetails.delete(id);
      return confirmPaidOrder(firestore, id, {
        amountCents: opts.amountCents ?? stashed.amountCents ?? null,
        paidAmountCents: opts.paidAmountCents ?? stashed.paidAmountCents ?? null,
        installments: opts.installments ?? stashed.installments ?? null,
        captureMethod: opts.captureMethod ?? stashed.captureMethod ?? null,
        ...(opts.now ? { now: opts.now } : {}),
      });
    },
    // Retorna { status: 'paid'|'unpaid'|'error', amountCents, paidAmountCents,
    // installments, captureMethod }. 'error' = não consegui conferir
    // (rede/timeout/HTTP) — quem chama NÃO deve tratar como não-pago
    // (webhook responde não-2xx para retry, A4).
    async paymentCheck({ orderId, transactionNsu, slug }) {
      const empty = {
        amountCents: null,
        paidAmountCents: null,
        installments: null,
        captureMethod: null,
      };
      if (!HANDLE) {
        console.error('[paymentCheck] handle da InfinitePay não configurado');
        return { status: 'error', ...empty };
      }
      try {
        const res = await fetch('https://api.checkout.infinitepay.io/payment_check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            handle: HANDLE,
            order_nsu: orderId,
            transaction_nsu: transactionNsu,
            slug,
          }),
          signal: AbortSignal.timeout(8000),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || typeof data.paid !== 'boolean') {
          console.error('[paymentCheck] resposta inválida', res.status);
          return { status: 'error', ...empty };
        }
        const details = data.paid ? extractPaymentDetails(data) : empty;
        if (data.paid && orderId) lastPaymentDetails.set(orderId, details);
        return { status: data.paid ? 'paid' : 'unpaid', ...details };
      } catch (err) {
        console.error('[paymentCheck] Erro:', err);
        return { status: 'error', ...empty };
      }
    },
  };
}
