/**
 * @module components/canvas/CritterAnchorLayer
 *
 * Renders all attached critter companions at their correct perch socket
 * positions within the Konva stage.
 *
 * Features:
 *   - Normalised coordinate resolution via coordinateMath utilities.
 *   - Idle bob animation: sinusoidal Y oscillation driven directly on the
 *     Konva Group node via requestAnimationFrame (zero 60fps React re-renders)
 *     and automatically paused when the tab is hidden.
 *   - Scale-stable — positions clamp to canvas bounds on resize.
 *   - Renders an empty <Layer> when no critters are equipped (zero fake data).
 */

import type React from 'react';
import { useEffect, useRef } from 'react';
import { Layer, Image as KonvaImage, Group } from 'react-konva';
import type Konva from 'konva';
import type { CritterConfig, CosmeticItem } from '../../types/avatar';
import type { NormalizedCoord } from '../../utils/coordinateMath';
import { resolvePerchPixel, clampNormalized, VIRTUAL_CANVAS_SIZE } from '../../utils/coordinateMath';
import { useCanvasImage } from '../../utils/useCanvasImage';
import { resolveManifestAssetUrl, resolveSpriteCrop } from '../../utils/assetManifest';
import { disposeKonvaNodeCache } from '../../utils/canvasMemory';

// ──────────────────────────────────────────────
// Constants
// ──────────────────────────────────────────────

/** Critter render size as a fraction of the virtual canvas. */
const CRITTER_SIZE_FRAC = 0.12; // 12% of canvas = 123px on a 1024 virtual canvas

/** Bob amplitude in virtual pixels per perch type. */
const BOB_AMP: Record<string, number> = {
  hover: 8,
  shoulder: 3,
  pocket: 3,
  ground: 2,
};
const BOB_FREQ = 0.0015; // radians per millisecond

// ──────────────────────────────────────────────
// Single animated critter node
// ──────────────────────────────────────────────

interface AnimatedCritterProps {
  critter: CritterConfig;
  catalogIndex: Record<string, CosmeticItem>;
  anchorOffset: NormalizedCoord;
  canvasSize: number;
  scale: number;
  perchCollisionOffset?: number;
}

const AnimatedCritter: React.FC<AnimatedCritterProps> = ({
  critter,
  catalogIndex,
  anchorOffset,
  canvasSize,
  scale,
  perchCollisionOffset = 0,
}) => {
  const item = catalogIndex[critter.critterId];
  const assetUrl = resolveManifestAssetUrl(critter.critterId, catalogIndex);
  const img = useCanvasImage(assetUrl);
  const crop = resolveSpriteCrop(item);
  const groupRef = useRef<Konva.Group>(null);
  const imageRef = useRef<Konva.Image>(null);
  const rafRef = useRef<number>(0);

  const clamped = clampNormalized(anchorOffset);
  const pixel = resolvePerchPixel(critter.perchLocation, clamped, canvasSize);
  const critterSize = CRITTER_SIZE_FRAC * canvasSize;
  const collisionShiftX = perchCollisionOffset * (critterSize * 0.4);
  const baseX = pixel.x - critterSize / 2 + collisionShiftX;
  const baseY = pixel.y - critterSize / 2;

  // Idle bob animation driven directly on Konva node (avoids 60fps React reconciliation)
  // Respects prefers-reduced-motion for accessibility and deterministic visual regression.
  useEffect(() => {
    if (!img) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      const group = groupRef.current;
      if (group) {
        group.y(baseY);
        group.getLayer()?.batchDraw();
      }
      return;
    }

    let startTime: number | null = null;
    const amp = (BOB_AMP[critter.perchLocation] ?? 3) * scale;

    const tick = (ts: number) => {
      if (typeof document !== 'undefined' && document.hidden) {
        rafRef.current = 0;
        return;
      }
      if (startTime === null) startTime = ts;
      const elapsed = ts - startTime;
      const bobY = Math.sin(elapsed * BOB_FREQ * Math.PI * 2) * amp;

      const group = groupRef.current;
      if (group) {
        group.y(baseY + bobY);
        group.getLayer()?.batchDraw();
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (typeof document === 'undefined' || !document.hidden) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }
      } else {
        startTime = null;
        startLoop();
      }
    };

    startLoop();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [img, critter.perchLocation, scale, baseY]);

  useEffect(() => {
    const imageNode = imageRef.current;
    return () => {
      disposeKonvaNodeCache(imageNode);
    };
  }, [assetUrl]);

  if (!img) {
    // Render nothing for unresolved assets — zero fake data / placeholders.
    return null;
  }

  return (
    <Group ref={groupRef} x={baseX} y={baseY}>
      <KonvaImage
        ref={imageRef}
        name={assetUrl ? `asset-image:${assetUrl}` : 'asset-image'}
        image={img}
        width={critterSize}
        height={critterSize}
        crop={crop}
      />
    </Group>
  );
};

// ──────────────────────────────────────────────
// Layer wrapper
// ──────────────────────────────────────────────

interface CritterAnchorLayerProps {
  critters: CritterConfig[];
  catalogIndex: Record<string, CosmeticItem>;
  anchorOffset: NormalizedCoord;
  canvasSize: number;
  scale: number;
}

export const CritterAnchorLayer: React.FC<CritterAnchorLayerProps> = ({
  critters,
  catalogIndex,
  anchorOffset,
  canvasSize,
  scale,
}) => {
  // Guard: empty layer when no critters equipped — no placeholders.
  if (critters.length === 0) {
    return <Layer name="critter-anchors" clearBeforeDraw={true} listening={false} />;
  }

  return (
    <Layer name="critter-anchors" clearBeforeDraw={true} listening={false}>
      {critters.map((critter, idx) => {
        const samePerchPrior = critters
          .slice(0, idx)
          .filter((c) => c.perchLocation === critter.perchLocation).length;

        return (
          <AnimatedCritter
            key={`${critter.critterId}-${idx}`}
            critter={critter}
            catalogIndex={catalogIndex}
            anchorOffset={anchorOffset}
            canvasSize={canvasSize}
            scale={scale}
            perchCollisionOffset={samePerchPrior}
          />
        );
      })}
    </Layer>
  );
};

// Re-export for reference in other canvas modules.
export { VIRTUAL_CANVAS_SIZE };
