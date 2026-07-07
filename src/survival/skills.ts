/**
 * Use-based skill progression curve (docs/ARCHITECTURE.md §10).
 *
 * Skills have no classes and no caps: every governed action grants xp and the
 * level is a pure function of accumulated xp. The square-root curve gives fast
 * early levels and slow mastery: level 1 at 40 xp, 2 at 160, 3 at 360, 5 at
 * 1000 — a soft cap without hard limits.
 */

/** Xp scale factor of the level curve: level = floor(sqrt(xp / 40)). */
export const XP_CURVE_SCALE = 40;

/** Skill level for a given accumulated xp (0 for negative/zero xp). */
export function levelForXp(xp: number): number {
  return Math.floor(Math.sqrt(Math.max(0, xp) / XP_CURVE_SCALE));
}

/** Minimum accumulated xp required to hold `level`. */
export function xpForLevel(level: number): number {
  return Math.max(0, level) * Math.max(0, level) * XP_CURVE_SCALE;
}
