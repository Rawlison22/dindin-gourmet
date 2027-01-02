// Som de notificação personalizado do Luan (piano, ~2,15s), usado nos
// alertas dentro do app: pedido novo no admin e notificações na loja do
// cliente. Respeita a preferência de som com/sem de cada um.
//
// "Nativo" dentro do possível num PWA:
// - áudio pré-carregado ao abrir o app;
// - destravado na primeira interação (política de autoplay: navegador só
//   deixa tocar depois de um toque/clique/tecla do usuário);
// - com o app aberto, toca mesmo com a aba em segundo plano;
// - vibração curta junto nos alertas do admin, onde suportado.
// Limite honesto: push com o app FECHADO usa o som do sistema — PWA não
// troca esse som, e não há gambiarra de service worker para isso.

export const NOTIFICATION_SOUND_URL = '/sounds/notificacao.mp3';

let audio: HTMLAudioElement | null = null;
let unlocked = false;
let initialized = false;

function getAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!audio) {
    audio = new Audio(NOTIFICATION_SOUND_URL);
    audio.preload = 'auto';
  }
  return audio;
}

// Pré-carrega e agenda o destrave na primeira interação. Idempotente:
// pode chamar na loja e no admin sem duplicar listeners.
export function initNotificationSound(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  const el = getAudio();
  try {
    el?.load();
  } catch {
    // ignore
  }
  const unlock = () => {
    if (unlocked) return;
    const target = getAudio();
    if (!target) return;
    // Toca mudo por um instante só para o navegador liberar o áudio;
    // depois disso o play() funciona mesmo em segundo plano.
    target.muted = true;
    target
      .play()
      .then(() => {
        target.pause();
        target.currentTime = 0;
        target.muted = false;
        unlocked = true;
      })
      .catch(() => {
        target.muted = false;
      });
  };
  for (const event of ['pointerdown', 'touchend', 'keydown'] as const) {
    window.addEventListener(event, unlock, { passive: true });
  }
}

// Decisão pura (testável): sem som na preferência = não toca nem vibra.
export function shouldPlayNotificationSound(enabled: boolean): boolean {
  return enabled === true;
}

// Janela do alerta sonoro de pedido novo no painel: só pedido criado
// agora há pouco faz barulho. Ao abrir o painel num aparelho que ficou
// dias sem abrir, a lista carrega com pedidos antigos — isso atualiza a
// tela/contadores em silêncio, sem despejar alerta de coisa velha.
export const NEW_ORDER_ALERT_WINDOW_MS = 10 * 60 * 1000;

// Decisão pura (testável): toca só se apareceu pedido que não estava na
// lista anterior E ele foi criado dentro da janela. Primeira carga
// (previousIds null) nunca toca.
export function shouldAlertNewOrders(
  previousIds: ReadonlySet<string> | null,
  orders: ReadonlyArray<{ id: string; createdAtTimestamp?: number }>,
  now: number = Date.now()
): boolean {
  if (!previousIds) return false;
  return orders.some((order) => {
    if (previousIds.has(order.id)) return false;
    const createdAt = Number(order.createdAtTimestamp || 0);
    if (!Number.isFinite(createdAt) || createdAt <= 0) return false;
    const age = now - createdAt;
    return age >= -60_000 && age <= NEW_ORDER_ALERT_WINDOW_MS;
  });
}

// Toca o som personalizado. Se o arquivo falhar (rede/cache), cai para o
// apito antigo via WebAudio para o alerta não ficar mudo.
export function playNotificationSound(
  enabled: boolean,
  options: { vibrate?: boolean } = {}
): void {
  if (!shouldPlayNotificationSound(enabled) || typeof window === 'undefined') return;
  if (options.vibrate) {
    try {
      navigator.vibrate?.([200, 100, 200]);
    } catch {
      // ignore
    }
  }
  const el = getAudio();
  if (!el) {
    playFallbackChime();
    return;
  }
  try {
    el.currentTime = 0;
    void el.play().catch(() => playFallbackChime());
  } catch {
    playFallbackChime();
  }
}

function playFallbackChime(): void {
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
