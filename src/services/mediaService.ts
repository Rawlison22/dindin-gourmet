import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { storage } from '../firebase';
import type { ProductMedia } from '../types';

export const MAX_GALLERY_ITEMS = 10;
export const MAX_VIDEO_BYTES = 40 * 1024 * 1024; // 40 MB
// Limite (em caracteres) de fotos guardadas dentro do próprio documento do produto no Firestore,
// que tem teto de ~1 MB. Com o Firebase Storage ativo as fotos não contam nesse limite.
export const INLINE_BUDGET_CHARS = 850_000;

export const storageReady = Boolean(storage);

const VIDEO_URL_RE = /\.(mp4|webm|ogg|ogv|mov|m4v)(\?.*)?$/i;

export const guessMediaType = (url: string): ProductMedia['type'] =>
  VIDEO_URL_RE.test(url) ? 'video' : 'image';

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
      const url = await uploadToStorage(file, file.type || 'video/mp4', videoExt(file));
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
