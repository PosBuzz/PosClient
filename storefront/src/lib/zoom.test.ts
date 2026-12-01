import { describe, expect, it } from 'vitest';
import {
  DOUBLE_TAP_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  SWIPE_MIN_PX,
  ZOOM_IMAGE_WIDTH,
  clampPan,
  clampScale,
  distance,
  originOf,
  pinchScale,
  swipeDirection,
} from './zoom';

describe('picture zoom maths', () => {
  it('[SF-ZOOM-001] the zoom width is 2000 and the scale is kept between 1 and 5', () => {
    expect(ZOOM_IMAGE_WIDTH).toBe(2000);
    expect(clampScale(0.2)).toBe(MIN_SCALE);
    expect(clampScale(2.5)).toBe(2.5);
    expect(clampScale(99)).toBe(MAX_SCALE);
    expect(DOUBLE_TAP_SCALE).toBeGreaterThan(MIN_SCALE);
    expect(DOUBLE_TAP_SCALE).toBeLessThan(MAX_SCALE);
  });

  it('[SF-ZOOM-002] a pinch scales by how far the fingers moved apart or together, and never leaves the limits', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(pinchScale(1, 100, 200)).toBe(2);
    expect(pinchScale(2, 100, 50)).toBe(1);
    expect(pinchScale(1, 100, 10)).toBe(MIN_SCALE);
    expect(pinchScale(4, 100, 400)).toBe(MAX_SCALE);
    // two fingers on the same spot do not divide by zero
    expect(pinchScale(2, 0, 50)).toBe(2);
  });

  it('[SF-ZOOM-003] the picture can be moved only as far as the zoom adds, so no gap shows at an edge', () => {
    const frame = { width: 400, height: 500 };
    expect(clampPan({ x: 90, y: -90 }, 1, frame)).toEqual({ x: 0, y: 0 });
    // at 2x the picture is 800 x 1000: half of the extra 400 x 500 on each side
    expect(clampPan({ x: 999, y: -999 }, 2, frame)).toEqual({ x: 200, y: -250 });
    expect(clampPan({ x: 30, y: 40 }, 2, frame)).toEqual({ x: 30, y: 40 });
  });

  it('[SF-ZOOM-004] a quick sideways drag on a picture that is not zoomed moves to the next or previous picture; a short, a mostly vertical or a zoomed one does not', () => {
    expect(swipeDirection(-SWIPE_MIN_PX, 0, 1)).toBe(1);
    expect(swipeDirection(SWIPE_MIN_PX + 40, 10, 1)).toBe(-1);
    expect(swipeDirection(-(SWIPE_MIN_PX - 1), 0, 1)).toBe(0);
    expect(swipeDirection(-100, 90, 1)).toBe(0);
    expect(swipeDirection(-300, 0, 2)).toBe(0);
  });

  it('[SF-ZOOM-005] the hover zoom grows from the cursor, as percentages of the frame, and stays inside it', () => {
    const rect = { left: 100, top: 50, width: 400, height: 500 };
    expect(originOf({ x: 300, y: 300 }, rect)).toEqual({ x: 50, y: 50 });
    expect(originOf({ x: 0, y: 9999 }, rect)).toEqual({ x: 0, y: 100 });
    expect(originOf({ x: 1, y: 1 }, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 50, y: 50 });
  });
});
