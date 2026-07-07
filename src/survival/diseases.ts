/**
 * Disease profiles for the five canonical DiseaseIds (core/domain.ts).
 *
 * Every disease runs the same three-stage clock — incubating → acute →
 * recovery — measured in whole in-game days from the day it was contracted.
 * During the acute stage the profile's per-day effects apply at full strength;
 * during recovery at 40%; while incubating the disease is dormant (and can
 * still be cleared by an antidote). After recovery ends the disease is cured.
 */

import type { DiseaseId } from '../core/domain.js';

export type DiseaseStage = 'incubating' | 'acute' | 'recovery';

export interface DiseaseProfile {
  readonly id: DiseaseId;
  /** Human-readable name for chronicle messages. */
  readonly name: string;
  readonly incubationDays: number;
  readonly acuteDays: number;
  readonly recoveryDays: number;
  /** Hp drained per acute day (spread continuously across vitals updates). */
  readonly hpPerDay: number;
  /** Extra fatigue accumulated per acute day. */
  readonly fatiguePerDay: number;
  /** Extra hunger accumulated per acute day. */
  readonly hungerPerDay: number;
  /** Extra thirst accumulated per acute day. */
  readonly thirstPerDay: number;
  /** Warmth shift per acute day (negative = chills). */
  readonly warmthPerDay: number;
}

/** Effect strength multiplier applied during the recovery stage. */
export const RECOVERY_EFFECT_SCALE = 0.4;

export const DISEASE_PROFILES: Readonly<Record<DiseaseId, DiseaseProfile>> = {
  greyFever: {
    id: 'greyFever',
    name: 'grey fever',
    incubationDays: 2,
    acuteDays: 4,
    recoveryDays: 3,
    hpPerDay: 4,
    fatiguePerDay: 18,
    hungerPerDay: 6,
    thirstPerDay: 12,
    warmthPerDay: -4,
  },
  marshChill: {
    id: 'marshChill',
    name: 'marsh chill',
    incubationDays: 1,
    acuteDays: 3,
    recoveryDays: 2,
    hpPerDay: 2,
    fatiguePerDay: 12,
    hungerPerDay: 0,
    thirstPerDay: 6,
    warmthPerDay: -10,
  },
  redCough: {
    id: 'redCough',
    name: 'red cough',
    incubationDays: 3,
    acuteDays: 5,
    recoveryDays: 4,
    hpPerDay: 6,
    fatiguePerDay: 14,
    hungerPerDay: 4,
    thirstPerDay: 8,
    warmthPerDay: -2,
  },
  rotPlague: {
    id: 'rotPlague',
    name: 'rot plague',
    incubationDays: 2,
    acuteDays: 6,
    recoveryDays: 5,
    hpPerDay: 12,
    fatiguePerDay: 16,
    hungerPerDay: 14,
    thirstPerDay: 10,
    warmthPerDay: -2,
  },
  sleepingBlight: {
    id: 'sleepingBlight',
    name: 'sleeping blight',
    incubationDays: 4,
    acuteDays: 6,
    recoveryDays: 6,
    hpPerDay: 1,
    fatiguePerDay: 40,
    hungerPerDay: 4,
    thirstPerDay: 4,
    warmthPerDay: 0,
  },
};

/** Stage of a disease `daysSince` whole days after contraction. */
export function stageFor(profile: DiseaseProfile, daysSince: number): DiseaseStage | 'cured' {
  if (daysSince < profile.incubationDays) return 'incubating';
  if (daysSince < profile.incubationDays + profile.acuteDays) return 'acute';
  if (daysSince < profile.incubationDays + profile.acuteDays + profile.recoveryDays) {
    return 'recovery';
  }
  return 'cured';
}
