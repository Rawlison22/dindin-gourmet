import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { storage } from '../firebase';
import type { ProductMedia } from '../types';

export const MAX_GALLERY_ITEMS = 10;
export const MAX_VIDEO_BYTES = 40 * 1024 * 1024; // 40 MB
// Limite (em caracteres) de fotos guardadas dentro do próprio documento do produto no Firestore,
// que tem teto de ~1 MB. Com o Firebase Storage ativo as fotos não contam nesse limite.
export const INLINE_BUDGET_CHARS = 850_000;

export const storageReady = Boolean(storage);

const VIDEO_URL_RE = /\.(mp4|webm|ogg|ogv|mov|m4v|mkv|avi|gifv)(\?.*)?$/i;
const MP4_URL_RE = /\.mp4(\?.*)?$/i;

export const guessMediaType = (url: string): ProductMedia['type'] => {
  if (VIDEO_URL_RE.test(url)) return 'video';
  if (/\/video\/upload\//i.test(url) || /[?&](type|mime)=video/i.test(url)) return 'video';
  return 'image';
};

/**
 * Normaliza links conhecidos de vídeo para entrega em MP4 de alta qualidade e sem áudio quando suportado pelo provedor.
 */
export function normalizeExternalVideoUrl(rawUrl: string): {
  url: string;
  isLikelyMp4: boolean;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { url: trimmed, isLikelyMp4: false };

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();

    // Imgur .gifv -> .mp4 direto (mesma qualidade, formato MP4)
    if (/\.gifv$/i.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\.gifv$/i, '.mp4');
      return { url: parsed.toString(), isLikelyMp4: true };
    }

    // Cloudinary: força entrega MP4 (f_mp4), máxima qualidade (q_auto:best) e remove faixa de áudio (ac_none)
    if (host.includes('res.cloudinary.com') && parsed.pathname.includes('/video/upload/')) {
      const marker = '/video/upload/';
      const idx = parsed.pathname.indexOf(marker);
      const after = parsed.pathname.slice(idx + marker.length);
      if (!after.startsWith('f_mp4')) {
        parsed.pathname = `${parsed.pathname.slice(0, idx + marker.length)}f_mp4,q_auto:best,ac_none/${after}`;
      }
      parsed.pathname = parsed.pathname.replace(/\.(webm|mov|ogv|ogg|avi|mkv|m4v)$/i, '.mp4');
      return { url: parsed.toString(), isLikelyMp4: true };
    }

    // Dropbox: troca dl=0/1 para raw=1 para stream direto do vídeo
    if (host.includes('dropbox.com')) {
      parsed.searchParams.delete('dl');
      parsed.searchParams.set('raw', '1');
      return {
        url: parsed.toString(),
        isLikelyMp4: MP4_URL_RE.test(parsed.pathname),
      };
    }

    // Google Drive: link direto de download/stream
    const driveMatch = parsed.pathname.match(/\/file\/d\/([^/]+)/);
    if (host.includes('drive.google.com') && driveMatch?.[1]) {
      return {
        url: `https://drive.google.com/uc?export=download&id=${driveMatch[1]}`,
        isLikelyMp4: false,
      };
    }

    return {
      url: parsed.toString(),
      isLikelyMp4: MP4_URL_RE.test(parsed.pathname) || /mime=video(?:%2F|\/)mp4/i.test(parsed.search),
    };
  } catch {
    return { url: trimmed, isLikelyMp4: MP4_URL_RE.test(trimmed) };
  }
}

function supportedMp4RecorderMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || null;
}

/**
 * Re-encapsula/converte um vídeo (sem áudio e preservando a resolução nativa + alto bitrate) para MP4 no navegador.
 */
async function convertVideoSourceToSilentMp4(src: string): Promise<Blob | null> {
  const mp4Mime = supportedMp4RecorderMime();
  if (!mp4Mime || typeof document === 'undefined') return null;

  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    let rafId = 0;
    let recorder: MediaRecorder | null = null;
    const chunks: BlobPart[] = [];

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(blob);
    };

    const timeout = window.setTimeout(() => finish(null), 45_000);

    video.onerror = () => {
      window.clearTimeout(timeout);
      finish(null);
    };

    video.onloadedmetadata = async () => {
      const width = video.videoWidth || 720;
      const height = video.videoHeight || 1280;
      // Limita vídeos muito longos (> 60s) para não travar a interface
      if (!width || !height || (Number.isFinite(video.duration) && video.duration > 60)) {
        window.clearTimeout(timeout);
        finish(null);
        return;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx || typeof canvas.captureStream !== 'function') {
        window.clearTimeout(timeout);
        finish(null);
        return;
      }

      // Stream apenas com faixa de vídeo (zero áudio) e bitrate alto para manter a qualidade original
      const stream = canvas.captureStream(30);
      const targetBitrate = Math.min(10_000_000, Math.max(4_000_000, Math.round(width * height * 5)));

      try {
        recorder = new MediaRecorder(stream, {
          mimeType: mp4Mime,
          videoBitsPerSecond: targetBitrate,
        });
      } catch {
        window.clearTimeout(timeout);
        finish(null);
        return;
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        window.clearTimeout(timeout);
        const out = new Blob(chunks, { type: 'video/mp4' });
        finish(out.size > 0 ? out : null);
      };

      const drawFrame = () => {
        if (settled) return;
        try {
          ctx.drawImage(video, 0, 0, width, height);
        } catch {
          // Canvas tainted por CORS do servidor remoto
          window.clearTimeout(timeout);
          if (recorder && recorder.state !== 'inactive') recorder.stop();
          finish(null);
          return;
        }
        if (!video.paused && !video.ended) {
          rafId = requestAnimationFrame(drawFrame);
        }
      };

      video.onended = () => {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
      };

      try {
        recorder.start(250);
        await video.play();
        drawFrame();
      } catch {
        window.clearTimeout(timeout);
        finish(null);
      }
    };

    video.src = src;
  });
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Falha ao carregar a imagem escolhida.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Não foi possível processar a imagem.'))),
      'image/jpeg',
      quality
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.readAsDataURL(blob);
  });
}

async function compressImage(file: File, maxWidth: number, quality: number): Promise<Blob> {
  const img = await loadImage(file);
  const scale = img.width > maxWidth ? maxWidth / img.width : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Não foi possível processar a imagem.');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvasToBlob(canvas, quality);
}

// Reduz a foto até caber em ~140 mil caracteres para ser guardada dentro do documento do produto
async function compressImageForInline(file: File): Promise<string> {
  const steps: Array<[number, number]> = [
    [900, 0.75],
    [760, 0.65],
    [640, 0.55],
    [520, 0.5],
  ];
  let last = '';
  for (const [width, quality] of steps) {
    last = await blobToDataUrl(await compressImage(file, width, quality));
    if (last.length <= 140_000) return last;
  }
  return last;
}

// Foto de referência da personalização (encomenda): valida tipo/tamanho,
// comprime no aparelho e devolve data URL JPEG pequena o bastante para
// viajar no payload e ficar guardada junto da encomenda (o Firebase
// Storage do Luan está inativo e a rota de produtos é do admin; nenhum
// segredo é exposto). Erro claro se o arquivo não for foto ou não couber.
export const REFERENCE_PHOTO_MAX_BYTES = 15 * 1024 * 1024; // 15 MB
export const REFERENCE_PHOTO_MAX_CHARS = 260_000;

export async function processReferencePhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Esse arquivo não é uma foto. Escolha uma imagem (JPG, PNG ou foto da galeria).');
  }
  if (file.size > REFERENCE_PHOTO_MAX_BYTES) {
    throw new Error('Essa foto é grande demais (máximo 15 MB). Escolha uma foto menor.');
  }
  const steps: Array<[number, number]> = [
    [1200, 0.8],
    [1000, 0.72],
    [800, 0.62],
    [640, 0.52],
    [520, 0.45],
  ];
  try {
    for (const [width, quality] of steps) {
      const dataUrl = await blobToDataUrl(await compressImage(file, width, quality));
      if (dataUrl.length <= REFERENCE_PHOTO_MAX_CHARS) return dataUrl;
    }
  } catch {
    throw new Error('Não foi possível ler essa foto. Tente outra imagem (JPG ou PNG).');
  }
  throw new Error('Não foi possível reduzir essa foto. Tente uma foto menor ou em JPG.');
}

async function uploadToStorage(blob: Blob, contentType: string, ext: string): Promise<string> {
  if (!storage) throw new Error('Firebase Storage não configurado.');
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const fileRef = ref(storage, `products/${name}`);
  await uploadBytes(fileRef, blob, { contentType });
  return getDownloadURL(fileRef);
}

const videoExt = (file: File): string => {
  const fromType = file.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '');
  const fromName = file.name.split('.').pop()?.replace(/[^a-z0-9]/gi, '');
  return (fromType || fromName || 'mp4').toLowerCase().slice(0, 5);
};

/**
 * Processa um link de mídia colado no painel:
 * - Se for vídeo, normaliza para MP4 (Cloudinary, Imgur, Dropbox) ou converte para MP4 sem áudio quando possível.
 */
export async function processExternalMediaUrl(
  rawUrl: string,
  forcedType?: ProductMedia['type']
): Promise<{ media: ProductMedia; convertedToMp4: boolean }> {
  const detectedType = forcedType ?? guessMediaType(rawUrl);
  if (detectedType !== 'video') {
    return { media: { type: 'image', url: rawUrl.trim() }, convertedToMp4: false };
  }

  const normalized = normalizeExternalVideoUrl(rawUrl);
  if (normalized.isLikelyMp4) {
    return {
      media: { type: 'video', url: normalized.url },
      convertedToMp4: normalized.url !== rawUrl.trim(),
    };
  }

  // Se o link não estiver em MP4 e houver Storage + suporte a gravação MP4 + CORS liberado, converte mantendo qualidade e sem áudio
  if (storage && supportedMp4RecorderMime()) {
    const mp4Blob = await convertVideoSourceToSilentMp4(normalized.url);
    if (mp4Blob && mp4Blob.size <= MAX_VIDEO_BYTES) {
      try {
        const uploadedUrl = await uploadToStorage(mp4Blob, 'video/mp4', 'mp4');
        return { media: { type: 'video', url: uploadedUrl }, convertedToMp4: true };
      } catch {
        // fallback para o link normalizado
      }
    }
  }

  return {
    media: { type: 'video', url: normalized.url },
    convertedToMp4: false,
  };
}

// Converte um arquivo escolhido no aparelho em foto/vídeo da vitrine
export async function processMediaFile(file: File): Promise<ProductMedia> {
  if (file.type.startsWith('video/')) {
    if (!storage) {
      throw new Error(
        'Para enviar vídeo do aparelho é preciso ativar o Firebase Storage. Enquanto isso, cole o link do vídeo (.mp4) no campo abaixo.'
      );
    }
    if (file.size > MAX_VIDEO_BYTES) {
      throw new Error(`O vídeo "${file.name}" passa de 40 MB. Escolha um vídeo menor.`);
    }
    try {
      // Se o vídeo do aparelho não for MP4, converte para MP4 preservando a qualidade e removendo o áudio
      const ext = videoExt(file);
      if (ext !== 'mp4' && supportedMp4RecorderMime()) {
        const objectUrl = URL.createObjectURL(file);
        try {
          const mp4Blob = await convertVideoSourceToSilentMp4(objectUrl);
          if (mp4Blob && mp4Blob.size <= MAX_VIDEO_BYTES) {
            const url = await uploadToStorage(mp4Blob, 'video/mp4', 'mp4');
            return { type: 'video', url };
          }
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      }
      const url = await uploadToStorage(file, file.type || 'video/mp4', ext);
      return { type: 'video', url };
    } catch {
      throw new Error(
        'Não foi possível enviar o vídeo. Confira se o Firebase Storage está ativo e se as regras (storage.rules) foram publicadas.'
      );
    }
  }

  if (file.type.startsWith('image/')) {
    if (storage) {
      try {
        const blob = await compressImage(file, 1100, 0.8);
        return { type: 'image', url: await uploadToStorage(blob, 'image/jpeg', 'jpg') };
      } catch {
        // se o Storage falhar, a foto ainda pode ser guardada dentro do produto
      }
    }
    return { type: 'image', url: await compressImageForInline(file) };
  }

  throw new Error(`"${file.name}" não é uma foto nem um vídeo.`);
}
