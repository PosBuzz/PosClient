'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Image } from '@/lib/contract';
import { imageAt } from '@/lib/images';
import {
  DOUBLE_TAP_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  ZOOM_IMAGE_WIDTH,
  ZOOM_STEP,
  clampPan,
  clampScale,
  distance,
  originOf,
  pinchScale,
  swipeDirection,
  type Point,
} from '@/lib/zoom';
import { ShopImage } from './ShopImage';

/**
 * The big picture of a product page (D-113). A mouse hovering over it sees a closer look that follows the pointer; the
 * larger file (2000 px wide) is asked for only when the visitor first hovers or opens the picture. A click, a tap or the
 * Enter key opens it full screen, where fingers pinch and drag it and a sideways swipe moves to the next picture; buttons
 * and the keyboard do the same, so nothing needs a mouse or a touch screen.
 */
export function ZoomPicture({
  images,
  shown,
  alt,
  onSelect,
}: {
  images: Image[];
  shown: Image | null;
  alt: string;
  onSelect: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState<Point | null>(null);
  // Which picture's larger file the visitor asked for (by hovering or opening it); another picture waits for its own hover
  const [askedId, setAskedId] = useState<number | null>(null);
  // The larger file of this picture has arrived (a different picture needs its own)
  const [readyId, setReadyId] = useState<number | null>(null);
  const ready = shown !== null && readyId === shown.id;
  const asked = shown !== null && askedId === shown.id;
  const trigger = useRef<HTMLButtonElement>(null);

  const hover = (event: React.PointerEvent<HTMLButtonElement>) => {
    // A finger or a pen is not hovering: they open the picture instead
    if (event.pointerType === 'touch' || event.pointerType === 'pen') return;
    if (shown) setAskedId(shown.id);
    setNear(originOf({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect()));
  };

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);

  if (!shown) {
    return <ShopImage image={null} alt={alt} sizes="(min-width: 768px) 50vw, 100vw" eager className="aspect-[4/5] w-full" />;
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="relative block w-full cursor-zoom-in overflow-hidden"
        aria-label={`Enlarge the picture of ${alt}`}
        aria-haspopup="dialog"
        onClick={() => {
          setAskedId(shown.id);
          setOpen(true);
        }}
        onPointerEnter={hover}
        onPointerMove={hover}
        onPointerLeave={() => setNear(null)}
      >
        <ShopImage image={shown} alt={alt} sizes="(min-width: 768px) 50vw, 100vw" eager className="aspect-[4/5] w-full" />
        {asked && (
          <img
            src={imageAt(shown, ZOOM_IMAGE_WIDTH)}
            alt=""
            aria-hidden="true"
            decoding="async"
            onLoad={() => setReadyId(shown.id)}
            data-testid="hover-zoom"
            className="pointer-events-none absolute inset-0 h-full w-full bg-white object-cover transition-opacity duration-150"
            style={{ opacity: near && ready ? 1 : 0, transform: 'scale(2)', transformOrigin: `${near?.x ?? 50}% ${near?.y ?? 50}%` }}
          />
        )}
      </button>
      {open && <Lightbox images={images} shown={shown} alt={alt} onSelect={onSelect} onClose={close} />}
    </>
  );
}

/** Full screen: pinch, drag, swipe, buttons and keys */
function Lightbox({
  images,
  shown,
  alt,
  onSelect,
  onClose,
}: {
  images: Image[];
  shown: Image;
  alt: string;
  onSelect: (id: number) => void;
  onClose: () => void;
}) {
  const [scale, setScale] = useState(MIN_SCALE);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ startDistance: number; startScale: number; start: Point; moved: boolean; pinched: boolean; lastTap: number }>({
    startDistance: 0,
    startScale: MIN_SCALE,
    start: { x: 0, y: 0 },
    moved: false,
    pinched: false,
    lastTap: 0,
  });
  // The scale as the gesture handlers see it right now: state is only flushed between frames, a quick gesture needs the latest
  const scaleNow = useRef(MIN_SCALE);
  const index = Math.max(0, images.findIndex((image) => image.id === shown.id));

  const [dragging, setDragging] = useState(false);
  const frame = useCallback(() => {
    const box = stage.current?.getBoundingClientRect();
    return { width: box?.width ?? 0, height: box?.height ?? 0 };
  }, []);
  const reset = useCallback(() => {
    scaleNow.current = MIN_SCALE;
    setScale(MIN_SCALE);
    setPan({ x: 0, y: 0 });
  }, []);
  const zoomTo = useCallback(
    (next: number) => {
      const value = clampScale(next);
      scaleNow.current = value;
      setScale(value);
      setPan((current) => (value === MIN_SCALE ? { x: 0, y: 0 } : clampPan(current, value, frame())));
    },
    [frame],
  );
  const go = useCallback(
    (step: -1 | 1) => {
      if (images.length < 2) return;
      reset();
      onSelect(images[(index + step + images.length) % images.length].id);
    },
    [images, index, onSelect, reset],
  );

  // The page behind does not scroll while the picture is open; focus moves into the dialog and returns on close
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  // Keys are heard on the whole document while the picture is open, so they still work when the focused button was
  // just disabled or the focus fell back to the page; Tab is kept inside the dialog
  const handleKey = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowRight') go(1);
      else if (event.key === 'ArrowLeft') go(-1);
      else if (event.key === '+' || event.key === '=') zoomTo(scale * ZOOM_STEP);
      else if (event.key === '-') zoomTo(scale / ZOOM_STEP);
      else if (event.key === 'Tab') {
        const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? []);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const inside = dialog.current?.contains(document.activeElement) ?? false;
        if (!inside) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    },
    [go, onClose, scale, zoomTo],
  );
  useEffect(() => {
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [handleKey]);

  const down = (event: React.PointerEvent) => {
    try {
      // Keeps the drag going when the finger leaves the picture; a pointer that is already gone has nothing to capture
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // not an active pointer
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setDragging(true);
    const g = gesture.current;
    g.start = { x: event.clientX, y: event.clientY };
    g.moved = false;
    if (pointers.current.size === 1) g.pinched = false;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      g.startDistance = distance(a, b);
      g.startScale = scaleNow.current;
    }
  };
  const move = (event: React.PointerEvent) => {
    const known = pointers.current.get(event.pointerId);
    if (!known) return;
    const next = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, next);
    const g = gesture.current;
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      g.moved = true;
      g.pinched = true;
      zoomTo(pinchScale(g.startScale, g.startDistance, distance(a, b)));
    } else if (scaleNow.current > MIN_SCALE) {
      g.moved = true;
      const at = scaleNow.current;
      setPan((current) => clampPan({ x: current.x + next.x - known.x, y: current.y + next.y - known.y }, at, frame()));
    } else if (Math.abs(next.x - g.start.x) > 8 || Math.abs(next.y - g.start.y) > 8) {
      g.moved = true;
    }
  };
  const up = (event: React.PointerEvent) => {
    const g = gesture.current;
    const had = pointers.current.delete(event.pointerId);
    if (!had || pointers.current.size > 0) return;
    setDragging(false);
    // The end of a pinch is not a swipe or a tap
    if (g.pinched) {
      g.pinched = false;
      return;
    }
    const dx = event.clientX - g.start.x;
    const dy = event.clientY - g.start.y;
    const step = swipeDirection(dx, dy, scaleNow.current);
    if (step !== 0) {
      go(step);
      return;
    }
    // A double tap (or double click) zooms in and back out
    if (!g.moved) {
      const now = Date.now();
      if (now - g.lastTap < 350) {
        if (scaleNow.current > MIN_SCALE) reset();
        else zoomTo(DOUBLE_TAP_SCALE);
        g.lastTap = 0;
      } else {
        g.lastTap = now;
      }
    }
  };
  const wheel = (event: React.WheelEvent) => zoomTo(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15));

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={`Pictures of ${alt}`}
      className="fixed inset-0 z-[1000] flex flex-col bg-black text-white"
    >
      <div className="flex items-center justify-between gap-2 p-2">
        <p className="px-2 text-sm" aria-live="polite">
          Picture {index + 1} of {images.length}
        </p>
        <div className="flex items-center gap-1">
          <button type="button" className="btn min-w-11 px-3 text-lg aria-disabled:cursor-not-allowed aria-disabled:opacity-35" aria-label="Zoom out" aria-disabled={scale <= MIN_SCALE} onClick={() => zoomTo(scale / ZOOM_STEP)}>
            −
          </button>
          <button type="button" className="btn min-w-11 px-3 text-lg aria-disabled:cursor-not-allowed aria-disabled:opacity-35" aria-label="Zoom in" aria-disabled={scale >= MAX_SCALE} onClick={() => zoomTo(scale * ZOOM_STEP)}>
            +
          </button>
          <button ref={closeButton} type="button" className="btn px-4" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={stage}
          className="absolute inset-0 flex items-center justify-center overflow-hidden"
          style={{ touchAction: 'none' }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onWheel={wheel}
        >
          <img
            src={imageAt(shown, ZOOM_IMAGE_WIDTH)}
            alt={shown.alt || alt}
            draggable={false}
            data-testid="lightbox-image"
            className="max-h-full max-w-full select-none object-contain"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`, transition: dragging ? 'none' : 'transform 120ms' }}
          />
        </div>
        {images.length > 1 && (
          <>
            <button type="button" className="btn absolute left-2 top-1/2 -translate-y-1/2 bg-black/60 px-3 text-white" aria-label="Previous picture" onClick={() => go(-1)}>
              ‹
            </button>
            <button type="button" className="btn absolute right-2 top-1/2 -translate-y-1/2 bg-black/60 px-3 text-white" aria-label="Next picture" onClick={() => go(1)}>
              ›
            </button>
          </>
        )}
      </div>
    </div>
  );
}
