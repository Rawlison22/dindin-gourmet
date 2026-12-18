import type { CustomerProfile } from '../types';

const GUEST_KEY = 'dindin_guest_id';
const PROFILE_KEY = 'dindin_customer_profile';
const IDB_NAME = 'dindin_device_db';
const IDB_STORE = 'kv';
const CACHE_NAME = 'dindin-device-v1';
const CACHE_GUEST_PATH = '/__dindin_device_gid__';
const ONE_YEAR_SEC = 60 * 60 * 24 * 365;
const GUEST_ID_RE = /^CLI-[A-Z0-9]{4,16}$/;

function isValidGuestId(v: unknown): v is string {
  return typeof v === 'string' && GUEST_ID_RE.test(v.trim());
}

function generateLocalGuestId(): string {
  return 'CLI-' + Math.random().toString(36).substring(2, 8).toUpperCase().padEnd(6, '0');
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

function getWebGLSignature(): string {
  if (typeof document === 'undefined') return '';
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl') as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = ext
      ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '')
      : String(gl.getParameter(gl.VENDOR) || '');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return `${vendor}~${renderer}`.slice(0, 160);
  } catch {
    return '';
  }
}

export function collectDeviceInfo() {
  if (typeof window === 'undefined') return {};
  return {
    platform: navigator.platform || '',
    screen: typeof screen !== 'undefined' ? `${screen.width}x${screen.height}` : '',
    pixelRatio: window.devicePixelRatio || 1,
    colorDepth: typeof screen !== 'undefined' ? screen.colorDepth || 0 : 0,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    language: navigator.language || '',
    cores: navigator.hardwareConcurrency || 0,
    touchPoints: navigator.maxTouchPoints || 0,
    webgl: getWebGLSignature(),
  };
}

export function getLocalGuestIdSync(): string {
  if (typeof window === 'undefined') return '';
  try {
    const ls = localStorage.getItem(GUEST_KEY);
    if (isValidGuestId(ls)) return ls.trim();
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

export async function resolveDeviceSession(knownGuestId?: string): Promise<ResolvedDeviceSession> {
  if (inFlightResolve) return inFlightResolve;

  inFlightResolve = (async () => {
    let candidate = isValidGuestId(knownGuestId) ? knownGuestId : getLocalGuestIdSync();
    if (!candidate) {
      const [fromIdb, fromCache] = await Promise.all([
        idbGet<string>(GUEST_KEY),
        cacheGetGuestId(),
      ]);
      if (isValidGuestId(fromIdb)) candidate = fromIdb.trim();
      else if (isValidGuestId(fromCache)) candidate = fromCache;
    }

    const savedProfile = await idbGet<CustomerProfile>(PROFILE_KEY);

    try {
      const res = await fetch('/api/device-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestId: candidate || undefined,
          deviceInfo: collectDeviceInfo(),
        }),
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

    const fallbackId = candidate || generateLocalGuestId();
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

export async function syncDeviceSessionProfile(
  guestId: string,
  profile: CustomerProfile | null
): Promise<void> {
  if (!isValidGuestId(guestId)) return;
  await persistProfileLocally(profile);
  try {
    await fetch('/api/device-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        guestId,
        deviceInfo: collectDeviceInfo(),
        ...(profile ? { profile } : { clearProfile: true }),
      }),
    });
  } catch {
    // silencioso
  }
}
