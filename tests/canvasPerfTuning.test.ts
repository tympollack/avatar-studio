import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import {
  clearImageCache,
  loadImage,
  getCachedImage,
  retainImage,
  releaseImage,
  setImageCacheMaxSize,
  getImageCacheStats,
  DEFAULT_MAX_CACHED_IMAGES,
} from '../src/utils/imageCache';
import {
  disposeCanvasElement,
  disposeKonvaNodeCache,
  disposeKonvaStageResources,
  getBoundedCachePixelRatio,
  MAX_CACHE_PIXEL_RATIO,
} from '../src/utils/canvasMemory';
import {
  clampZoom,
  clampPanOffset,
  computePinchTransform,
  computeWheelZoomTransform,
  computeDoubleTapTransform,
  computePanStep,
  shouldDismissDrawerSwipe,
  didTouchMoveBeyondTap,
  isCompletedTap,
  ZOOM_MIN,
  ZOOM_MAX,
  MIN_PINCH_DISTANCE,
  DOUBLE_TAP_ZOOM,
  MAX_TAP_DURATION_MS,
  TAP_MOVE_TOLERANCE_PX,
} from '../src/utils/gestureCalibration';

describe('TASK-AVATAR-PERF-TUNING: Canvas Texture Memory Disposal & Touch Gesture Calibration', () => {
  describe('Bounded LRU Image Cache & Texture Disposal', () => {
    const originalImage = global.Image;

    beforeEach(() => {
      clearImageCache({ dispose: true });
      setImageCacheMaxSize(DEFAULT_MAX_CACHED_IMAGES);
      (global as any).Image = class MockImage {
        crossOrigin = '';
        _src = '';
        complete = false;
        naturalWidth = 0;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;

        get src() {
          return this._src;
        }
        set src(val: string) {
          this._src = val;
          if (val) {
            setTimeout(() => {
              this.complete = true;
              this.naturalWidth = 128;
              this.onload?.();
            }, 2);
          }
        }
      };
    });

    afterEach(() => {
      clearImageCache({ dispose: true });
      setImageCacheMaxSize(DEFAULT_MAX_CACHED_IMAGES);
      global.Image = originalImage;
    });

    it('evicts oldest unpinned textures when cache exceeds maxSize and disposes src', async () => {
      setImageCacheMaxSize(2);

      const url1 = 'https://assets.sunshade.icu/a.png';
      const url2 = 'https://assets.sunshade.icu/b.png';
      const url3 = 'https://assets.sunshade.icu/c.png';

      const img1 = await loadImage(url1);
      await loadImage(url2);
      expect(getImageCacheStats().size).toBe(2);

      // Loading a 3rd unpinned image should evict url1 and clear its src
      await loadImage(url3);
      expect(getImageCacheStats().size).toBe(2);
      expect(getCachedImage(url1)).toBeNull();
      expect(img1.src).toBe('');
      expect(getCachedImage(url2)).not.toBeNull();
      expect(getCachedImage(url3)).not.toBeNull();
    });

    it('protects pinned textures from LRU eviction until released', async () => {
      setImageCacheMaxSize(2);

      const url1 = 'https://assets.sunshade.icu/pinned.png';
      const url2 = 'https://assets.sunshade.icu/unpinned-1.png';
      const url3 = 'https://assets.sunshade.icu/unpinned-2.png';

      await loadImage(url1);
      retainImage(url1);
      await loadImage(url2);

      // Eviction should skip pinned url1 and evict url2 instead
      await loadImage(url3);
      expect(getCachedImage(url1)).not.toBeNull();
      expect(getCachedImage(url2)).toBeNull();
      expect(getCachedImage(url3)).not.toBeNull();
      expect(getImageCacheStats().pinnedCount).toBe(1);

      // Once released and explicitly disposed or evicted on overflow, pinCount drops to 0
      releaseImage(url1, { disposeIfUnused: true });
      expect(getImageCacheStats().pinnedCount).toBe(0);
      expect(getCachedImage(url1)).toBeNull();
    });

    it('promotes recently accessed textures in LRU order on getCachedImage', async () => {
      setImageCacheMaxSize(2);

      const url1 = 'https://assets.sunshade.icu/first.png';
      const url2 = 'https://assets.sunshade.icu/second.png';
      const url3 = 'https://assets.sunshade.icu/third.png';

      await loadImage(url1);
      await loadImage(url2);

      // Touch url1 so url2 becomes the least-recently-used
      expect(getCachedImage(url1)).not.toBeNull();

      await loadImage(url3);
      expect(getCachedImage(url1)).not.toBeNull();
      expect(getCachedImage(url2)).toBeNull();
      expect(getCachedImage(url3)).not.toBeNull();
    });
  });

  describe('Konva & HTMLCanvasElement Memory Disposal', () => {
    it('zeroes width and height on disposeCanvasElement', () => {
      const mockCanvas = { width: 1024, height: 1024 } as HTMLCanvasElement;
      disposeCanvasElement(mockCanvas);
      expect(mockCanvas.width).toBe(0);
      expect(mockCanvas.height).toBe(0);
    });

    it('disposes Konva node cached scene/hit canvases, clears filters, and calls clearCache', () => {
      const sceneCanvas = { width: 512, height: 512 } as HTMLCanvasElement;
      const hitCanvas = { width: 512, height: 512 } as HTMLCanvasElement;

      const mockNode = {
        _cache: new Map([
          [
            'default',
            {
              scene: { _canvas: sceneCanvas },
              hit: { _canvas: hitCanvas },
            },
          ],
        ]),
        filters: jest.fn(),
        clearCache: jest.fn(),
      } as any;

      disposeKonvaNodeCache(mockNode);

      expect(sceneCanvas.width).toBe(0);
      expect(sceneCanvas.height).toBe(0);
      expect(hitCanvas.width).toBe(0);
      expect(hitCanvas.height).toBe(0);
      expect(mockNode.filters).toHaveBeenCalledWith([]);
      expect(mockNode.clearCache).toHaveBeenCalledTimes(1);
    });

    it('disposes all Image node caches and layer canvases via disposeKonvaStageResources', () => {
      const nodeScene = { width: 256, height: 256 } as HTMLCanvasElement;
      const layerScene = { width: 1024, height: 1024 } as HTMLCanvasElement;
      const layerHit = { width: 1024, height: 1024 } as HTMLCanvasElement;

      const mockImageNode = {
        _cache: new Map([['default', { scene: { _canvas: nodeScene } }]]),
        filters: jest.fn(),
        clearCache: jest.fn(),
      };

      const mockLayer = {
        getCanvas: () => ({ _canvas: layerScene }),
        hitCanvas: { _canvas: layerHit },
        clearCache: jest.fn(),
      };

      const mockStage = {
        find: jest.fn().mockReturnValue([mockImageNode]),
        getLayers: jest.fn().mockReturnValue([mockLayer]),
      } as any;

      disposeKonvaStageResources(mockStage);

      expect(nodeScene.width).toBe(0);
      expect(layerScene.width).toBe(0);
      expect(layerHit.width).toBe(0);
      expect(mockImageNode.clearCache).toHaveBeenCalled();
      expect(mockLayer.clearCache).toHaveBeenCalled();
    });

    it('caps cache pixelRatio at MAX_CACHE_PIXEL_RATIO', () => {
      expect(getBoundedCachePixelRatio()).toBeLessThanOrEqual(MAX_CACHE_PIXEL_RATIO);
      expect(getBoundedCachePixelRatio()).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Mobile Touch Gesture Calibration', () => {
    it('clamps zoom strictly between ZOOM_MIN and ZOOM_MAX', () => {
      expect(clampZoom(0.1)).toBe(ZOOM_MIN);
      expect(clampZoom(12)).toBe(ZOOM_MAX);
      expect(clampZoom(Number.NaN)).toBe(1);
      expect(clampZoom(2.25)).toBe(2.25);
    });

    it('clamps pan offset so the stage cannot be dragged completely off-screen', () => {
      const canvasSize = 500;
      const zoom = 2;
      const clampedFarNeg = clampPanOffset({ x: -5000, y: -5000 }, canvasSize, zoom);
      const clampedFarPos = clampPanOffset({ x: 5000, y: 5000 }, canvasSize, zoom);

      expect(clampedFarNeg.x).toBeGreaterThan(-canvasSize * zoom);
      expect(clampedFarNeg.y).toBeGreaterThan(-canvasSize * zoom);
      expect(clampedFarPos.x).toBeLessThan(canvasSize);
      expect(clampedFarPos.y).toBeLessThan(canvasSize);
    });

    it('ignores pinch pairs below MIN_PINCH_DISTANCE or micro-jitter deadzone', () => {
      const tooClose = computePinchTransform({
        prevCenter: { x: 200, y: 200 },
        prevDist: MIN_PINCH_DISTANCE - 2,
        nextCenter: { x: 200, y: 200 },
        nextDist: 40,
        currentZoom: 1,
        currentPan: { x: 0, y: 0 },
        canvasSize: 512,
      });
      expect(tooClose).toBeNull();

      const microJitter = computePinchTransform({
        prevCenter: { x: 200, y: 200 },
        prevDist: 100,
        nextCenter: { x: 200.5, y: 200.5 },
        nextDist: 100.5,
        currentZoom: 1,
        currentPan: { x: 0, y: 0 },
        canvasSize: 512,
      });
      expect(microJitter).toBeNull();
    });

    it('computes focal-point zoom and simultaneous pan on valid pinch gesture', () => {
      const result = computePinchTransform({
        prevCenter: { x: 256, y: 256 },
        prevDist: 100,
        nextCenter: { x: 266, y: 246 },
        nextDist: 200,
        currentZoom: 1,
        currentPan: { x: 0, y: 0 },
        canvasSize: 512,
      });

      expect(result).not.toBeNull();
      expect(result!.zoom).toBeCloseTo(2);
      // World point (256, 256) at 2x scale maps to nextCenter (266, 246) => pan = (266 - 512, 246 - 512)
      expect(result!.pan.x).toBeCloseTo(-246);
      expect(result!.pan.y).toBeCloseTo(-266);
    });

    it('anchors wheel zoom around pointer coordinates', () => {
      const result = computeWheelZoomTransform({
        pointer: { x: 200, y: 200 },
        deltaY: -120,
        currentZoom: 1,
        currentPan: { x: 0, y: 0 },
        canvasSize: 512,
      });
      expect(result.zoom).toBeCloseTo(1.1);
      expect(result.pan.x).toBeCloseTo(-20);
      expect(result.pan.y).toBeCloseTo(-20);
    });

    it('toggles between 2x detail zoom and 1x reset on double-tap', () => {
      const zoomedIn = computeDoubleTapTransform({
        tapPoint: { x: 256, y: 256 },
        currentZoom: 1,
        currentPan: { x: 0, y: 0 },
        canvasSize: 512,
      });
      expect(zoomedIn.zoom).toBe(DOUBLE_TAP_ZOOM);
      expect(zoomedIn.pan.x).toBeCloseTo(-256);
      expect(zoomedIn.pan.y).toBeCloseTo(-256);

      const reset = computeDoubleTapTransform({
        tapPoint: { x: 120, y: 120 },
        currentZoom: zoomedIn.zoom,
        currentPan: zoomedIn.pan,
        canvasSize: 512,
      });
      expect(reset).toEqual({ zoom: 1, pan: { x: 0, y: 0 } });
    });

    it('calibrates mobile drawer swipe-down dismissal by distance and flick velocity', () => {
      expect(shouldDismissDrawerSwipe(20, 0.1)).toBe(false);
      expect(shouldDismissDrawerSwipe(65, 0.2)).toBe(true);
      expect(shouldDismissDrawerSwipe(30, 0.7)).toBe(true);
    });

    it('rejects drags and long-holds as taps so tap-then-drag does not trigger double-tap zoom', () => {
      const startPoint = { x: 180, y: 180 };
      const validCandidate = { startTime: 1000, startPoint, moved: false };

      // Genuine tap within duration and tolerance succeeds
      expect(isCompletedTap(validCandidate, 1120, { x: 183, y: 184 })).toBe(true);

      // Moving beyond TAP_MOVE_TOLERANCE_PX marks touch as a drag, not a tap
      const draggedPoint = { x: 180 + TAP_MOVE_TOLERANCE_PX + 5, y: 180 };
      expect(didTouchMoveBeyondTap(startPoint, draggedPoint)).toBe(true);
      expect(isCompletedTap({ ...validCandidate, moved: true }, 1120, startPoint)).toBe(false);
      expect(isCompletedTap(validCandidate, 1120, draggedPoint)).toBe(false);

      // Long press exceeding MAX_TAP_DURATION_MS is not a tap
      expect(isCompletedTap(validCandidate, 1000 + MAX_TAP_DURATION_MS + 10, startPoint)).toBe(
        false
      );
    });

    it('computes clamped one-finger pan steps for post-pinch continuation', () => {
      const panned = computePanStep({
        prevPoint: { x: 150, y: 150 },
        nextPoint: { x: 210, y: 185 },
        currentPan: { x: -100, y: -80 },
        currentZoom: 2,
        canvasSize: 512,
      });
      expect(panned).toEqual({ x: -40, y: -45 });

      const clamped = computePanStep({
        prevPoint: { x: 0, y: 0 },
        nextPoint: { x: 5000, y: -5000 },
        currentPan: { x: 0, y: 0 },
        currentZoom: 2,
        canvasSize: 512,
      });
      expect(clamped.x).toBeLessThan(512);
      expect(clamped.y).toBeGreaterThan(-1024);
    });
  });
});
