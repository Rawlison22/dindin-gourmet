import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { sendAlert, sendOrderEmail, sendTelegramAlert } from './_messages.js';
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

export async function verifyAdmin(authHeader) {
  const adminUid = (process.env.ADMIN_UID || process.env.VITE_ADMIN_UID || '').trim();
  if (!adminUid || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  try {
    const decoded = await getAuth(app()).verifyIdToken(authHeader.slice(7));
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
export const isOrderId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{3,40}$/.test(v);

export function clientIp(req) {
  const fwd = req?.headers?.['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : String(fwd || '')).split(',')[0].trim();
  return first || req?.headers?.['x-real-ip'] || req?.socket?.remoteAddress || 'unknown';
}

// Rate limit com janela deslizante no Firestore (coleção rate_limits; o ID do
// documento é hash da chave para não gravar IP/WhatsApp em texto puro).
// Falha aberta em erro do Firestore: indisponibilidade não pode travar a loja,
// e os demais freios (teto de itens, expiração) continuam valendo.
export async function checkRateLimit(db, key, { limit, windowMs, now = Date.now() }) {
  try {
    const docId = crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 48);
    const ref = db.collection('rate_limits').doc(docId);
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const hits = (snap.exists && Array.isArray(snap.data()?.hits) ? snap.data().hits : []).filter(
        (t) => now - t < windowMs
      );
      if (hits.length >= limit) return { ok: false, retryAfterMs: windowMs - (now - hits[0]) };
      tx.set(ref, { hits: [...hits, now], updatedAt: now });
      return { ok: true };
    });
  } catch (err) {
    console.error('checkRateLimit falhou (liberando):', err?.message || err);
    return { ok: true, degraded: true };
  }
}

// Valor pago (centavos) se a resposta do payment_check trouxer. A InfinitePay
// devolve amount/paid_amount em centavos; aceitamos também *_cents e decimal.
export function extractPaidAmountCents(data) {
  if (!data || typeof data !== 'object') return null;
  for (const field of ['paid_amount_cents', 'amount_cents']) {
    const v = Number(data[field]);
    if (Number.isInteger(v) && v > 0) return v;
  }
  for (const field of ['paid_amount', 'amount', 'total_amount', 'value']) {
    const v = Number(data[field]);
    if (Number.isFinite(v) && v > 0) {
      return Number.isInteger(v) ? v : Math.round(v * 100);
    }
  }
  return null;
}

export function makeDeps() {
  const firestore = getDb();
  const orders = firestore.collection('orders');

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
    // quando um e-mail/Telegram vai realmente sair (A19).
    consumeAlertQuota() {
      const ref = firestore.collection('alert_limits').doc('global');
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const now = Date.now();
        const hits = (snap.exists && Array.isArray(snap.data()?.hits) ? snap.data().hits : []).filter(
          (t) => now - t < 3600 * 1000
        );
        if (hits.length >= 60) return false;
        tx.set(ref, { hits: [...hits, now] });
        return true;
      });
    },
    allowAlert() {
      return this.consumeAlertQuota();
    },
    sendEmail: sendOrderEmail,
    sendTelegram: sendTelegramAlert,
    send: sendAlert,
    reclaimStock: (id) => reclaimStock(firestore, id),
    confirmPaidOrder: (id, opts) => confirmPaidOrder(firestore, id, opts),
    // Retorna { status: 'paid' | 'unpaid' | 'error', paidAmountCents }.
    // 'error' = não consegui conferir (rede/timeout/HTTP) — quem chama NÃO
    // deve tratar como não-pago (webhook responde não-2xx para retry, A4).
    async paymentCheck({ orderId, transactionNsu, slug }) {
      if (!HANDLE) {
        console.error('[paymentCheck] handle da InfinitePay não configurado');
        return { status: 'error', paidAmountCents: null };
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
          console.error('[paymentCheck] resposta inválida', res.status, JSON.stringify(data));
          return { status: 'error', paidAmountCents: null };
        }
        return {
          status: data.paid ? 'paid' : 'unpaid',
          paidAmountCents: data.paid ? extractPaidAmountCents(data) : null,
        };
      } catch (err) {
        console.error('[paymentCheck] Erro:', err);
        return { status: 'error', paidAmountCents: null };
      }
    },
  };
}
