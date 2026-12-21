import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import { normalizeStoreSettings } from '../normalize';
import type { StoreSettings } from '../types';

export const DEFAULT_STORE_SETTINGS: StoreSettings = normalizeStoreSettings(null);

export function subscribeStoreSettings(
  onData: (settings: StoreSettings) => void,
  onError?: () => void
): Unsubscribe {
  if (!db) {
    onData(DEFAULT_STORE_SETTINGS);
    return () => {};
  }
  return onSnapshot(
    doc(db, 'settings', 'store'),
    (snap) => {
      if (!snap.exists()) {
        onData(DEFAULT_STORE_SETTINGS);
        return;
      }
      const d = snap.data() || {};
      if (typeof d.open !== 'boolean') {
        // Documento malformado: avisa em vez de assumir "aberta" (N14).
        onError?.();
      }
      // Campo scheduledDeliveryEnabled ausente = agendada disponível
      // (documento antigo ou regras ainda não publicadas não quebram a loja).
      onData(normalizeStoreSettings(d));
    },
    () => {
      // Erro de leitura não assume loja aberta silenciosamente (N14):
      // mantém o último estado conhecido e avisa a tela.
      onError?.();
    }
  );
}

// Abre/fecha a loja. Grava só os campos antigos de propósito: enquanto as
// firestore.rules novas não forem publicadas pelo dono, incluir o campo
// novo aqui faria até o abre/fecha ser recusado pelas regras antigas.
export async function saveStoreSettings(
  settings: Pick<StoreSettings, 'open' | 'closedMessage'>
): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await setDoc(
    doc(db, 'settings', 'store'),
    {
      open: settings.open,
      closedMessage: settings.closedMessage.trim() || DEFAULT_STORE_SETTINGS.closedMessage,
      updatedAt: Date.now(),
    },
    { merge: true }
  );
}

// Interruptor da entrega agendada (painel). Grava o documento completo para
// as regras validarem o conjunto; se as regras novas ainda não estiverem
// publicadas no Firebase, a escrita é recusada e o painel avisa — a loja
// continua vendendo com a agendada disponível, como hoje.
export async function saveScheduledDeliveryEnabled(
  enabled: boolean,
  current: StoreSettings
): Promise<void> {
  if (!db) throw new Error('Firebase não configurado');
  await setDoc(
    doc(db, 'settings', 'store'),
    {
      open: current.open,
      closedMessage: current.closedMessage.trim() || DEFAULT_STORE_SETTINGS.closedMessage,
      scheduledDeliveryEnabled: enabled,
      updatedAt: Date.now(),
    },
    { merge: true }
  );
}
