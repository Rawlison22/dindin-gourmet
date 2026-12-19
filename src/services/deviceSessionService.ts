import type { CustomerProfile } from '../types';

// Sessão do cliente (correções C2/C3): a identidade é o cookie HttpOnly
// assinado emitido pelo servidor (/api/device-session). O guestId guardado
// localmente é só um rótulo para a UI — nunca é enviado como prova, e não
// coletamos mais fingerprint detalhado do aparelho (WebGL/tela/cores etc.).
// IDs legados (formato fraco CLI- + 6 caracteres) são descartados.

const GUEST_KEY = 'dindin_guest_id';
const PROFILE_KEY = 'dindin_customer_profile';
const IDB_NAME = 'dindin_device_db';
const IDB_STORE = 'kv';
const CACHE_NAME = 'dindin-device-v1';
const CACHE_GUEST_PATH = '/__dindin_device_gid__';
const ONE_YEAR_SEC = 60 * 60 * 24 * 365;
// Formato forte emitido pelo servidor: CLI- + 32 hex maiúsculos (128 bits)
const GUEST_ID_RE = /^CLI-[0-9A-F]{32}$/;

function isValidGuestId(v: unknown): v is string {
  return typeof v === 'string' && GUEST_ID_RE.test(v.trim());
}

// Fallback apenas para uso offline/sem API: gera ID forte local, mas ele NÃO
// é prova de identidade (sem cookie assinado o servidor ignora).
function generateLocalGuestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `CLI-${hex}`;
}

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  try {
    const prefix = `${name}=`;
    for (const part of document.cookie.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
  } catch {
    // ignore
  }
  return '';
}

function writeCookie(name: string, value: string): void {
  if (typeof document === 'undefined') return;
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${ONE_YEAR_SEC}; SameSite=Lax${secure}`;
  } catch {
    // ignore
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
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
      if (value === null || value === undefined) {
        tx.objectStore(IDB_STORE).delete(key);
      } else {
        tx.objectStore(IDB_STORE).put(value, key);
      }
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

async function cacheGetGuestId(): Promise<string> {
  if (typeof caches === 'undefined') return '';
  try {
    const cache = await caches.open(CACHE_NAME);
    const match = await cache.match(CACHE_GUEST_PATH);
    if (!match) return '';
    const text = (await match.text()).trim();
    return isValidGuestId(text) ? text : '';
  } catch {
    return '';
  }
}

async function cacheSetGuestId(guestId: string): Promise<void> {
  if (typeof caches === 'undefined' || !isValidGuestId(guestId)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(CACHE_GUEST_PATH, new Response(guestId));
  } catch {
    // ignore
  }
}

// Mantido por compatibilidade (orderService ainda envia deviceInfo), mas não
// coletamos mais fingerprint: retorna vazio de propósito (privacidade, C3).
export function collectDeviceInfo(): Record<string, never> {
  return {};
}

export function getLocalGuestIdSync(): string {
  if (typeof window === 'undefined') return '';
  try {
    const ls = localStorage.getItem(GUEST_KEY);
    if (isValidGuestId(ls)) return ls.trim();
    // ID legado/fraco salvo: descarta para não ser usado como identidade
    if (ls) localStorage.removeItem(GUEST_KEY);
  } catch {
    // ignore
  }
  const ck = readCookie(GUEST_KEY);
  if (isValidGuestId(ck)) {
    try {
      localStorage.setItem(GUEST_KEY, ck.trim());
    } catch {
      // ignore
    }
    return ck.trim();
  }
  return '';
}

export async function persistGuestIdLocally(guestId: string): Promise<void> {
  if (!isValidGuestId(guestId)) return;
  try {
    localStorage.setItem(GUEST_KEY, guestId);
  } catch {
    // ignore
  }
  writeCookie(GUEST_KEY, guestId);
  await Promise.all([idbSet(GUEST_KEY, guestId), cacheSetGuestId(guestId)]);
}

export async function readPersistedProfile(allowed: boolean): Promise<CustomerProfile | null> {
  if (!allowed) return null;
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) return JSON.parse(raw) as CustomerProfile;
  } catch {
    // ignore
  }
  return await idbGet<CustomerProfile>(PROFILE_KEY);
}

export async function persistProfileLocally(profile: CustomerProfile | null): Promise<void> {
  try {
    if (profile) {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } else {
      localStorage.removeItem(PROFILE_KEY);
    }
  } catch {
    // ignore
  }
  await idbSet(PROFILE_KEY, profile);
}

export interface ResolvedDeviceSession {
  guestId: string;
  profile: CustomerProfile | null;
}

let inFlightResolve: Promise<ResolvedDeviceSession> | null = null;

// O parâmetro é mantido por compatibilidade com o App, mas NÃO é enviado ao
// servidor como prova: quem manda é o cookie assinado (ou uma sessão nova).
export async function resolveDeviceSession(
  _knownGuestId?: string
): Promise<ResolvedDeviceSession> {
  if (inFlightResolve) return inFlightResolve;

  inFlightResolve = (async () => {
    const savedProfile = await idbGet<CustomerProfile>(PROFILE_KEY);

    try {
      const res = await fetch('/api/device-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as { guestId?: string; profile?: CustomerProfile | null };
        if (isValidGuestId(data?.guestId)) {
          await persistGuestIdLocally(data.guestId);
          return {
            guestId: data.guestId,
            profile: data.profile || savedProfile || null,
          };
        }
      }
    } catch {
      // fallback local caso esteja offline ou sem API
    }

    let fallbackId = getLocalGuestIdSync();
    if (!fallbackId) {
      const [fromIdb, fromCache] = await Promise.all([
        idbGet<string>(GUEST_KEY),
        cacheGetGuestId(),
      ]);
      if (isValidGuestId(fromIdb)) fallbackId = fromIdb.trim();
      else if (isValidGuestId(fromCache)) fallbackId = fromCache;
    }
    if (!fallbackId) fallbackId = generateLocalGuestId();
    await persistGuestIdLocally(fallbackId);
    return {
      guestId: fallbackId,
      profile: savedProfile || null,
    };
  })().finally(() => {
    inFlightResolve = null;
  });

  return inFlightResolve;
}

// Sincroniza o perfil com a sessão do cookie assinado. O guestId do parâmetro
// é mantido só por compatibilidade de assinatura — não vai no corpo.
export async function syncDeviceSessionProfile(
  _guestId: string,
  profile: CustomerProfile | null
): Promise<void> {
  await persistProfileLocally(profile);
  try {
    await fetch('/api/device-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile ? { profile } : { clearProfile: true }),
    });
  } catch {
    // silencioso
  }
}
