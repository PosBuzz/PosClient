/** The widths a product picture is asked for (Cloudinary resizes): a normal view, and a zoomed one asked only when the visitor zooms */
export const ZOOM_IMAGE_WIDTH = 2000;
export const MIN_SCALE = 1;
export const MAX_SCALE = 5;
/** What one press of a zoom button, or a double tap, does */
export const ZOOM_STEP = 1.5;
export const DOUBLE_TAP_SCALE = 2.5;
/** A sideways drag of at least this many pixels (and mostly sideways) flips to the next picture */
export const SWIPE_MIN_PX = 60;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const clampScale = (scale: number) => clamp(scale, MIN_SCALE, MAX_SCALE);

export interface Point {
  x: number;
  y: number;
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The scale after a pinch: the starting scale times how much the fingers moved apart or together */
export const pinchScale = (startScale: number, startDistance: number, nowDistance: number) =>
  startDistance <= 0 ? startScale : clampScale((startScale * nowDistance) / startDistance);

/**
 * How far the picture may be moved: at scale 1 not at all, otherwise half of what the zoom adds on each side, so the
 * edge of the picture can reach the edge of the frame but never leave a gap.
 */
export function clampPan(pan: Point, scale: number, frame: { width: number; height: number }): Point {
  const x = ((scale - 1) * frame.width) / 2;
  const y = ((scale - 1) * frame.height) / 2;
  // `|| 0` keeps a pan that cannot move at 0, not -0
  return { x: clamp(pan.x, -x, x) || 0, y: clamp(pan.y, -y, y) || 0 };
}

/** `-1` previous, `1` next, `0` neither: a quick sideways drag on a picture that is not zoomed */
export function swipeDirection(dx: number, dy: number, scale: number): -1 | 0 | 1 {
  if (scale > MIN_SCALE) return 0;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** Where the cursor is in the frame, as percentages: the point the hover zoom grows from */
export function originOf(point: Point, rect: { left: number; top: number; width: number; height: number }): Point {
  if (rect.width <= 0 || rect.height <= 0) return { x: 50, y: 50 };
  return {
    x: clamp(((point.x - rect.left) / rect.width) * 100, 0, 100),
    y: clamp(((point.y - rect.top) / rect.height) * 100, 0, 100),
  };
}
