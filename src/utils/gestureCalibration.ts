/**
 * @module utils/gestureCalibration
 *
 * Pure mathematical helpers and calibrated thresholds for mobile touch gestures
 * (pinch-to-zoom, simultaneous 2-finger pan, double-tap zoom/reset, pan bounds
 * clamping, and mobile inspector drawer swipe-to-dismiss).
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface ViewportTransform {
  zoom: number;
  pan: Point2D;
}

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 5.0;
export const ZOOM_STEP = 0.1;
export const DOUBLE_TAP_ZOOM = 2.0;

/** Minimum pixel separation between two fingers before pinch scaling engages. */
export const MIN_PINCH_DISTANCE = 10;
/** Micro-jitter deadzone in pixels to prevent wobble on stationary touches. */
export const PINCH_DEADZONE_PX = 1.5;
/** Maximum interval (ms) between taps to register a double-tap. */
export const DOUBLE_TAP_DELAY_MS = 300;
/** Maximum spatial drift (px) between taps to register a double-tap. */
export const DOUBLE_TAP_MAX_DIST_PX = 24;
/** Maximum duration (ms) a single touch may stay down and still count as a tap. */
export const MAX_TAP_DURATION_MS = 250;
/** Maximum finger travel (px) before a touch is classified as a drag rather than a tap. */
export const TAP_MOVE_TOLERANCE_PX = 10;
/** Minimum downward drag distance (px) on the mobile handle to dismiss the drawer. */
export const DRAWER_DISMISS_SWIPE_PX = 60;
/** Minimum velocity (px/ms) for a quick downward flick to dismiss the drawer. */
export const DRAWER_DISMISS_VELOCITY = 0.5;
/** Fraction of the stage kept inside the viewport when panning. */
export const MIN_VISIBLE_STAGE_FRACTION = 0.35;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom));
}

export function getTouchDistance(p1: Point2D, p2: Point2D): number {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

export function getTouchCenter(p1: Point2D, p2: Point2D): Point2D {
  return {
    x: (p1.x + p2.x) / 2,
    y: (p1.y + p2.y) / 2,
  };
}

/**
 * Clamps the stage pan offset so at least `MIN_VISIBLE_STAGE_FRACTION` of the
 * avatar stage remains reachable within the viewport container at any zoom level.
 */
export function clampPanOffset(
  pan: Point2D,
  canvasSize: number,
  zoom: number
): Point2D {
  const safeSize = Math.max(canvasSize, 1);
  const safeZoom = clampZoom(zoom);
  const scaledSize = safeSize * safeZoom;
  const minVisible = Math.min(scaledSize, safeSize) * MIN_VISIBLE_STAGE_FRACTION;

  const minCoord = minVisible - scaledSize;
  const maxCoord = safeSize - minVisible;

  return {
    x: Math.max(minCoord, Math.min(maxCoord, Number.isFinite(pan.x) ? pan.x : 0)),
    y: Math.max(minCoord, Math.min(maxCoord, Number.isFinite(pan.y) ? pan.y : 0)),
  };
}

export interface PinchTransformInput {
  prevCenter: Point2D;
  prevDist: number;
  nextCenter: Point2D;
  nextDist: number;
  currentZoom: number;
  currentPan: Point2D;
  canvasSize: number;
}

/**
 * Computes calibrated zoom and pan transforms for a 2-finger pinch + pan gesture.
 * Returns null if the touch pair is below the minimum separation or jitter deadzone.
 */
export function computePinchTransform(input: PinchTransformInput): ViewportTransform | null {
  const { prevCenter, prevDist, nextCenter, nextDist, currentZoom, currentPan, canvasSize } = input;

  if (prevDist < MIN_PINCH_DISTANCE || nextDist < MIN_PINCH_DISTANCE) {
    return null;
  }

  const distDelta = Math.abs(nextDist - prevDist);
  const centerDelta = getTouchDistance(prevCenter, nextCenter);
  if (distDelta < PINCH_DEADZONE_PX && centerDelta < PINCH_DEADZONE_PX) {
    return null;
  }

  const oldZoom = clampZoom(currentZoom);
  const newZoom = clampZoom(oldZoom * (nextDist / prevDist));

  // World coordinate under the previous pinch midpoint
  const pointTo = {
    x: (prevCenter.x - currentPan.x) / oldZoom,
    y: (prevCenter.y - currentPan.y) / oldZoom,
  };

  // Position stage so `pointTo` stays locked beneath the moving pinch midpoint
  const rawPan = {
    x: nextCenter.x - pointTo.x * newZoom,
    y: nextCenter.y - pointTo.y * newZoom,
  };

  return {
    zoom: newZoom,
    pan: clampPanOffset(rawPan, canvasSize, newZoom),
  };
}

export interface WheelZoomInput {
  pointer: Point2D;
  deltaY: number;
  currentZoom: number;
  currentPan: Point2D;
  canvasSize: number;
}

/**
 * Computes calibrated zoom and pan transforms for mouse wheel / trackpad zoom.
 */
export function computeWheelZoomTransform(input: WheelZoomInput): ViewportTransform {
  const { pointer, deltaY, currentZoom, currentPan, canvasSize } = input;
  const oldZoom = clampZoom(currentZoom);
  const direction = deltaY < 0 ? 1 : -1;
  const newZoom = clampZoom(oldZoom + direction * ZOOM_STEP);

  const pointTo = {
    x: (pointer.x - currentPan.x) / oldZoom,
    y: (pointer.y - currentPan.y) / oldZoom,
  };

  const rawPan = {
    x: pointer.x - pointTo.x * newZoom,
    y: pointer.y - pointTo.y * newZoom,
  };

  return {
    zoom: newZoom,
    pan: clampPanOffset(rawPan, canvasSize, newZoom),
  };
}

export interface DoubleTapInput {
  tapPoint: Point2D;
  currentZoom: number;
  currentPan: Point2D;
  canvasSize: number;
}

/**
 * Toggles between default 1x centered view and 2x detail inspection centered on the tap point.
 * If already zoomed or panned away from origin, always resets cleanly back to 1x centered.
 */
export function computeDoubleTapTransform(input: DoubleTapInput): ViewportTransform {
  const { tapPoint, currentZoom, currentPan, canvasSize } = input;
  const isModified =
    Math.abs(currentZoom - 1) > 0.05 ||
    Math.hypot(currentPan.x, currentPan.y) > 4;

  if (isModified) {
    return {
      zoom: 1,
      pan: { x: 0, y: 0 },
    };
  }

  const newZoom = clampZoom(DOUBLE_TAP_ZOOM);
  const pointTo = {
    x: (tapPoint.x - currentPan.x) / currentZoom,
    y: (tapPoint.y - currentPan.y) / currentZoom,
  };
  const rawPan = {
    x: tapPoint.x - pointTo.x * newZoom,
    y: tapPoint.y - pointTo.y * newZoom,
  };

  return {
    zoom: newZoom,
    pan: clampPanOffset(rawPan, canvasSize, newZoom),
  };
}

export interface PanStepInput {
  prevPoint: Point2D;
  nextPoint: Point2D;
  currentPan: Point2D;
  currentZoom: number;
  canvasSize: number;
}

/**
 * Applies a single-finger pan delta from `prevPoint` to `nextPoint`,
 * clamped to calibrated stage bounds.
 */
export function computePanStep(input: PanStepInput): Point2D {
  const { prevPoint, nextPoint, currentPan, currentZoom, canvasSize } = input;
  const rawPan = {
    x: currentPan.x + (nextPoint.x - prevPoint.x),
    y: currentPan.y + (nextPoint.y - prevPoint.y),
  };
  return clampPanOffset(rawPan, canvasSize, currentZoom);
}

/**
 * Evaluates whether a downward touch swipe on the mobile drawer handle should dismiss the drawer.
 */
export function shouldDismissDrawerSwipe(deltaY: number, velocityPxPerMs = 0): boolean {
  if (deltaY >= DRAWER_DISMISS_SWIPE_PX) return true;
  if (deltaY >= 24 && velocityPxPerMs >= DRAWER_DISMISS_VELOCITY) return true;
  return false;
}

export interface TapCandidate {
  startTime: number;
  startPoint: Point2D;
  moved: boolean;
}

/**
 * Returns true once finger travel exceeds `TAP_MOVE_TOLERANCE_PX`, disqualifying
 * the touch from being recognized as a tap.
 */
export function didTouchMoveBeyondTap(startPoint: Point2D, currentPoint: Point2D): boolean {
  return getTouchDistance(startPoint, currentPoint) > TAP_MOVE_TOLERANCE_PX;
}

/**
 * Recognizes a completed tap strictly on touch end (never on touch start),
 * ensuring drags, holds, and canceled touches are never misclassified as taps.
 */
export function isCompletedTap(
  candidate: TapCandidate | null,
  endTime: number,
  endPoint: Point2D
): boolean {
  if (!candidate || candidate.moved) return false;
  if (endTime - candidate.startTime > MAX_TAP_DURATION_MS) return false;
  if (didTouchMoveBeyondTap(candidate.startPoint, endPoint)) return false;
  return true;
}
