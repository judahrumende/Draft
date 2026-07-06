/**
 * The handful of components shared across module boundaries. Everything else
 * (personality, market state, herd data…) is defined inside its owning module.
 */

import { defineComponent } from './ecs.js';

export interface Position {
  x: number;
  y: number;
}

/** World-space tile position. Present on anything that exists somewhere. */
export const PositionC = defineComponent<Position>('core.position');

export interface Named {
  name: string;
}

export const NamedC = defineComponent<Named>('core.named');

export interface Health {
  hp: number;
  maxHp: number;
}

export const HealthC = defineComponent<Health>('core.health');

/**
 * Marks an entity the world stays concrete around (players, followed NPCs).
 * The world module derives simulation LOD tiers from these (§3.5).
 */
export interface InterestPoint {
  /** Radius in chunks kept at the `active` tier. */
  radiusChunks: number;
}

export const InterestPointC = defineComponent<InterestPoint>('core.interestPoint');

/**
 * Anything that can fight: the player (survival), guards/soldiers (npc),
 * predators and prey (ecosystem). The combat module consumes these; other
 * modules only attach them.
 */
export interface Combatant {
  attack: number;
  defense: number;
  speed: number;
  /** 0..1; below ~0.3 the combatant tries to flee. */
  morale: number;
  aggression: 'passive' | 'defensive' | 'aggressive';
  /** Grouping tag: entities sharing a side never target each other. */
  side: string;
}

export const CombatantC = defineComponent<Combatant>('core.combatant');
