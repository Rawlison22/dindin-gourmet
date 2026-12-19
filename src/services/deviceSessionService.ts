import { normalizeProfile } from '../normalize';
import type { CustomerProfile } from '../types';

// Sessão do cliente (S1): a identidade é SOMENTE o cookie HttpOnly assinado
// emitido pelo servidor (/api/device-session), que não devolve mais guestId
// em JSON (só { ok, profile? }). O front não guarda guestId em lugar nenhum
// (localStorage, cookie JS, IndexedDB ou Cache) e não depende dele.
// O perfil ("lembrar de mim") só é persistido neste aparelho e sincronizado
// com consentimento de cookies; sem aceite, nada disso fica salvo.

const GUEST_KEY = 'dindin_guest_id';
const PROFILE_KEY = 'dindin_customer_profile';
const IDB_NAME = 'dindin_device_db';
const IDB_STORE = 'kv';
const CACHE_NAME = 'dindin-device-v1';
const CACHE_GUEST_PATH = '/__dindin_device_gid__';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      if (value === null || value === undefined) tx.objectStore(IDB_STORE).delete(key);
      else tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

// Apaga resquícios de versões antigas que guardavam guestId fora do cookie
// HttpOnly (localStorage, cookie JS, IndexedDB e Cache Storage).
export async function clearLegacyGuestIdArtifacts(): Promise<void> {
  try {
    localStorage.removeItem(GUEST_KEY);
  } catch {
    // ignore
  }
  try {
    if (typeof document !== 'undefined') {
      document.cookie = `${GUEST_KEY}=; Path=/; Max-Age=0; SameSite=Lax`;
    }
  } catch {
    // ignore
  }
  await idbSet(GUEST_KEY, null);
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      await cache.delete(CACHE_GUEST_PATH);
    }
  } catch {
    // ignore
  }
}

// Mantido por compatibilidade: não coletamos fingerprint (privacidade).
export function collectDeviceInfo(): Record<string, never> {
  return {};
}

export async function readPersistedProfile(allowed: boolean): Promise<CustomerProfile | null> {
  if (!allowed) return null;
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) return normalizeProfile(JSON.parse(raw));
  } catch {
    // dado malformado não derruba a loja (N1)
  }
  const fromIdb = await idbGet<unknown>(PROFILE_KEY);
  return fromIdb ? normalizeProfile(fromIdb) : null;
}

// Sem consentimento (allowed=false) o perfil NUNCA é persistido — e qualquer
// cópia antiga é removida.
export async function persistProfileLocally(
  profile: CustomerProfile | null,
  allowed: boolean
): Promise<void> {
  const toSave = allowed && profile ? normalizeProfile(profile) : null;
  try {
    if (toSave) localStorage.setItem(PROFILE_KEY, JSON.stringify(toSave));
    else localStorage.removeItem(PROFILE_KEY);
  } catch {
    // ignore quota
  }
  await idbSet(PROFILE_KEY, toSave);
}

export interface ResolvedDeviceSession {
  ok: boolean;
  profile: CustomerProfile | null;
}

let inFlightResolve: Promise<ResolvedDeviceSession> | null = null;

// Garante/renova a sessão (cookie HttpOnly) no servidor. A resposta não traz
// guestId; o perfil do servidor só é usado/persistido com consentimento.
export async function resolveDeviceSession(
  allowPersistProfile = false
): Promise<ResolvedDeviceSession> {
  if (inFlightResolve) return inFlightResolve;
  inFlightResolve = (async () => {
    void clearLegacyGuestIdArtifacts();
    const savedProfile = await readPersistedProfile(allowPersistProfile);
    try {
      const res = await fetch('/api/device-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          profile?: unknown;
        } | null;
        const serverProfile =
          allowPersistProfile && data?.profile ? normalizeProfile(data.profile) : null;
        return { ok: true, profile: serverProfile || savedProfile || null };
      }
    } catch {
      // offline/sem API: segue sem sessão; o checkout tenta de novo
    }
    return { ok: false, profile: savedProfile || null };
  })().finally(() => {
    inFlightResolve = null;
  });
  return inFlightResolve;
}

// Sincroniza o perfil "lembrar de mim" com a sessão do cookie. Sem
// consentimento, não persiste local nem envia perfil (só limpa, se pedido).
export async function syncDeviceSessionProfile(
  profile: CustomerProfile | null,
  allowPersistProfile = false
): Promise<void> {
  await persistProfileLocally(profile, allowPersistProfile);
  if (profile && !allowPersistProfile) return;
  try {
    await fetch('/api/device-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        profile ? { profile: normalizeProfile(profile) } : { clearProfile: true }
      ),
    });
  } catch {
    // silencioso
  }
}
