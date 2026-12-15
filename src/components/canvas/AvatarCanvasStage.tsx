/**
 * @module components/canvas/AvatarCanvasStage
 *
 * Primary interactive stage for the Avatar Studio customizer.
 *
 * Layer stack (back → front, strict z-order):
 *   1. Background   — day/night ambient environment image
 *   2. Landscape    — isometric terrain anchor / habitat
 *   3. Avatar       — silhouette → clothing → hand-rig composite (translated by anchor offset)
 *   4. Critter      — companion(s) at perch coordinates (CritterAnchorLayer)
 *   5. Frame HUD    — glassmorphic rarity border overlay
 *
 * Canvas is 1024×1024 virtual, auto-scaled to the smallest viewport dimension
 * while maintaining 1:1 aspect ratio. Supports calibrated pinch-zoom, two-finger pan,
 * single-finger drag, double-tap zoom/reset, and mouse-wheel zoom for detail inspection.
 *
 * Texture & cache hygiene:
 *   - Non-interactive layers disable hit-graph allocation (`listening={false}`).
 *   - Tinted Konva caches cap `pixelRatio` at 2 and dispose offscreen backing
 *     canvases immediately on tint/asset/size change or unmount.
 *   - Active images are pinned via `useCanvasImage` so unused textures are
 *     LRU-evicted and released when swapping cosmetics.
 */

import type React from 'react';
import { useEffect, useRef, useState, useCallback } from 'react';
import { Stage, Layer, Image as KonvaImage, Rect, Circle, Group } from 'react-konva';
import type Konva from 'konva';
import { RGB as RGBFilter } from 'konva/lib/filters/RGB';
import { RotateCcw } from 'lucide-react';
import { useCanvasStore } from '../../store/canvasStore';
import { CritterAnchorLayer } from './CritterAnchorLayer';
import { clampNormalized } from '../../utils/coordinateMath';
import { useCanvasImage } from '../../utils/useCanvasImage';
import {
  assembleAvatarLayers,
  resolveManifestAssetUrl,
  resolveSpriteCrop,
} from '../../utils/assetManifest';
import {
  disposeKonvaNodeCache,
  disposeKonvaStageResources,
  getBoundedCachePixelRatio,
} from '../../utils/canvasMemory';
import {
  clampPanOffset,
  computeDoubleTapTransform,
  computePanStep,
  computePinchTransform,
  computeWheelZoomTransform,
  didTouchMoveBeyondTap,
  DOUBLE_TAP_DELAY_MS,
  DOUBLE_TAP_MAX_DIST_PX,
  getTouchCenter,
  getTouchDistance,
  isCompletedTap,
  type Point2D,
  type TapCandidate,
} from '../../utils/gestureCalibration';

// ──────────────────────────────────────────────
// Virtual canvas constants
// ──────────────────────────────────────────────

const VIRTUAL_SIZE = 1024;

// ──────────────────────────────────────────────
// Hex colour → Konva RGBA filter values
// ──────────────────────────────────────────────

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const result = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!result) return null;
  return {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16),
  };
}

// ──────────────────────────────────────────────
// Clean vector fallbacks (no overlapping text ghosting)
// ──────────────────────────────────────────────

export interface NeutralAvatarSilhouetteProps {
  size: number;
  tintColor?: string;
}

export const NeutralAvatarSilhouette: React.FC<NeutralAvatarSilhouetteProps> = ({
  size,
  tintColor,
}) => {
  const fillColor = tintColor || '#334155';
  const headRadius = size * 0.14;
  const centerX = size * 0.5;
  const headCenterY = size * 0.38;
  const torsoWidth = size * 0.38;
  const torsoHeight = size * 0.32;
  const torsoX = centerX - torsoWidth / 2;
  const torsoY = headCenterY + headRadius * 0.9;

  return (
    <Group name="fallback-silhouette" opacity={0.6}>
      <Circle x={centerX} y={headCenterY} radius={headRadius} fill={fillColor} />
      <Rect
        x={torsoX}
        y={torsoY}
        width={torsoWidth}
        height={torsoHeight}
        fill={fillColor}
        cornerRadius={[Math.round(size * 0.1), Math.round(size * 0.1), 0, 0]}
      />
    </Group>
  );
};

export interface NeutralFrameOutlineProps {
  size: number;
}

export const NeutralFrameOutline: React.FC<NeutralFrameOutlineProps> = ({ size }) => {
  const margin = Math.round(size * 0.03);
  const dimension = size - margin * 2;
  return (
    <Group name="fallback-frame-outline" opacity={0.5}>
      <Rect
        x={margin}
        y={margin}
        width={dimension}
        height={dimension}
        stroke="rgba(255,255,255,0.15)"
        strokeWidth={Math.max(1.5, Math.round(size * 0.003))}
        cornerRadius={Math.round(size * 0.03)}
      />
    </Group>
  );
};

export interface NeutralBackgroundFallbackProps {
  size: number;
  theme?: 'day' | 'night';
}

export const NeutralBackgroundFallback: React.FC<NeutralBackgroundFallbackProps> = ({
  size,
  theme = 'day',
}) => {
  const bgColor = theme === 'night' ? '#090d16' : '#0f172a';
  return <Rect width={size} height={size} fill={bgColor} />;
};

// ──────────────────────────────────────────────
// Full-size image layer (with optional RGBA tint and clean fallbacks)
// ──────────────────────────────────────────────

export type FallbackType = 'silhouette' | 'frame' | 'background' | 'landscape' | 'none';

interface AssetImageLayerProps {
  assetUrl: string | undefined;
  fallbackType?: FallbackType;
  theme?: 'day' | 'night';
  size: number;
  /**
   * Hex tint color (e.g. "#DC2626"). When provided, applies a Konva RGBA
   * colour-replacement filter to the image pixels. Requires cache() to be
   * called on the Konva node whenever the tint changes.
   */
  tintColor?: string;
  opacity?: number;
  crop?: { x: number; y: number; width: number; height: number };
}

const AssetImageLayer: React.FC<AssetImageLayerProps> = ({
  assetUrl,
  fallbackType = 'none',
  theme = 'day',
  size,
  tintColor,
  opacity = 1,
  crop,
}) => {
  const img = useCanvasImage(assetUrl);
  const nodeRef = useRef<Konva.Image>(null);

  // Apply/remove RGBA tint filter whenever tintColor, image, or canvas size changes.
  useEffect(() => {
    const node = nodeRef.current;
    if (!node || !img) return;

    if (tintColor) {
      const rgb = hexToRgb(tintColor);
      if (rgb) {
        disposeKonvaNodeCache(node);
        node.red(rgb.r);
        node.green(rgb.g);
        node.blue(rgb.b);
        node.filters([RGBFilter]);
        node.cache({ pixelRatio: getBoundedCachePixelRatio() });
      }
    } else {
      disposeKonvaNodeCache(node);
    }
    node.getLayer()?.batchDraw();

    return () => {
      disposeKonvaNodeCache(node);
    };
  }, [tintColor, img, size]);

  if (!img) {
    if (fallbackType === 'silhouette') {
      return <NeutralAvatarSilhouette size={size} tintColor={tintColor} />;
    }
    if (fallbackType === 'frame') {
      return <NeutralFrameOutline size={size} />;
    }
    if (fallbackType === 'background') {
      return <NeutralBackgroundFallback size={size} theme={theme} />;
    }
    return null;
  }

  return (
    <KonvaImage
      ref={nodeRef}
      name={assetUrl ? `asset-image:${assetUrl}` : 'asset-image'}
      image={img}
      x={0}
      y={0}
      width={size}
      height={size}
      crop={crop}
      opacity={opacity}
    />
  );
};

// ──────────────────────────────────────────────
// Main Stage
// ──────────────────────────────────────────────

export interface AvatarCanvasStageProps {
  stageRef?: React.RefObject<Konva.Stage | null>;
}

export const AvatarCanvasStage: React.FC<AvatarCanvasStageProps> = ({
  stageRef: externalStageRef,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const internalStageRef = useRef<Konva.Stage | null>(null);
  const stageRef = externalStageRef ?? internalStageRef;

  const { state } = useCanvasStore();
  const { avatarConfig, catalogIndex, landscapeConfig, backgroundId, frameId } = state;

  // ── Responsive sizing ──────────────────────
  const [canvasSize, setCanvasSize] = useState(VIRTUAL_SIZE);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const side = Math.floor(Math.min(entry.contentRect.width, entry.contentRect.height));
      setCanvasSize(Math.max(side, 200));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Dispose Konva offscreen caches and layer canvases on stage unmount
  useEffect(() => {
    const ref = stageRef;
    return () => {
      disposeKonvaStageResources(ref.current);
    };
  }, [stageRef]);

  const scale = canvasSize / VIRTUAL_SIZE;

  // ── Zoom + Pan state ───────────────────────
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState<Point2D>({ x: 0, y: 0 });
  const [isPinching, setIsPinching] = useState(false);
  const [isPostPinchPanning, setIsPostPinchPanning] = useState(false);

  // Refs for gesture tracking without forcing per-pixel re-renders on stationary/start events
  const zoomRef = useRef(zoom);
  const panRef = useRef(panOffset);

  const pinchStateRef = useRef<{ lastCenter: Point2D; lastDist: number } | null>(null);
  const postPinchPanRef = useRef<{ touchId: number; lastPoint: Point2D } | null>(null);
  const activeTapRef = useRef<TapCandidate | null>(null);
  const lastTapRef = useRef<{ time: number; point: Point2D } | null>(null);

  const resetViewport = useCallback(() => {
    pinchStateRef.current = null;
    postPinchPanRef.current = null;
    activeTapRef.current = null;
    lastTapRef.current = null;
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    stageRef.current?.draggable(true);
    setIsPinching(false);
    setIsPostPinchPanning(false);
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
  }, [stageRef]);

  const toStageLocalPoint = useCallback((clientX: number, clientY: number): Point2D => {
    const stageEl = stageRef.current?.container();
    const rect = stageEl?.getBoundingClientRect() ?? containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }, [stageRef]);

  const handleWheel = useCallback((e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;

    const pointer =
      stage.getPointerPosition() ??
      (Number.isFinite(e.evt.clientX) && Number.isFinite(e.evt.clientY)
        ? toStageLocalPoint(e.evt.clientX, e.evt.clientY)
        : { x: canvasSize / 2, y: canvasSize / 2 });

    const next = computeWheelZoomTransform({
      pointer,
      deltaY: e.evt.deltaY,
      currentZoom: stage.scaleX(),
      currentPan: { x: stage.x(), y: stage.y() },
      canvasSize,
    });
    zoomRef.current = next.zoom;
    panRef.current = next.pan;
    setZoom(next.zoom);
    setPanOffset(next.pan);
  }, [stageRef, toStageLocalPoint, canvasSize]);

  const handleTouchStart = useCallback((e: Konva.KonvaEventObject<TouchEvent>) => {
    const touches = e.evt.touches;
    if (touches.length >= 2) {
      e.evt.preventDefault();
      const stage = stageRef.current;
      if (stage) {
        stage.draggable(false);
        if (stage.isDragging()) {
          stage.stopDrag();
        }
      }
      const p1 = toStageLocalPoint(touches[0].clientX, touches[0].clientY);
      const p2 = toStageLocalPoint(touches[1].clientX, touches[1].clientY);
      pinchStateRef.current = {
        lastCenter: getTouchCenter(p1, p2),
        lastDist: getTouchDistance(p1, p2),
      };
      postPinchPanRef.current = null;
      activeTapRef.current = null;
      lastTapRef.current = null;
      setIsPostPinchPanning(false);
      setIsPinching(true);
      return;
    }

    if (touches.length === 1) {
      postPinchPanRef.current = null;
      setIsPostPinchPanning(false);
      stageRef.current?.draggable(true);
      const point = toStageLocalPoint(touches[0].clientX, touches[0].clientY);
      activeTapRef.current = {
        startTime: Date.now(),
        startPoint: point,
        moved: false,
      };
    }
  }, [stageRef, toStageLocalPoint]);

  const handleTouchMove = useCallback((e: Konva.KonvaEventObject<TouchEvent>) => {
    const touches = e.evt.touches;
    if (touches.length === 1) {
      const postPinchPan = postPinchPanRef.current;
      if (postPinchPan) {
        e.evt.preventDefault();
        const touch =
          Array.from(touches).find((t) => t.identifier === postPinchPan.touchId) ?? touches[0];
        const point = toStageLocalPoint(touch.clientX, touch.clientY);
        const nextPan = computePanStep({
          prevPoint: postPinchPan.lastPoint,
          nextPoint: point,
          currentPan: panRef.current,
          currentZoom: zoomRef.current,
          canvasSize,
        });
        panRef.current = nextPan;
        setPanOffset(nextPan);
        postPinchPanRef.current = {
          touchId: touch.identifier,
          lastPoint: point,
        };
        return;
      }

      const candidate = activeTapRef.current;
      if (candidate && !candidate.moved) {
        const point = toStageLocalPoint(touches[0].clientX, touches[0].clientY);
        if (didTouchMoveBeyondTap(candidate.startPoint, point)) {
          candidate.moved = true;
          lastTapRef.current = null;
        }
      }
      return;
    }

    if (touches.length < 2) return;

    e.evt.preventDefault();
    postPinchPanRef.current = null;
    setIsPostPinchPanning(false);
    activeTapRef.current = null;
    lastTapRef.current = null;
    const stage = stageRef.current;
    if (stage) {
      stage.draggable(false);
      if (stage.isDragging()) {
        stage.stopDrag();
      }
    }

    const p1 = toStageLocalPoint(touches[0].clientX, touches[0].clientY);
    const p2 = toStageLocalPoint(touches[1].clientX, touches[1].clientY);
    const nextCenter = getTouchCenter(p1, p2);
    const nextDist = getTouchDistance(p1, p2);

    const prev = pinchStateRef.current;
    if (!prev) {
      pinchStateRef.current = { lastCenter: nextCenter, lastDist: nextDist };
      return;
    }

    const next = computePinchTransform({
      prevCenter: prev.lastCenter,
      prevDist: prev.lastDist,
      nextCenter,
      nextDist,
      currentZoom: zoomRef.current,
      currentPan: panRef.current,
      canvasSize,
    });

    if (next) {
      zoomRef.current = next.zoom;
      panRef.current = next.pan;
      setZoom(next.zoom);
      setPanOffset(next.pan);
      pinchStateRef.current = { lastCenter: nextCenter, lastDist: nextDist };
    }
  }, [stageRef, toStageLocalPoint, canvasSize]);

  const handleTouchEnd = useCallback((e: Konva.KonvaEventObject<TouchEvent>) => {
    const wasPinching = pinchStateRef.current !== null;
    if (e.evt.touches.length === 1 && wasPinching) {
      // Seed one-finger pan from the surviving contact when lifting one finger off a pinch
      pinchStateRef.current = null;
      setIsPinching(false);
      activeTapRef.current = null;
      lastTapRef.current = null;
      const remainingTouch = e.evt.touches[0];
      postPinchPanRef.current = {
        touchId: remainingTouch.identifier,
        lastPoint: toStageLocalPoint(remainingTouch.clientX, remainingTouch.clientY),
      };
      setIsPostPinchPanning(true);
      return;
    }

    if (e.evt.touches.length < 2) {
      pinchStateRef.current = null;
      setIsPinching(false);
    }

    if (e.evt.touches.length === 0) {
      if (postPinchPanRef.current) {
        postPinchPanRef.current = null;
        setIsPostPinchPanning(false);
        stageRef.current?.draggable(true);
        activeTapRef.current = null;
        lastTapRef.current = null;
        return;
      }

      if (e.evt.changedTouches.length === 1) {
        const candidate = activeTapRef.current;
        activeTapRef.current = null;
        const touch = e.evt.changedTouches[0];
        const endPoint = toStageLocalPoint(touch.clientX, touch.clientY);
        const now = Date.now();

        if (isCompletedTap(candidate, now, endPoint)) {
          const prevTap = lastTapRef.current;
          if (
            prevTap &&
            now - prevTap.time <= DOUBLE_TAP_DELAY_MS &&
            getTouchDistance(prevTap.point, endPoint) <= DOUBLE_TAP_MAX_DIST_PX
          ) {
            e.evt.preventDefault();
            lastTapRef.current = null;
            const next = computeDoubleTapTransform({
              tapPoint: endPoint,
              currentZoom: zoomRef.current,
              currentPan: panRef.current,
              canvasSize,
            });
            zoomRef.current = next.zoom;
            panRef.current = next.pan;
            setZoom(next.zoom);
            setPanOffset(next.pan);
          } else {
            lastTapRef.current = { time: now, point: endPoint };
          }
        } else {
          lastTapRef.current = null;
        }
      }
    }
  }, [stageRef, toStageLocalPoint, canvasSize]);

  const handleTouchCancel = useCallback(() => {
    activeTapRef.current = null;
    lastTapRef.current = null;
    pinchStateRef.current = null;
    postPinchPanRef.current = null;
    stageRef.current?.draggable(true);
    setIsPinching(false);
    setIsPostPinchPanning(false);
  }, [stageRef]);

  const handleDragBound = useCallback(
    (pos: Point2D): Point2D => clampPanOffset(pos, canvasSize, zoomRef.current),
    [canvasSize]
  );

  const handleDragStart = useCallback(() => {
    activeTapRef.current = null;
    lastTapRef.current = null;
  }, []);

  const handleDragEnd = useCallback((e: Konva.KonvaEventObject<DragEvent>) => {
    if (e.target !== stageRef.current) return;
    if (pinchStateRef.current !== null || postPinchPanRef.current !== null) return;
    const clamped = clampPanOffset({ x: e.target.x(), y: e.target.y() }, canvasSize, zoomRef.current);
    panRef.current = clamped;
    setPanOffset(clamped);
  }, [stageRef, canvasSize]);

  const isViewportModified =
    Math.abs(zoom - 1) > 0.01 || Math.abs(panOffset.x) > 1 || Math.abs(panOffset.y) > 1;

  // ── Asset URL resolution & multi-layer assembly ──
  const bgItem = catalogIndex[backgroundId];
  const frameItem = catalogIndex[frameId];
  const landscapeItem = catalogIndex[landscapeConfig.landscapeId];
  const bgUrl = resolveManifestAssetUrl(backgroundId, catalogIndex);
  const frameUrl = resolveManifestAssetUrl(frameId, catalogIndex);
  const landscapeUrl = resolveManifestAssetUrl(landscapeConfig.landscapeId, catalogIndex);
  const assembledAvatarLayers = assembleAvatarLayers(avatarConfig, catalogIndex);

  /**
   * Avatar + critter anchor offset in pixels.
   * Translates the avatar group by the same delta used by CritterAnchorLayer
   * so companions stay locked to their perch sockets on any landscape anchor.
   * Clamps normalized coordinates to [0, 1] identically to CritterAnchorLayer (Fixes Devin BUG_0006).
   */
  const clampedAnchor = clampNormalized(landscapeConfig.anchorCoordinates);
  const anchorOffsetPx = {
    x: (clampedAnchor.x - 0.5) * canvasSize,
    y: (clampedAnchor.y - 0.75) * canvasSize,
  };

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full touch-none select-none items-center justify-center bg-slate-950"
      aria-label="Avatar canvas stage"
      data-zoom={zoom.toFixed(2)}
      data-pan-x={Math.round(panOffset.x)}
      data-pan-y={Math.round(panOffset.y)}
    >
      {isViewportModified && (
        <button
          type="button"
          data-testid="reset-view-button"
          aria-label="Reset canvas view"
          onClick={resetViewport}
          className="absolute bottom-3 right-3 z-20 flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-200 shadow-lg backdrop-blur hover:bg-slate-800 hover:text-white transition-colors"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Reset View</span>
        </button>
      )}

      <Stage
        ref={stageRef as unknown as React.RefObject<Konva.Stage>}
        width={canvasSize}
        height={canvasSize}
        scaleX={zoom}
        scaleY={zoom}
        x={panOffset.x}
        y={panOffset.y}
        draggable={!isPinching && !isPostPinchPanning}
        dragBoundFunc={handleDragBound}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        {/* ── Layer 1: Background ── */}
        <Layer name="background" clearBeforeDraw={true} listening={false}>
          <AssetImageLayer
            assetUrl={bgUrl}
            fallbackType="background"
            theme={state.backgroundTheme}
            size={canvasSize}
            crop={resolveSpriteCrop(bgItem)}
          />
        </Layer>

        {/* ── Layer 2: Landscape / Isometric Terrain ── */}
        <Layer name="landscape" clearBeforeDraw={true} listening={false}>
          <AssetImageLayer
            assetUrl={landscapeUrl}
            fallbackType="landscape"
            size={canvasSize}
            crop={resolveSpriteCrop(landscapeItem)}
          />
        </Layer>

        {/* ── Layer 3: Ordered Modular Avatar (@digitalcanopy/assets Assembler) ── */}
        <Layer name="avatar" clearBeforeDraw={true} listening={false}>
          <Group x={anchorOffsetPx.x} y={anchorOffsetPx.y}>
            {assembledAvatarLayers.map((layer) => (
              <AssetImageLayer
                key={layer.slot}
                assetUrl={layer.assetUrl}
                fallbackType={layer.slot === 'silhouetteId' ? 'silhouette' : 'none'}
                size={canvasSize}
                tintColor={layer.tintColor}
                crop={layer.crop}
              />
            ))}
          </Group>
        </Layer>

        {/* ── Layer 4: Critter companions (anchor-coordinated) ── */}
        <CritterAnchorLayer
          critters={state.critters}
          catalogIndex={catalogIndex}
          anchorOffset={landscapeConfig.anchorCoordinates}
          canvasSize={canvasSize}
          scale={scale}
        />

        {/* ── Layer 5: Glassmorphic Frame HUD overlay ── */}
        <Layer name="frame-hud" clearBeforeDraw={true} listening={false}>
          <AssetImageLayer
            assetUrl={frameUrl}
            fallbackType="frame"
            size={canvasSize}
            crop={resolveSpriteCrop(frameItem)}
            opacity={0.9}
          />
        </Layer>
      </Stage>
    </div>
  );
};
