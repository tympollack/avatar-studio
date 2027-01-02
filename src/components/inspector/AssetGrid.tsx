/**
 * @module components/inspector/AssetGrid
 *
 * Asset selector grid for the inspector drawer.
 *
 * Renders a scrollable grid of thumbnail cards. Each card shows:
 *   - Thumbnail image (or letter placeholder if no assetUrl)
 *   - Item name
 *   - Rarity / 6-tier metallic/mineral border frame (`copper`, `steel`, `jade`,
 *     `sapphire`, `ruby`, `obsidian`)
 *   - Active checkmark overlay when selected
 *   - Calm lock badge + portal-anchored earn-path Tooltip for locked items
 *
 * Selection state: each card's selected state is determined by the
 * `getIsSelected` callback, which the parent computes per-item based on
 * layer type (e.g. body cards compare against silhouetteId, hand-rig cards
 * against handRigId). This avoids the single-selectedId bug where hand-rig
 * selections never showed a checkmark.
 *
 * Performance note: `contentVisibility: auto` is a CSS rendering hint that
 * allows the browser to skip paint/layout for off-screen grid rows. It is NOT
 * JavaScript window-based virtualization — for catalogs > ~300 items, replace
 * with @tanstack/react-virtual or react-window for true DOM windowing.
 */

import type React from 'react';
import { clsx } from 'clsx';
import { Lock } from 'lucide-react';
import type { CosmeticItem } from '../../types/avatar';
import {
  resolveCosmeticOutline,
  type CosmeticEntitlement,
} from '../../utils/achievementEntitlements';
import { EarnPathTooltip } from '../ui/EarnPathTooltip';
import { AssetThumbnail } from './AssetThumbnail';

// ──────────────────────────────────────────────
// Calm Earn-Path Tooltip Content
// ──────────────────────────────────────────────

export interface EarnPathTooltipContentProps {
  entitlement: CosmeticEntitlement;
}

/**
 * Calm-language earn-path hint rendered inside the `@digitalcanopy/ui/web`
 * portal Tooltip for locked achievement cosmetics. Avoids popups, timers,
 * or urgency framing.
 */
export const EarnPathTooltipContent: React.FC<EarnPathTooltipContentProps> = ({
  entitlement,
}) => (
  <div className="max-w-[220px] space-y-1 text-left leading-snug" data-testid="earn-path-tooltip">
    <div className="flex flex-wrap items-center gap-1.5">
      {entitlement.appLabel && (
        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
          {entitlement.appLabel}
        </span>
      )}
      <span
        className={clsx(
          'rounded border px-1.5 py-0.5 text-[10px] font-medium',
          entitlement.outline.badgeClassName,
        )}
      >
        {entitlement.outline.label}
      </span>
    </div>
    {entitlement.milestoneLabel && (
      <p className="text-[11px] font-semibold text-slate-100">
        {entitlement.milestoneLabel}
      </p>
    )}
    <p className="text-[11px] font-normal text-slate-300">
      {entitlement.earnPathHint}
    </p>
  </div>
);

// ──────────────────────────────────────────────
// Single card
// ──────────────────────────────────────────────

interface AssetCardProps {
  item: CosmeticItem;
  isSelected: boolean;
  entitlement?: CosmeticEntitlement;
  onSelect: (id: string) => void;
}

const AssetCard: React.FC<AssetCardProps> = ({
  item,
  isSelected,
  entitlement,
  onSelect,
}) => {
  const outline = entitlement?.outline ?? resolveCosmeticOutline(item);
  const isLocked = Boolean(entitlement?.isLocked);
  const hasVisibleGlow = !isLocked && (outline.source === 'tier' || outline.rarity !== 'standard');

  const cardStyle: React.CSSProperties = {
    borderColor: outline.borderColor,
    boxShadow: hasVisibleGlow ? `0 0 8px ${outline.glowColor}` : undefined,
  };

  const buttonLabel = isLocked && entitlement
    ? `${item.name} (${outline.label}, locked). ${entitlement.earnPathHint}`
    : `Select ${item.name}`;

  const renderButton = (ariaDescribedBy?: string) => (
    <button
      type="button"
      onClick={() => {
        if (!isLocked) {
          onSelect(item.id);
        }
      }}
      aria-pressed={isLocked ? undefined : isSelected}
      aria-disabled={isLocked || undefined}
      aria-describedby={ariaDescribedBy}
      aria-label={buttonLabel}
      data-tier-outline={outline.tier ?? outline.rarity}
      data-locked={isLocked ? 'true' : 'false'}
      style={cardStyle}
      className={clsx(
        'relative flex w-full flex-col items-center gap-1 rounded-lg border-2 p-1.5',
        'bg-slate-800 transition-all duration-150',
        isLocked
          ? 'cursor-help opacity-85 hover:bg-slate-800/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70'
          : isSelected
            ? 'ring-2 ring-indigo-400 ring-offset-2 ring-offset-slate-900 scale-105'
            : 'hover:bg-slate-700',
      )}
    >
      {/* Thumbnail Container */}
      <div className="relative h-14 w-14 overflow-hidden rounded-md bg-slate-900">
        <AssetThumbnail
          item={item}
          className={isLocked ? 'grayscale-[45%] opacity-70' : undefined}
        />

        {/* Locked rarity/tier scrim and calm corner lock badge */}
        {isLocked && (
          <div
            data-testid="locked-rarity-badge"
            aria-hidden="true"
            className="absolute inset-0 z-10 flex items-start justify-end rounded-md bg-slate-950/45 p-1 pointer-events-none"
          >
            <span
              className={clsx(
                'flex h-5 w-5 items-center justify-center rounded-full border shadow-sm',
                outline.badgeClassName,
              )}
            >
              <Lock className="h-3 w-3" />
            </span>
          </div>
        )}

        {/* Active checkmark — visible and styled above thumbnail and fallbacks */}
        {!isLocked && isSelected && (
          <div
            data-testid="selection-checkmark"
            className="absolute inset-0 z-20 flex items-center justify-center rounded-md bg-indigo-600/70 pointer-events-none"
          >
            <svg
              viewBox="0 0 20 20"
              fill="currentColor"
              className="h-6 w-6 text-white drop-shadow"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                clipRule="evenodd"
              />
            </svg>
          </div>
        )}
      </div>

      {/* Label */}
      <span className="max-w-full truncate text-center text-[10px] leading-tight text-slate-300">
        {item.name}
      </span>
    </button>
  );

  if (isLocked && entitlement) {
    return (
      <EarnPathTooltip
        content={<EarnPathTooltipContent entitlement={entitlement} />}
        testID={`unlock-tooltip-${item.id}`}
      >
        {(triggerProps) => renderButton(triggerProps['aria-describedby'])}
      </EarnPathTooltip>
    );
  }

  return renderButton();
};

// ──────────────────────────────────────────────
// Grid
// ──────────────────────────────────────────────

interface AssetGridProps {
  items: CosmeticItem[];
  /**
   * Per-item selection predicate. Called for each card to determine whether
   * it should show the active checkmark. Replaces the single `selectedId`
   * prop so that mixed-layer grids (e.g. Avatar: body + hand-rig + clothing)
   * can independently track selection per layer type.
   */
  getIsSelected: (item: CosmeticItem) => boolean;
  /** Optional resolved achievement entitlements keyed by `item.id`. */
  entitlements?: Readonly<Record<string, CosmeticEntitlement>>;
  onSelect: (id: string) => void;
}

export const AssetGrid: React.FC<AssetGridProps> = ({
  items,
  getIsSelected,
  entitlements,
  onSelect,
}) => {
  if (items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-slate-500">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          className="h-10 w-10 opacity-40"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M3.75 9.75h16.5M3.75 14.25h16.5M9 3.75v16.5M15 3.75v16.5"
          />
        </svg>
        <p className="text-sm">No items in this category</p>
      </div>
    );
  }

  return (
    <div
      className="grid grid-cols-3 gap-2 overflow-y-auto px-2 pb-4"
      style={{ contentVisibility: 'auto' } as React.CSSProperties}
      role="listbox"
      aria-label="Asset selector"
    >
      {items.map((item) => {
        const entitlement = entitlements?.[item.id];
        const isSelected = !entitlement?.isLocked && getIsSelected(item);
        return (
          <div key={item.id} role="option" aria-selected={isSelected}>
            <AssetCard
              item={item}
              isSelected={isSelected}
              entitlement={entitlement}
              onSelect={onSelect}
            />
          </div>
        );
      })}
    </div>
  );
};
