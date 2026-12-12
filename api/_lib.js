import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { sendAlert } from './_messages.js';
import { reclaimStock } from './_stock.js';

const HANDLE = (process.env.INFINITEPAY_HANDLE || process.env.VITE_INFINITEPAY_HANDLE || '').replace(/^\$/, '').trim();

// Aceita o JSON puro ou em base64. Tolera aspas em volta e texto/cópia extra depois do "}" final
// (a chave de serviço não tem chaves aninhadas), que é um erro comum ao colar no painel da Vercel.
export function parseServiceAccount(rawValue) {
  let raw = String(rawValue || '').trim().replace(/^["']|["']$/g, '').trim();
  if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8').trim();
  const end = raw.indexOf('}');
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

// Confere se quem chamou é o administrador (token do login do Firebase + ADMIN_UID)
export async function verifyAdmin(authHeader) {
  const adminUid = process.env.ADMIN_UID || process.env.VITE_ADMIN_UID;
  if (!adminUid || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  try {
    const decoded = await getAuth(app()).verifyIdToken(authHeader.slice(7));
    return decoded.uid === adminUid;
  } catch {
    return false;
  }
}

export function readBody(req) {
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body || {};
}

export const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const isOrderId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{3,40}$/.test(v);

export function makeDeps() {
  const firestore = getFirestore(app());
  const orders = firestore.collection('orders');

  return {
    async getOrder(id) {
      const snap = await orders.doc(id).get();
      return snap.exists ? { ...snap.data(), id } : null;
    },
    async updateOrder(id, patch) {
      await orders.doc(id).update(patch);
    },
    // reserva o aviso: garante uma única mensagem por pedido, mesmo com chamadas simultâneas
    claim(id, key) {
      const ref = orders.doc(id);
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().notified?.[key]) return false;
        tx.update(ref, { [`notified.${key}`]: true });
        return true;
      });
    },
    async release(id, key) {
      await orders.doc(id).update({ [`notified.${key}`]: FieldValue.delete() });
    },
    // trava anti-abuso: no máximo 30 avisos por hora (evita encher o email com pedidos falsos)
    allowAlert() {
      const ref = firestore.collection('alert_limits').doc('global');
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const now = Date.now();
        const hits = (snap.exists ? snap.data().hits : []).filter((t) => now - t < 3600 * 1000);
        if (hits.length >= 30) return false;
        tx.set(ref, { hits: [...hits, now] });
        return true;
      });
    },
    send: sendAlert,
    reclaimStock: (id) => reclaimStock(firestore, id),
    async paymentCheck({ orderId, transactionNsu, slug }) {
      try {
        const res = await fetch('https://api.checkout.infinitepay.io/payment_check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ handle: HANDLE, order_nsu: orderId, transaction_nsu: transactionNsu, slug }),
          signal: AbortSignal.timeout(8000),
        });
        const data = await res.json().catch(() => ({}));
        return res.ok && data.paid === true;
      } catch {
        return false;
      }
    },
  };
}
