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

// Som curto de notificação dentro do site (WebAudio, sem arquivo).
// Só toca se a preferência estiver ligada; navegador pode exigir interação
// prévia do usuário — nesse caso falha em silêncio, sem quebrar nada.
export function playNotificationSound(enabled: boolean): void {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes: Array<[number, number]> = [
      [880, 0],
      [1318.5, 0.12],
    ];
    for (const [freq, delay] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + 0.28);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.3);
    }
    window.setTimeout(() => void ctx.close().catch(() => {}), 700);
  } catch {
    // ignore
  }
}
