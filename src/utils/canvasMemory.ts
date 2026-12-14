/**
 * @module utils/canvasMemory
 *
 * Explicit GPU / offscreen canvas texture and Konva node cache disposal utilities.
 *
 * Mobile browsers (especially iOS WebKit) retain offscreen <canvas> backing stores
 * until explicitly zeroed (`width = 0; height = 0`) even after DOM/Konva references
 * are dropped. These helpers ensure Konva filter caches, layer backing canvases, and
 * temporary export canvases release memory immediately on asset swap or unmount.
 */

import type Konva from 'konva';

/**
 * Maximum device pixel ratio for Konva node `.cache()` offscreen buffers.
 * Capping at 2 prevents 3x/4x mobile screens from allocating 9x–16x RGBA buffers.
 */
export const MAX_CACHE_PIXEL_RATIO = 2;

export function getBoundedCachePixelRatio(): number {
  if (typeof window === 'undefined') return 1;
  const dpr = typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  return Math.min(dpr, MAX_CACHE_PIXEL_RATIO);
}

/**
 * Zeroes an HTMLCanvasElement's dimensions to force immediate backing buffer release.
 */
export function disposeCanvasElement(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  try {
    if ('width' in canvas && typeof canvas.width === 'number') {
      canvas.width = 0;
    }
    if ('height' in canvas && typeof canvas.height === 'number') {
      canvas.height = 0;
    }
  } catch {
    // Ignore read-only mock objects in test harnesses
  }
}

interface KonvaCanvasWrapper {
  _canvas?: HTMLCanvasElement;
}

interface KonvaCacheEntry {
  scene?: KonvaCanvasWrapper;
  hit?: KonvaCanvasWrapper;
}

type KonvaInternalNode = Konva.Node & {
  _cache?: Map<string, KonvaCacheEntry> | Record<string, KonvaCacheEntry>;
  filters?: (filters: unknown[]) => void;
};

type KonvaInternalLayer = Konva.Layer & {
  getCanvas?: () => KonvaCanvasWrapper | undefined;
  hitCanvas?: KonvaCanvasWrapper;
};

/**
 * Disposes any offscreen scene/hit canvases allocated by `node.cache()` and clears filters.
 */
export function disposeKonvaNodeCache(node: Konva.Node | null | undefined): void {
  if (!node) return;
  const internal = node as KonvaInternalNode;

  try {
    const cacheMap = internal._cache;
    if (cacheMap && typeof (cacheMap as Map<string, KonvaCacheEntry>).forEach === 'function') {
      (cacheMap as Map<string, KonvaCacheEntry>).forEach((entry) => {
        if (entry && typeof entry === 'object') {
          if (entry.scene?._canvas) {
            disposeCanvasElement(entry.scene._canvas);
          }
          if (entry.hit?._canvas) {
            disposeCanvasElement(entry.hit._canvas);
          }
        }
      });
    }
  } catch {
    // Defensive guard against Konva internal layout differences
  }

  try {
    if (typeof internal.filters === 'function') {
      internal.filters([]);
    }
  } catch {
    // Ignore if node has no filters method
  }

  try {
    if (typeof node.clearCache === 'function') {
      node.clearCache();
    }
  } catch {
    // Ignore
  }
}

/**
 * Disposes all cached Image nodes and layer backing canvases inside a Konva Stage on unmount.
 */
export function disposeKonvaStageResources(stage: Konva.Stage | null | undefined): void {
  if (!stage) return;

  try {
    if (typeof stage.find === 'function') {
      const imageNodes = stage.find('Image');
      for (const node of imageNodes) {
        disposeKonvaNodeCache(node);
      }
    }
  } catch {
    // Ignore
  }

  try {
    if (typeof stage.getLayers === 'function') {
      const layers = stage.getLayers();
      for (const layer of layers) {
        disposeKonvaNodeCache(layer);
        const internalLayer = layer as KonvaInternalLayer;
        const sceneCanvas = internalLayer.getCanvas?.()?._canvas;
        if (sceneCanvas) {
          disposeCanvasElement(sceneCanvas);
        }
        const hitCanvas = internalLayer.hitCanvas?._canvas;
        if (hitCanvas) {
          disposeCanvasElement(hitCanvas);
        }
      }
    }
  } catch {
    // Ignore
  }
}
