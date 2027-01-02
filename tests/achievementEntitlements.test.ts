/**
 * @module tests/achievementEntitlements.test
 *
 * Unit tests for TASK-AVT-ACH-LAYER-BRIDGE:
 *   - 6-tier metallic/mineral outline vocabulary (copper/steel/jade/sapphire/ruby/obsidian)
 *   - Fallback to @digitalcanopy/achievements 5-tier rarity tokens
 *   - Declarative DEFAULT_ACHIEVEMENT_ENTITLEMENTS mapping real seeded hub.achievements keys
 *   - Dynamic metadata overrides enriched by hub.achievements catalog records
 *   - Zero fake unlocks on empty/guest achievement sets
 *   - canvasStore reducer syncing and clearing unlockedAchievementIds on sign-out
 */

import { describe, it, expect } from '@jest/globals';
import {
  ACHIEVEMENT_TIER_OUTLINES,
  DEFAULT_ACHIEVEMENT_ENTITLEMENTS,
  TIER_OUTLINE_TOKENS,
  TIER_OUTLINE_TO_RARITY,
  RARITY_TO_DEFAULT_TIER,
  resolveCosmeticOutline,
  resolveItemEntitlement,
  resolveCatalogEntitlements,
  canEquipItem,
  createEntitlementResolver,
  formatAppLabel,
  parseTierOutline,
  type AchievementCatalogMeta,
} from '../src/utils/achievementEntitlements';
import { canvasReducer, defaultCanvasState } from '../src/store/canvasStore';
import type { CosmeticItem } from '../src/types/avatar';

function makeItem(overrides: Partial<CosmeticItem> & { id: string }): CosmeticItem {
  return {
    layerType: 'avatar_frame',
    name: overrides.id,
    assetUrl: `https://assets.sunshade.icu/cosmetics/${overrides.id}.png`,
    rarity: 'standard',
    metadata: {},
    ...overrides,
  };
}

describe('TASK-AVT-ACH-LAYER-BRIDGE: Achievement Layer Entitlement Resolver', () => {
  describe('6-tier outline vocabulary', () => {
    it('defines all six ordered tiers (copper, steel, jade, sapphire, ruby, obsidian)', () => {
      expect(ACHIEVEMENT_TIER_OUTLINES).toEqual([
        'copper',
        'steel',
        'jade',
        'sapphire',
        'ruby',
        'obsidian',
      ]);

      ACHIEVEMENT_TIER_OUTLINES.forEach((tier, idx) => {
        const token = TIER_OUTLINE_TOKENS[tier];
        expect(token.tier).toBe(tier);
        expect(token.rank).toBe(idx);
        expect(token.borderColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
        expect(TIER_OUTLINE_TO_RARITY[tier]).toBe(token.mappedRarity);
      });
    });

    it('maps every CosmeticRarity to a valid default tier outline', () => {
      expect(RARITY_TO_DEFAULT_TIER.standard).toBe('steel');
      expect(RARITY_TO_DEFAULT_TIER.uncommon).toBe('jade');
      expect(RARITY_TO_DEFAULT_TIER.rare).toBe('sapphire');
      expect(RARITY_TO_DEFAULT_TIER.epic).toBe('ruby');
      expect(RARITY_TO_DEFAULT_TIER.legendary).toBe('obsidian');
    });

    it('parses tier outlines case-insensitively and rejects unknown values', () => {
      expect(parseTierOutline('Sapphire')).toBe('sapphire');
      expect(parseTierOutline('  OBSIDIAN  ')).toBe('obsidian');
      expect(parseTierOutline('diamond')).toBeUndefined();
      expect(parseTierOutline(null)).toBeUndefined();
    });

    it('falls back to @digitalcanopy/achievements rarity tokens when no tier outline is set', () => {
      const rareItem = makeItem({ id: 'plain_rare_item', rarity: 'rare' });
      const outline = resolveCosmeticOutline(rareItem);
      expect(outline.source).toBe('rarity');
      expect(outline.tier).toBeUndefined();
      expect(outline.rarity).toBe('rare');
      expect(outline.label).toBe('Rare');
      expect(outline.borderColor).toBe('#06B6D4');
    });

    it('prefers metadata tierOutline over base rarity', () => {
      const item = makeItem({
        id: 'custom_obsidian_frame',
        rarity: 'standard',
        metadata: { tier_outline: 'obsidian' },
      });
      const outline = resolveCosmeticOutline(item);
      expect(outline.source).toBe('tier');
      expect(outline.tier).toBe('obsidian');
      expect(outline.rarity).toBe('legendary');
      expect(outline.label).toBe('Obsidian');
    });
  });

  describe('Declarative entitlement rules', () => {
    it('contains unique itemIds mapped to real ecosystem achievement keys', () => {
      const itemIds = DEFAULT_ACHIEVEMENT_ENTITLEMENTS.map((r) => r.itemId);
      expect(new Set(itemIds).size).toBe(itemIds.length);

      for (const rule of DEFAULT_ACHIEVEMENT_ENTITLEMENTS) {
        expect(rule.achievementId.length).toBeGreaterThan(0);
        expect(rule.appLabel.length).toBeGreaterThan(0);
        expect(rule.milestoneLabel.length).toBeGreaterThan(0);
        expect(rule.earnPathHint.length).toBeGreaterThan(0);
        if (rule.tierOutline) {
          expect(ACHIEVEMENT_TIER_OUTLINES).toContain(rule.tierOutline);
        }
      }
    });

    it('keeps free items unlocked even with zero achievements (guest mode)', () => {
      const freeItem = makeItem({ id: 'char-skin-tint-1', layerType: 'avatar_base' });
      const entitlement = resolveItemEntitlement(freeItem, []);
      expect(entitlement.isLocked).toBe(false);
      expect(entitlement.unlocked).toBe(true);
      expect(entitlement.requiresAchievement).toBe(false);
      expect(entitlement.reason).toBe('free');
      expect(canEquipItem(freeItem, [])).toBe(true);
    });

    it('locks declarative achievement items when not earned (zero fake unlocks)', () => {
      const sapphireFrame = makeItem({ id: 'frame_tier_sapphire', rarity: 'rare' });
      const locked = resolveItemEntitlement(sapphireFrame, []);

      expect(locked.isLocked).toBe(true);
      expect(locked.unlocked).toBe(false);
      expect(locked.requiresAchievement).toBe(true);
      expect(locked.requiredAchievementId).toBe('valerie:ten_deliberations');
      expect(locked.appLabel).toBe('Votary');
      expect(locked.milestoneLabel).toBe('Measured Observer');
      expect(locked.tierOutline).toBe('sapphire');
      expect(locked.outline.label).toBe('Sapphire');
      expect(locked.reason).toBe('achievement_required');
      expect(canEquipItem(sapphireFrame, [])).toBe(false);
    });

    it('unlocks mapped items when matching achievement ID is earned', () => {
      const obsidianFrame = makeItem({ id: 'frame_tier_obsidian', rarity: 'legendary' });
      const unlocked = resolveItemEntitlement(obsidianFrame, ['fire_finger:ice_veins']);

      expect(unlocked.isLocked).toBe(false);
      expect(unlocked.unlocked).toBe(true);
      expect(unlocked.reason).toBe('achievement_unlocked');
      expect(unlocked.tierOutline).toBe('obsidian');
      expect(canEquipItem(obsidianFrame, new Set(['fire_finger:ice_veins']))).toBe(true);
    });

    it('supports legacy uppercase achievement IDs such as FISCHER_MASTER', () => {
      const chessFrame = makeItem({ id: 'frame_fischer_obsidian', rarity: 'legendary' });
      expect(canEquipItem(chessFrame, ['fischer_master'])).toBe(false);
      expect(canEquipItem(chessFrame, ['FISCHER_MASTER'])).toBe(true);
    });

    it('resolves dynamic metadata-gated items enriched by hub.achievements catalog', () => {
      const dynamicItem = makeItem({
        id: 'accessory_custom_ballkick',
        layerType: 'avatar_accessory',
        metadata: {
          required_achievement_id: 'ballkick:trick_shot',
          tier_outline: 'ruby',
        },
      });
      const catalog: Record<string, AchievementCatalogMeta> = {
        'ballkick:trick_shot': {
          achievement_key: 'ballkick:trick_shot',
          app_id: 'ballkick',
          name: 'Bank Shot',
          description: 'Land a ricochet break off two props.',
        },
      };

      const locked = resolveItemEntitlement(dynamicItem, [], { achievementCatalog: catalog });
      expect(locked.isLocked).toBe(true);
      expect(locked.appLabel).toBe('Ball Kick');
      expect(locked.milestoneLabel).toBe('Bank Shot');
      expect(locked.earnPathHint).toBe('Land a ricochet break off two props.');
      expect(locked.tierOutline).toBe('ruby');
      expect(locked.outline.label).toBe('Ruby');

      const unlocked = resolveItemEntitlement(dynamicItem, ['ballkick:trick_shot'], {
        achievementCatalog: catalog,
      });
      expect(unlocked.isLocked).toBe(false);
    });

    it('supports batch resolution and custom rule tables via createEntitlementResolver', () => {
      const resolver = createEntitlementResolver([
        {
          itemId: 'frame_custom_copper',
          achievementId: 'cozy:first_tea',
          appLabel: 'Cozy',
          milestoneLabel: 'First Steep',
          earnPathHint: 'Unlocked after brewing your first cup in Cozy.',
          tierOutline: 'copper',
        },
      ]);

      const items = [
        makeItem({ id: 'frame_custom_copper' }),
        makeItem({ id: 'frame_plain' }),
      ];

      const map = resolver.resolveAll(items, []);
      expect(map.frame_custom_copper.isLocked).toBe(true);
      expect(map.frame_custom_copper.tierOutline).toBe('copper');
      expect(map.frame_plain.isLocked).toBe(false);

      const batch = resolveCatalogEntitlements(items, ['valerie:first_ballot_sealed']);
      expect(batch.frame_custom_copper.isLocked).toBe(false);
    });

    it('formats app labels cleanly for known and unknown ecosystem IDs', () => {
      expect(formatAppLabel('valerie')).toBe('Votary');
      expect(formatAppLabel('fire_finger')).toBe('Fire Finger');
      expect(formatAppLabel('ballkick')).toBe('Ball Kick');
      expect(formatAppLabel('dart-up')).toBe('Dart Up');
      expect(formatAppLabel('new_app')).toBe('New App');
      expect(formatAppLabel(undefined)).toBe('SunShade');
    });
  });

  describe('canvasStore achievement state', () => {
    it('deduplicates and stores unlockedAchievementIds and achievementCatalog', () => {
      const withUnlocks = canvasReducer(defaultCanvasState, {
        type: 'SET_UNLOCKED_ACHIEVEMENTS',
        achievementIds: ['valerie:first_ballot_sealed', 'valerie:first_ballot_sealed', '  '],
      });
      expect(withUnlocks.unlockedAchievementIds).toEqual(['valerie:first_ballot_sealed']);

      const withCatalog = canvasReducer(withUnlocks, {
        type: 'SET_ACHIEVEMENT_CATALOG',
        achievements: [
          {
            achievement_key: 'valerie:first_ballot_sealed',
            app_id: 'valerie',
            name: 'First Ballot Sealed',
          },
        ],
      });
      expect(withCatalog.achievementCatalog['valerie:first_ballot_sealed']?.name).toBe(
        'First Ballot Sealed',
      );

      const reset = canvasReducer(withCatalog, { type: 'RESET_LOADOUT' });
      expect(reset.unlockedAchievementIds).toEqual([]);
      expect(reset.achievementCatalog['valerie:first_ballot_sealed']).toBeDefined();
    });
  });
});
