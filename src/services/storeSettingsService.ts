import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import type { StoreSettings } from '../types';

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  open: true,
  closedMessage: 'Estamos fechados no momento! Voltamos em breve com dindins fresquinhos.',
};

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
      onData({
        open: d.open !== false,
        closedMessage:
          typeof d.closedMessage === 'string' && d.closedMessage.trim()
            ? d.closedMessage.trim()
            : DEFAULT_STORE_SETTINGS.closedMessage,
        updatedAt: Number(d.updatedAt || 0) || undefined,
      });
    },
    () => {
      // Erro de leitura não assume loja aberta silenciosamente (N14):
      // mantém o último estado conhecido e avisa a tela.
      onError?.();
    }
  );
}

export async function saveStoreSettings(settings: StoreSettings): Promise<void> {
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
