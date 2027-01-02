/**
 * @module store/canvasStore
 *
 * Lightweight reactive canvas state store using React context + useReducer.
 * Manages the active cosmetic loadout and tracks unsaved dirty state.
 * No external state library dependency — tree-shakeable and SSR-safe.
 */

import { createContext, useContext } from 'react';
import type {
  AvatarConfig,
  CritterConfig,
  LandscapeConfig,
  LandscapeTheme,
  CosmeticItem,
} from '../types/avatar';
import type { AchievementCatalogMeta } from '../utils/achievementEntitlements';
import { clampNormalized } from '../utils/coordinateMath';

// ──────────────────────────────────────────────
// State Shape
// ──────────────────────────────────────────────

export interface CanvasState {
  /** Active frame asset ID. */
  frameId: string;
  /** Active background asset ID + day/night theme. */
  backgroundId: string;
  backgroundTheme: LandscapeTheme;
  /** Avatar silhouette, hand-rig, clothing, tint. */
  avatarConfig: AvatarConfig;
  /** Ordered list of attached critters. */
  critters: CritterConfig[];
  /** Landscape habitat config. */
  landscapeConfig: LandscapeConfig;
  /** Whether any unsaved changes exist since last save. */
  isDirty: boolean;
  /** Monotonic counter incremented on each mutation to detect concurrent mid-save edits. */
  dirtyCount: number;
  /** Catalog items indexed by their ID for O(1) lookup. */
  catalogIndex: Record<string, CosmeticItem>;
  /** Earned `@digitalcanopy/achievements` IDs synced from `hub.user_achievements`. */
  unlockedAchievementIds: string[];
  /** Active achievement definitions indexed by `achievement_key` from `hub.achievements`. */
  achievementCatalog: Record<string, AchievementCatalogMeta>;
}

export const defaultCanvasState: CanvasState = {
  frameId: '',
  backgroundId: '',
  backgroundTheme: 'day',
  avatarConfig: { silhouetteId: '' },
  critters: [],
  landscapeConfig: {
    landscapeId: '',
    anchorCoordinates: { x: 0.5, y: 0.75 },
    theme: 'day',
  },
  isDirty: false,
  dirtyCount: 0,
  catalogIndex: {},
  unlockedAchievementIds: [],
  achievementCatalog: {},
};

// ──────────────────────────────────────────────
// Actions
// ──────────────────────────────────────────────

export type CanvasAction =
  | { type: 'SET_FRAME'; frameId: string }
  | { type: 'SET_BACKGROUND'; backgroundId: string }
  | { type: 'SET_BG_THEME'; theme: LandscapeTheme }
  | { type: 'SET_AVATAR_CONFIG'; config: Partial<AvatarConfig> }
  | { type: 'SET_CRITTERS'; critters: CritterConfig[] }
  | { type: 'SET_LANDSCAPE'; config: Partial<LandscapeConfig> }
  | { type: 'SET_CATALOG'; items: CosmeticItem[] }
  | { type: 'SET_UNLOCKED_ACHIEVEMENTS'; achievementIds: string[] }
  | { type: 'SET_ACHIEVEMENT_CATALOG'; achievements: AchievementCatalogMeta[] }
  | { type: 'LOAD_SAVED_LOADOUT'; loadout: Partial<CanvasState> }
  | { type: 'RESET_LOADOUT' }
  | { type: 'MARK_CLEAN'; dirtyCount?: number };

export function canvasReducer(state: CanvasState, action: CanvasAction): CanvasState {
  switch (action.type) {
    case 'SET_FRAME':
      return {
        ...state,
        frameId: action.frameId,
        isDirty: true,
        dirtyCount: (state.dirtyCount ?? 0) + 1,
      };
    case 'SET_BACKGROUND':
      return {
        ...state,
        backgroundId: action.backgroundId,
        isDirty: true,
        dirtyCount: (state.dirtyCount ?? 0) + 1,
      };
    case 'SET_BG_THEME':
      return {
        ...state,
        backgroundTheme: action.theme,
        landscapeConfig: { ...state.landscapeConfig, theme: action.theme },
        isDirty: true,
        dirtyCount: (state.dirtyCount ?? 0) + 1,
      };
    case 'SET_AVATAR_CONFIG':
      return {
        ...state,
        avatarConfig: { ...state.avatarConfig, ...action.config },
        isDirty: true,
        dirtyCount: (state.dirtyCount ?? 0) + 1,
      };
    case 'SET_CRITTERS':
      return {
        ...state,
        critters: action.critters,
        isDirty: true,
        dirtyCount: (state.dirtyCount ?? 0) + 1,
      };
    case 'SET_LANDSCAPE': {
      const nextLandscape: LandscapeConfig = {
        ...state.landscapeConfig,
        ...action.config,
      };
      if (action.config.anchorCoordinates) {
        nextLandscape.anchorCoordinates = clampNormalized(action.config.anchorCoordinates);
      }
      return {
        ...state,
        landscapeConfig: nextLandscape,
        isDirty: true,
        dirtyCount: (state.dirtyCount ?? 0) + 1,
      };
    }
    case 'SET_CATALOG': {
      const catalogIndex: Record<string, CosmeticItem> = {};
      for (const item of action.items) {
        catalogIndex[item.id] = item;
      }
      return { ...state, catalogIndex };
    }
    case 'SET_UNLOCKED_ACHIEVEMENTS':
      return {
        ...state,
        unlockedAchievementIds: Array.from(
          new Set(action.achievementIds.map((id) => id.trim()).filter(Boolean)),
        ),
      };
    case 'SET_ACHIEVEMENT_CATALOG': {
      const achievementCatalog: Record<string, AchievementCatalogMeta> = {};
      for (const entry of action.achievements) {
        const key = entry.achievement_key.trim();
        if (key) {
          achievementCatalog[key] = entry;
        }
      }
      return { ...state, achievementCatalog };
    }
    case 'LOAD_SAVED_LOADOUT':
      return {
        ...state,
        frameId: action.loadout.frameId ?? '',
        backgroundId: action.loadout.backgroundId ?? '',
        backgroundTheme: action.loadout.backgroundTheme ?? 'day',
        avatarConfig: action.loadout.avatarConfig ?? { silhouetteId: '' },
        critters: action.loadout.critters ?? [],
        landscapeConfig: action.loadout.landscapeConfig
          ? {
              ...action.loadout.landscapeConfig,
              anchorCoordinates: clampNormalized(
                action.loadout.landscapeConfig.anchorCoordinates ?? { x: 0.5, y: 0.75 },
              ),
            }
          : {
              landscapeId: '',
              anchorCoordinates: { x: 0.5, y: 0.75 },
              theme: 'day',
            },
        isDirty: false,
        dirtyCount: 0,
      };
    case 'RESET_LOADOUT':
      return {
        ...defaultCanvasState,
        catalogIndex: state.catalogIndex,
        achievementCatalog: state.achievementCatalog,
        unlockedAchievementIds: [],
        isDirty: false,
        dirtyCount: 0,
      };
    case 'MARK_CLEAN':
      if (typeof action.dirtyCount === 'number') {
        if (state.dirtyCount === action.dirtyCount) {
          return { ...state, isDirty: false };
        }
        return state;
      }
      return { ...state, isDirty: false };
    default:
      return state;
  }
}

// ──────────────────────────────────────────────
// Context
// ──────────────────────────────────────────────

export interface CanvasContextValue {
  state: CanvasState;
  dispatch: React.Dispatch<CanvasAction>;
}

export const CanvasContext = createContext<CanvasContextValue | null>(null);

export function useCanvasStore(): CanvasContextValue {
  const ctx = useContext(CanvasContext);
  if (!ctx) {
    throw new Error('useCanvasStore must be used inside <CanvasProvider>');
  }
  return ctx;
}
