/**
 * @module utils/achievementEntitlements
 *
 * Declarative entitlement bridge mapping `@digitalcanopy/achievements` IDs and
 * the 6-tier metallic/mineral outline vocabulary (`copper`, `steel`, `jade`,
 * `sapphire`, `ruby`, `obsidian`) to locked/unlocked Avatar Studio layer items.
 *
 * Design principles:
 *   - Zero fake unlocks: when `unlockedAchievementIds` is empty (guest mode or
 *     new account), every achievement-gated item resolves as locked.
 *   - Calm earn-path copy: hints explain which SunShade milestone unlocks an
 *     item without urgency, countdowns, or dark patterns.
 *   - Dual source support: resolves both declarative rules in
 *     `DEFAULT_ACHIEVEMENT_ENTITLEMENTS` and dynamic metadata attached directly
 *     to `hub.cosmetic_items` / `catalog.assets` rows, enriched by active
 *     `hub.achievements` catalog records when loaded.
 */

import { z } from 'zod';
import {
  resolveRarityOutline,
  type AchievementRarity,
} from '@digitalcanopy/achievements/rarity';
import type { CosmeticItem, CosmeticLayerType, CosmeticRarity } from '../types/avatar';

// ──────────────────────────────────────────────
// 6-Tier Outline Vocabulary
// ──────────────────────────────────────────────

export const ACHIEVEMENT_TIER_OUTLINES = [
  'copper',
  'steel',
  'jade',
  'sapphire',
  'ruby',
  'obsidian',
] as const;

export const AchievementTierOutlineSchema = z.enum(ACHIEVEMENT_TIER_OUTLINES);

export type AchievementTierOutline = z.infer<typeof AchievementTierOutlineSchema>;

export interface TierOutlineToken {
  tier: AchievementTierOutline;
  rank: number;
  label: string;
  mappedRarity: AchievementRarity;
  borderColor: string;
  glowColor: string;
  backgroundColor: string;
  textColor: string;
  badgeClassName: string;
}

/**
 * Calm, high-contrast dark-surface outline tokens for the six Avatar Studio
 * achievement frame/accessory tiers.
 */
export const TIER_OUTLINE_TOKENS: Readonly<Record<AchievementTierOutline, TierOutlineToken>> =
  Object.freeze({
    copper: Object.freeze({
      tier: 'copper',
      rank: 0,
      label: 'Copper',
      mappedRarity: 'standard',
      borderColor: '#B87333',
      glowColor: 'rgba(184, 115, 51, 0.28)',
      backgroundColor: 'rgba(184, 115, 51, 0.14)',
      textColor: '#E5B07A',
      badgeClassName: 'border-amber-700/70 bg-amber-950/70 text-amber-200',
    }),
    steel: Object.freeze({
      tier: 'steel',
      rank: 1,
      label: 'Steel',
      mappedRarity: 'standard',
      borderColor: '#94A3B8',
      glowColor: 'rgba(148, 163, 184, 0.26)',
      backgroundColor: 'rgba(148, 163, 184, 0.14)',
      textColor: '#CBD5E1',
      badgeClassName: 'border-slate-500/70 bg-slate-800/80 text-slate-200',
    }),
    jade: Object.freeze({
      tier: 'jade',
      rank: 2,
      label: 'Jade',
      mappedRarity: 'uncommon',
      borderColor: '#10B981',
      glowColor: 'rgba(16, 185, 129, 0.30)',
      backgroundColor: 'rgba(16, 185, 129, 0.14)',
      textColor: '#6EE7B7',
      badgeClassName: 'border-emerald-500/60 bg-emerald-950/70 text-emerald-200',
    }),
    sapphire: Object.freeze({
      tier: 'sapphire',
      rank: 3,
      label: 'Sapphire',
      mappedRarity: 'rare',
      borderColor: '#3B82F6',
      glowColor: 'rgba(59, 130, 246, 0.32)',
      backgroundColor: 'rgba(59, 130, 246, 0.14)',
      textColor: '#93C5FD',
      badgeClassName: 'border-blue-500/60 bg-blue-950/70 text-blue-200',
    }),
    ruby: Object.freeze({
      tier: 'ruby',
      rank: 4,
      label: 'Ruby',
      mappedRarity: 'epic',
      borderColor: '#E11D48',
      glowColor: 'rgba(225, 29, 72, 0.34)',
      backgroundColor: 'rgba(225, 29, 72, 0.14)',
      textColor: '#FDA4AF',
      badgeClassName: 'border-rose-500/60 bg-rose-950/70 text-rose-200',
    }),
    obsidian: Object.freeze({
      tier: 'obsidian',
      rank: 5,
      label: 'Obsidian',
      mappedRarity: 'legendary',
      borderColor: '#A855F7',
      glowColor: 'rgba(168, 85, 247, 0.38)',
      backgroundColor: 'rgba(24, 16, 40, 0.85)',
      textColor: '#E9D5FF',
      badgeClassName: 'border-purple-500/70 bg-slate-950/90 text-purple-200',
    }),
  });

export const TIER_OUTLINE_TO_RARITY: Readonly<Record<AchievementTierOutline, CosmeticRarity>> =
  Object.freeze({
    copper: 'standard',
    steel: 'standard',
    jade: 'uncommon',
    sapphire: 'rare',
    ruby: 'epic',
    obsidian: 'legendary',
  });

export const RARITY_TO_DEFAULT_TIER: Readonly<Record<CosmeticRarity, AchievementTierOutline>> =
  Object.freeze({
    standard: 'steel',
    uncommon: 'jade',
    rare: 'sapphire',
    epic: 'ruby',
    legendary: 'obsidian',
  });

export interface ResolvedCosmeticOutline {
  source: 'tier' | 'rarity';
  tier?: AchievementTierOutline;
  rarity: AchievementRarity;
  label: string;
  borderColor: string;
  glowColor: string;
  backgroundColor: string;
  textColor: string;
  badgeClassName: string;
}

const RARITY_BADGE_CLASSES: Readonly<Record<AchievementRarity, string>> = Object.freeze({
  standard: 'border-slate-500/60 bg-slate-800/80 text-slate-200',
  uncommon: 'border-emerald-500/60 bg-emerald-950/70 text-emerald-200',
  rare: 'border-cyan-500/60 bg-cyan-950/70 text-cyan-200',
  epic: 'border-violet-500/60 bg-violet-950/70 text-violet-200',
  legendary: 'border-amber-500/60 bg-amber-950/70 text-amber-200',
});

// ──────────────────────────────────────────────
// App Labels (for calm earn-path copy)
// ──────────────────────────────────────────────

const KNOWN_APP_LABELS: Readonly<Record<string, string>> = Object.freeze({
  valerie: 'Votary',
  fire_finger: 'Fire Finger',
  ballkick: 'Ball Kick',
  blueprint: 'Blueprint',
  reels: 'Reels & Cast',
  'dart-up': 'Dart Up',
  dart_up: 'Dart Up',
  chess: 'SunShade Chess',
  hub: 'SunShade Hub',
  cozy: 'Cozy',
  pukhuk: 'Puk Huk',
  patchwork: 'Patchwork',
});

export function formatAppLabel(appId: string | undefined | null): string {
  if (!appId) return 'SunShade';
  const normalized = appId.trim().toLowerCase();
  if (KNOWN_APP_LABELS[normalized]) {
    return KNOWN_APP_LABELS[normalized];
  }
  return normalized
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function inferAppIdFromAchievementKey(achievementId: string): string | undefined {
  const colonIdx = achievementId.indexOf(':');
  if (colonIdx > 0) {
    return achievementId.slice(0, colonIdx).trim().toLowerCase();
  }
  if (achievementId.startsWith('blueprint_')) return 'blueprint';
  if (achievementId.startsWith('reels_cast_')) return 'reels';
  return undefined;
}

// ──────────────────────────────────────────────
// Declarative Entitlement Schema & Rules
// ──────────────────────────────────────────────

export interface AchievementEntitlementRule {
  /** Stable cosmetic item ID matching `CosmeticItem.id` in the catalog. */
  itemId: string;
  /** Optional expected layer type for documentation/validation. */
  layerType?: CosmeticLayerType;
  /** Canonical `@digitalcanopy/achievements` ID or `hub.achievements.achievement_key`. */
  achievementId: string;
  /** Friendly ecosystem app name. */
  appLabel: string;
  /** Milestone display title. */
  milestoneLabel: string;
  /** Calm-language unlock description (no urgency, popups, or dark patterns). */
  earnPathHint: string;
  /** Optional 6-tier outline override for this cosmetic item. */
  tierOutline?: AchievementTierOutline;
}

export interface AchievementCatalogMeta {
  achievement_key: string;
  app_id?: string | null;
  name: string;
  description?: string | null;
  points?: number | null;
  metadata?: Record<string, unknown> | null;
}

/**
 * Canonical declarative mappings from real seeded `hub.achievements` keys to
 * equippable Avatar Studio layer items and 6-tier outlines.
 *
 * Every `achievementId` matches an existing migration in
 * `sunshade-db-platform/supabase/migrations/`.
 */
export const DEFAULT_ACHIEVEMENT_ENTITLEMENTS: readonly AchievementEntitlementRule[] =
  Object.freeze([
    // Votary (valerie) civic milestones
    Object.freeze({
      itemId: 'frame_tier_copper',
      layerType: 'avatar_frame',
      achievementId: 'valerie:first_ballot_sealed',
      appLabel: 'Votary',
      milestoneLabel: 'First Ballot Sealed',
      earnPathHint: 'Unlocked by recording your first sealed stance in Votary.',
      tierOutline: 'copper',
    }),
    Object.freeze({
      itemId: 'frame_tier_steel',
      layerType: 'avatar_frame',
      achievementId: 'valerie:premise_auditor',
      appLabel: 'Votary',
      milestoneLabel: 'Premise Auditor',
      earnPathHint: 'Unlocked by submitting a structured question check in Votary.',
      tierOutline: 'steel',
    }),
    Object.freeze({
      itemId: 'frame_tier_jade',
      layerType: 'avatar_frame',
      achievementId: 'valerie:packet_complete',
      appLabel: 'Votary',
      milestoneLabel: 'District Packet Complete',
      earnPathHint: 'Unlocked by completing three connected measures in a Votary topic packet.',
      tierOutline: 'jade',
    }),
    Object.freeze({
      itemId: 'frame_tier_sapphire',
      layerType: 'avatar_frame',
      achievementId: 'valerie:ten_deliberations',
      appLabel: 'Votary',
      milestoneLabel: 'Measured Observer',
      earnPathHint: 'Unlocked by weighing ten civic measures with varied certainty in Votary.',
      tierOutline: 'sapphire',
    }),

    // Fire Finger (fire_finger) mastery milestones
    Object.freeze({
      itemId: 'frame_fire_copper',
      layerType: 'avatar_frame',
      achievementId: 'fire_finger:first_burn',
      appLabel: 'Fire Finger',
      milestoneLabel: 'First Burn',
      earnPathHint: 'Unlocked by clearing Stage 1 in Fire Finger.',
      tierOutline: 'copper',
    }),
    Object.freeze({
      itemId: 'accessory_speed_visor',
      layerType: 'avatar_accessory',
      achievementId: 'fire_finger:speed_demon',
      appLabel: 'Fire Finger',
      milestoneLabel: 'Speed Demon',
      earnPathHint: 'Unlocked by clearing any Fire Finger stage in under 12 seconds.',
      tierOutline: 'jade',
    }),
    Object.freeze({
      itemId: 'frame_flawless_sapphire',
      layerType: 'avatar_frame',
      achievementId: 'fire_finger:flawless_touch',
      appLabel: 'Fire Finger',
      milestoneLabel: 'Flawless Touch',
      earnPathHint: 'Unlocked by clearing Fire Finger Stage 3 with zero wall scrapes.',
      tierOutline: 'sapphire',
    }),
    Object.freeze({
      itemId: 'frame_ghost_ruby',
      layerType: 'avatar_frame',
      achievementId: 'fire_finger:ghost_buster',
      appLabel: 'Fire Finger',
      milestoneLabel: 'Ghost Buster',
      earnPathHint: 'Unlocked by beating a rival ghost time by over 1 second in Fire Finger.',
      tierOutline: 'ruby',
    }),
    Object.freeze({
      itemId: 'frame_tier_obsidian',
      layerType: 'avatar_frame',
      achievementId: 'fire_finger:ice_veins',
      appLabel: 'Fire Finger',
      milestoneLabel: 'Ice Veins',
      earnPathHint: 'Unlocked by clearing Fire Finger Stage 4 without overheating.',
      tierOutline: 'obsidian',
    }),

    // Ball Kick (ballkick) arcade milestones
    Object.freeze({
      itemId: 'accessory_first_break_pin',
      layerType: 'avatar_accessory',
      achievementId: 'ballkick:first_break',
      appLabel: 'Ball Kick',
      milestoneLabel: 'Oops, My Bad',
      earnPathHint: 'Unlocked by breaking your first prop in a clean Ball Kick run.',
      tierOutline: 'copper',
    }),

    // Blueprint, Reels & Cast, Chess ecosystem milestones
    Object.freeze({
      itemId: 'frame_blueprint_steel',
      layerType: 'avatar_frame',
      achievementId: 'blueprint_first_seed',
      appLabel: 'Blueprint',
      milestoneLabel: 'First Seed',
      earnPathHint: 'Unlocked by recording your first learning seed in Blueprint.',
      tierOutline: 'steel',
    }),
    Object.freeze({
      itemId: 'frame_blueprint_jade',
      layerType: 'avatar_frame',
      achievementId: 'blueprint_first_cultivated',
      appLabel: 'Blueprint',
      milestoneLabel: 'First Cultivation',
      earnPathHint: 'Unlocked by cultivating your first learning entry in Blueprint.',
      tierOutline: 'jade',
    }),
    Object.freeze({
      itemId: 'frame_tier_ruby',
      layerType: 'avatar_frame',
      achievementId: 'reels_cast_game_master',
      appLabel: 'Reels & Cast',
      milestoneLabel: 'Game Master',
      earnPathHint: 'Unlocked by winning with three precise blind checks in Reels & Cast.',
      tierOutline: 'ruby',
    }),
    Object.freeze({
      itemId: 'frame_fischer_obsidian',
      layerType: 'avatar_frame',
      achievementId: 'FISCHER_MASTER',
      appLabel: 'SunShade Chess',
      milestoneLabel: 'Fischer Master',
      earnPathHint: 'Unlocked by winning 10 Chess960 matches in a row.',
      tierOutline: 'obsidian',
    }),
  ]);

// ──────────────────────────────────────────────
// Metadata Parsing & Outline Resolution
// ──────────────────────────────────────────────

function readStringField(
  source: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!source) return undefined;
  for (const key of keys) {
    const val = source[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

export function parseTierOutline(raw: unknown): AchievementTierOutline | undefined {
  if (typeof raw !== 'string') return undefined;
  const parsed = AchievementTierOutlineSchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : undefined;
}

/**
 * Resolves the visual outline token for a cosmetic item, preferring any explicit
 * 6-tier outline (`copper`/`steel`/`jade`/`sapphire`/`ruby`/`obsidian`) and
 * falling back to `@digitalcanopy/achievements`'s canonical 5-tier rarity tokens.
 */
export function resolveCosmeticOutline(
  item: Pick<CosmeticItem, 'rarity' | 'metadata'>,
  tierOverride?: AchievementTierOutline,
): ResolvedCosmeticOutline {
  const metadataTier = parseTierOutline(
    readStringField(item.metadata, ['tierOutline', 'tier_outline', 'frameTier', 'frame_tier']),
  );
  const resolvedTier = tierOverride ?? metadataTier;

  if (resolvedTier) {
    const token = TIER_OUTLINE_TOKENS[resolvedTier];
    return {
      source: 'tier',
      tier: token.tier,
      rarity: token.mappedRarity,
      label: token.label,
      borderColor: token.borderColor,
      glowColor: token.glowColor,
      backgroundColor: token.backgroundColor,
      textColor: token.textColor,
      badgeClassName: token.badgeClassName,
    };
  }

  const rarityToken = resolveRarityOutline(item.rarity);
  return {
    source: 'rarity',
    rarity: rarityToken.rarity,
    label: rarityToken.label.charAt(0) + rarityToken.label.slice(1).toLowerCase(),
    borderColor: rarityToken.borderColor,
    glowColor: rarityToken.glowColor,
    backgroundColor: rarityToken.backgroundColor,
    textColor: rarityToken.textColor,
    badgeClassName: RARITY_BADGE_CLASSES[rarityToken.rarity],
  };
}

// ──────────────────────────────────────────────
// Entitlement Resolution
// ──────────────────────────────────────────────

export interface CosmeticEntitlement {
  itemId: string;
  isLocked: boolean;
  unlocked: boolean;
  requiresAchievement: boolean;
  requiredAchievementId?: string;
  appLabel?: string;
  milestoneLabel?: string;
  earnPathHint: string;
  tierOutline?: AchievementTierOutline;
  outline: ResolvedCosmeticOutline;
  reason: 'free' | 'achievement_unlocked' | 'achievement_required';
}

export interface EntitlementResolverOptions {
  rules?: readonly AchievementEntitlementRule[];
  achievementCatalog?: Readonly<Record<string, AchievementCatalogMeta>>;
}

function toUnlockedSet(
  unlockedAchievementIds: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> {
  if (unlockedAchievementIds instanceof Set) {
    const normalized = new Set<string>();
    for (const id of unlockedAchievementIds) {
      const trimmed = id.trim();
      if (trimmed) normalized.add(trimmed);
    }
    return normalized;
  }
  const normalized = new Set<string>();
  for (const id of unlockedAchievementIds) {
    const trimmed = id.trim();
    if (trimmed) normalized.add(trimmed);
  }
  return normalized;
}

function buildRuleMap(
  rules: readonly AchievementEntitlementRule[],
): Map<string, AchievementEntitlementRule> {
  const map = new Map<string, AchievementEntitlementRule>();
  for (const rule of rules) {
    map.set(rule.itemId, rule);
  }
  return map;
}

function buildCalmDefaultHint(appLabel: string, milestoneLabel: string): string {
  return `Unlocked by earning "${milestoneLabel}" in ${appLabel}.`;
}

function resolveItemEntitlementWithMaps(
  item: CosmeticItem,
  unlockedSet: ReadonlySet<string>,
  ruleMap: ReadonlyMap<string, AchievementEntitlementRule>,
  achievementCatalog?: Readonly<Record<string, AchievementCatalogMeta>>,
): CosmeticEntitlement {
  const rule = ruleMap.get(item.id);

  const metadataAchievementId = readStringField(item.metadata, [
    'requiredAchievementId',
    'required_achievement_id',
    'achievementId',
    'achievement_key',
  ]);
  const requiredAchievementId = metadataAchievementId ?? rule?.achievementId;

  const metadataTier = parseTierOutline(
    readStringField(item.metadata, ['tierOutline', 'tier_outline', 'frameTier', 'frame_tier']),
  );
  const tierOutline = metadataTier ?? rule?.tierOutline;
  const outline = resolveCosmeticOutline(item, tierOutline);

  if (!requiredAchievementId) {
    return {
      itemId: item.id,
      isLocked: false,
      unlocked: true,
      requiresAchievement: false,
      earnPathHint: 'Available to equip.',
      tierOutline: outline.tier,
      outline,
      reason: 'free',
    };
  }

  const catalogMeta = achievementCatalog?.[requiredAchievementId];
  const appLabel =
    readStringField(item.metadata, ['appLabel', 'app_label']) ??
    rule?.appLabel ??
    formatAppLabel(catalogMeta?.app_id ?? inferAppIdFromAchievementKey(requiredAchievementId));
  const milestoneLabel =
    readStringField(item.metadata, ['milestoneLabel', 'milestone_label']) ??
    rule?.milestoneLabel ??
    catalogMeta?.name ??
    requiredAchievementId;
  const earnPathHint =
    readStringField(item.metadata, ['unlockHint', 'unlock_hint', 'earnPath', 'earn_path']) ??
    rule?.earnPathHint ??
    (catalogMeta?.description?.trim()
      ? catalogMeta.description.trim()
      : buildCalmDefaultHint(appLabel, milestoneLabel));

  const isEarned = unlockedSet.has(requiredAchievementId);

  return {
    itemId: item.id,
    isLocked: !isEarned,
    unlocked: isEarned,
    requiresAchievement: true,
    requiredAchievementId,
    appLabel,
    milestoneLabel,
    earnPathHint,
    tierOutline: outline.tier,
    outline,
    reason: isEarned ? 'achievement_unlocked' : 'achievement_required',
  };
}

/**
 * Resolves lock/unlock entitlement state for a single catalog item against the
 * user's earned `@digitalcanopy/achievements` IDs.
 */
export function resolveItemEntitlement(
  item: CosmeticItem,
  unlockedAchievementIds: ReadonlySet<string> | readonly string[],
  options: EntitlementResolverOptions = {},
): CosmeticEntitlement {
  const ruleMap = buildRuleMap(options.rules ?? DEFAULT_ACHIEVEMENT_ENTITLEMENTS);
  const unlockedSet = toUnlockedSet(unlockedAchievementIds);
  return resolveItemEntitlementWithMaps(item, unlockedSet, ruleMap, options.achievementCatalog);
}

/**
 * Resolves entitlements for a list of catalog items indexed by `item.id`.
 */
export function resolveCatalogEntitlements(
  items: readonly CosmeticItem[],
  unlockedAchievementIds: ReadonlySet<string> | readonly string[],
  options: EntitlementResolverOptions = {},
): Record<string, CosmeticEntitlement> {
  const result: Record<string, CosmeticEntitlement> = {};
  const ruleMap = buildRuleMap(options.rules ?? DEFAULT_ACHIEVEMENT_ENTITLEMENTS);
  const unlockedSet = toUnlockedSet(unlockedAchievementIds);

  for (const item of items) {
    result[item.id] = resolveItemEntitlementWithMaps(
      item,
      unlockedSet,
      ruleMap,
      options.achievementCatalog,
    );
  }
  return result;
}

/**
 * Convenience predicate returning whether a cosmetic item can currently be equipped.
 */
export function canEquipItem(
  item: CosmeticItem,
  unlockedAchievementIds: ReadonlySet<string> | readonly string[],
  options: EntitlementResolverOptions = {},
): boolean {
  return !resolveItemEntitlement(item, unlockedAchievementIds, options).isLocked;
}

/**
 * Creates a reusable entitlement resolver pre-bound to a custom rule table and
 * optional `hub.achievements` metadata dictionary.
 */
export function createEntitlementResolver(
  rules: readonly AchievementEntitlementRule[] = DEFAULT_ACHIEVEMENT_ENTITLEMENTS,
  achievementCatalog?: Readonly<Record<string, AchievementCatalogMeta>>,
) {
  const ruleMap = buildRuleMap(rules);
  return {
    resolve: (
      item: CosmeticItem,
      unlockedAchievementIds: ReadonlySet<string> | readonly string[],
    ) =>
      resolveItemEntitlementWithMaps(
        item,
        toUnlockedSet(unlockedAchievementIds),
        ruleMap,
        achievementCatalog,
      ),
    resolveAll: (
      items: readonly CosmeticItem[],
      unlockedAchievementIds: ReadonlySet<string> | readonly string[],
    ) => {
      const unlockedSet = toUnlockedSet(unlockedAchievementIds);
      const result: Record<string, CosmeticEntitlement> = {};
      for (const item of items) {
        result[item.id] = resolveItemEntitlementWithMaps(
          item,
          unlockedSet,
          ruleMap,
          achievementCatalog,
        );
      }
      return result;
    },
    canEquip: (
      item: CosmeticItem,
      unlockedAchievementIds: ReadonlySet<string> | readonly string[],
    ) =>
      !resolveItemEntitlementWithMaps(
        item,
        toUnlockedSet(unlockedAchievementIds),
        ruleMap,
        achievementCatalog,
      ).isLocked,
    getRuleForItem: (itemId: string) => ruleMap.get(itemId),
  };
}
