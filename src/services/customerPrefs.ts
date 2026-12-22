// Preferências do cliente salvas no aparelho (menu hambúrguer da loja).
// Tema continua na chave histórica dindin_theme; som e notificações ganham
// chaves próprias. A lógica de estado é pura para ser testável.

export const NOTIF_SOUND_KEY = 'dindin_notif_sound';
export const NOTIF_ENABLED_KEY = 'dindin_notif_enabled';

export type NotificationPrefState = 'on' | 'off' | 'blocked' | 'unsupported' | 'ask';

// Estado real do interruptor de notificações: nunca finge que ligou.
// - unsupported: navegador sem push
// - blocked: permissão negada no navegador (só libera nas configurações dele)
// - off: cliente desligou aqui (assinatura removida)
// - ask: ainda não decidiu/permissão pendente
// - on: permissão concedida e preferência ligada
export function notificationPrefState(
  permission: NotificationPermission | 'unsupported',
  enabledPref: boolean
): NotificationPrefState {
  if (permission === 'unsupported') return 'unsupported';
  if (permission === 'denied') return 'blocked';
  if (!enabledPref) return 'off';
  if (permission === 'default') return 'ask';
  return 'on';
}

export function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const saved = localStorage.getItem(key);
    if (saved === 'on') return true;
    if (saved === 'off') return false;
  } catch {
    // ignore
  }
  return fallback;
}

export function writeBoolPref(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? 'on' : 'off');
  } catch {
    // ignore
  }
}

// Som de notificação dentro do site: arquivo personalizado do Luan
// (src/services/notificationSound.ts), respeitando a preferência com/sem.
export { initNotificationSound, playNotificationSound } from './notificationSound.ts';
