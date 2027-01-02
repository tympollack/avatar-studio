/**
 * @module tests/unlockUiBadges.test
 *
 * Tests for TASK-AVT-UNLOCK-UI-BADGES:
 *   - Calm-language earn-path tooltips powered by @digitalcanopy/ui/web Tooltip
 *   - Locked rarity/tier frame overlays and aria-disabled accessibility
 *   - Guarding locked items against accidental equipping in InspectorDrawer
 */

import { describe, it, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { EarnPathTooltipContent } from '../src/components/inspector/AssetGrid';
import { resolveItemEntitlement } from '../src/utils/achievementEntitlements';
import type { CosmeticItem } from '../src/types/avatar';

const readRepoFile = (relPath: string): string =>
  readFileSync(resolve(process.cwd(), relPath), 'utf8');

describe('TASK-AVT-UNLOCK-UI-BADGES: Earn-Path Tooltips & Locked Rarity Frames', () => {
  it('constructs calm-language EarnPathTooltipContent with app, tier, milestone, and hint', () => {
    const item: CosmeticItem = {
      id: 'frame_tier_sapphire',
      layerType: 'avatar_frame',
      name: 'Sapphire Civic Frame',
      assetUrl: 'https://assets.sunshade.icu/cosmetics/frame_tier_sapphire.png',
      rarity: 'rare',
      metadata: {},
    };
    const entitlement = resolveItemEntitlement(item, []);
    const element = React.createElement(EarnPathTooltipContent, { entitlement });

    expect(element).toBeDefined();
    expect(element.props.entitlement.appLabel).toBe('Votary');
    expect(element.props.entitlement.outline.label).toBe('Sapphire');
    expect(element.props.entitlement.milestoneLabel).toBe('Measured Observer');
    expect(element.props.entitlement.earnPathHint).not.toMatch(/hurry|limited time|buy now|expires/i);
  });

  it('wires portal EarnPathTooltip, corner lock badge, and aria-disabled in AssetGrid', () => {
    const src = readRepoFile('src/components/inspector/AssetGrid.tsx');
    expect(src).toContain("from '../ui/EarnPathTooltip'");
    expect(src).toContain('<EarnPathTooltip');
    expect(src).toContain('data-testid="locked-rarity-badge"');
    expect(src).toContain('aria-disabled={isLocked || undefined}');
    expect(src).toContain('data-tier-outline=');
    expect(src).not.toContain('overscroll-contain');
    // Must not use native disabled attribute on card button (preserves hover/focus tooltips)
    expect(src).not.toMatch(/disabled=\{isLocked\}/);

    const tooltipSrc = readRepoFile('src/components/ui/EarnPathTooltip.tsx');
    expect(tooltipSrc).toContain('createPortal(');
    expect(tooltipSrc).toContain('role="tooltip"');
    expect(tooltipSrc).toContain("e.key === 'Escape'");
  });

  it('resolves entitlements, blocks equipping locked items, and shows calm milestone summary in InspectorDrawer', () => {
    const src = readRepoFile('src/components/inspector/InspectorDrawer.tsx');
    expect(src).toContain('resolveCatalogEntitlements(');
    expect(src).toContain('if (entitlements[id]?.isLocked)');
    expect(src).toContain('entitlements={entitlements}');
    expect(src).toContain('items unlock through SunShade milestones');
    expect(src).toContain('overscroll-contain');
  });
});
