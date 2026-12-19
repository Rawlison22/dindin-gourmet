import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ProductMedia } from '../types';

interface ProductMediaCarouselProps {
  items: ProductMedia[];
  alt: string;
  dimmed?: boolean; // foto escurecida quando o produto está esgotado
}

// Galeria deslizável: arraste para a direita/esquerda (ou use as setas) para ver outras fotos e vídeos.
export function ProductMediaCarousel({ items, alt, dimmed = false }: ProductMediaCarouselProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef(0);
  const [index, setIndex] = useState(0);

  const goTo = (target: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const next = Math.max(0, Math.min(items.length - 1, target));
    el.scrollTo({ left: next * el.clientWidth, behavior: 'smooth' });
  };

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el || el.clientWidth === 0) return;
    const current = Math.round(el.scrollLeft / el.clientWidth);
    if (current === indexRef.current) return;
    indexRef.current = current;
    setIndex(current);
    // ao sair de um vídeo, ele pausa
    el.querySelectorAll('video').forEach((video) => video.pause());
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      goTo(indexRef.current + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goTo(indexRef.current - 1);
    }
  };

  const many = items.length > 1;
  const onVideo = items[index]?.type === 'video';

  return (
    <div className="relative h-full w-full">
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
        tabIndex={0}
        aria-label={`Fotos e vídeos de ${alt}`}
        className="flex h-full w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden focus:outline-none"
      >
        {items.map((media, i) => (
          <div
            key={i}
            className="flex h-full w-full shrink-0 snap-center items-center justify-center bg-slate-100"
          >
            {media.type === 'video' ? (
              <video
                src={media.url}
                controls
                playsInline
                preload="metadata"
                className="h-full w-full bg-black object-contain"
              />
            ) : (
              <img
                src={media.url}
                alt={many ? `${alt} (foto ${i + 1} de ${items.length})` : alt}
                draggable={false}
                className={`h-full w-full object-cover ${dimmed ? 'grayscale opacity-60' : ''}`}
              />
            )}
          </div>
        ))}
      </div>

      {many && (
        <>
          {index > 0 && (
            <button
              type="button"
              onClick={() => goTo(index - 1)}
              aria-label="Foto anterior"
              className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/45 backdrop-blur-xs p-1.5 text-white hover:bg-black/65 hover:scale-105 active:scale-90 transition-all duration-200"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          {index < items.length - 1 && (
            <button
              type="button"
              onClick={() => goTo(index + 1)}
              aria-label="Próxima foto"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/45 backdrop-blur-xs p-1.5 text-white hover:bg-black/65 hover:scale-105 active:scale-90 transition-all duration-200"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
          <div
            className={`pointer-events-none absolute inset-x-0 flex justify-center gap-1.5 ${
              onVideo ? 'bottom-12' : 'bottom-2.5'
            }`}
          >
            {items.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => goTo(i)}
                aria-label={`Ir para a foto ${i + 1}`}
                className={`pointer-events-auto h-2 rounded-full transition-all duration-300 ease-out ${
                  i === index ? 'w-5 bg-white shadow-xs' : 'w-2 bg-white/60 hover:bg-white/80'
                }`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
