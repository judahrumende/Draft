/**
 * npc module — shared types: the persistent NPC roster record, memories,
 * relationships, per-city pressure tracking, and the per-engine state
 * container. All values are plain JSON-serializable data.
 */

import type { CityId, FactionId, NpcId, SkillId } from '../core/domain.js';
import { defineComponent, type Entity } from '../core/ecs.js';
import { defineEvent } from '../core/events.js';
import type { IdAllocator } from '../core/ids.js';

export type Sex = 'male' | 'female';

/** Occupations rolled from city specialization weights. */
export const ROLLABLE_OCCUPATIONS = [
  'guard',
  'merchant',
  'blacksmith',
  'farmer',
  'priest',
  'scholar',
  'innkeeper',
  'miner',
  'fisher',
  'hunter',
  'noble',
  'soldier',
  'healer',
  'thief',
] as const;
export type RollableOccupation = (typeof ROLLABLE_OCCUPATIONS)[number];

/** 'general' is leader-only flavor; 'child' is pre-apprenticeship. */
export type Occupation = RollableOccupation | 'general' | 'child';

export type RelationshipKind = 'family' | 'friend' | 'rival' | 'employer' | 'debtor';

export type MemoryKind =
  | 'crime'
  | 'gift'
  | 'rescue'
  | 'promise'
  | 'betrayal'
  | 'grief'
  | 'fear'
  | 'renown'
  | 'hardship';

/** Five-axis personality, each 0..1. */
export interface Personality {
  bravery: number;
  empathy: number;
  greed: number;
  discipline: number;
  openness: number;
}

export interface Relationship {
  other: NpcId;
  kind: RelationshipKind;
  /** -1..1; negative = animosity. */
  weight: number;
}

export interface MemoryRecord {
  /** Tick of the remembered event (not of learning about it). */
  tick: number;
  kind: MemoryKind;
  /** Entity, npc, or city id the memory is about. */
  subject: number;
  /** -1..1 emotional charge. */
  valence: number;
  /** 0..1; decays over time, gates forgetting. */
  importance: number;
  text: string;
  /** True when learned through gossip rather than witnessed. */
  secondhand: boolean;
}

export interface SkillEntry {
  skill: SkillId;
  level: number;
}

/**
 * A permanently-concrete roster NPC. The wider population exists only as city
 * aggregate numbers (ARCHITECTURE §3.5); these named individuals survive LOD
 * abstraction — `entity` is non-null only while their region is active.
 */
export interface NpcRecord {
  id: NpcId;
  name: string;
  age: number;
  sex: Sex;
  personality: Personality;
  occupation: Occupation;
  skills: SkillEntry[];
  goals: string[];
  fears: string[];
  /** 0..1; low = willing to break laws and promises. */
  morality: number;
  wealth: number;
  home: CityId;
  faction: FactionId | null;
  relationships: Relationship[];
  memories: MemoryRecord[];
  notable: boolean;
  alive: boolean;
  /** Concrete ECS agent while the home region is active; else null. */
  entity: Entity | null;
}

/** Distress state of a city, maintained by event listeners. */
export interface CityPressure {
  /** Latest FoodShortage severity, 0 when relieved. */
  foodShortage: number;
  plague: boolean;
  siege: boolean;
  /** Chronicle id of the event that caused the current distress. */
  causeId: number | null;
}

/** A freshly founded (player) settlement still attracting move-ins. */
export interface PendingSettlement {
  city: CityId;
  remaining: number;
  causeId: number | null;
}

/** Per-engine module state; created fresh in init(), captured in closures. */
export interface NpcState {
  /** npc id -> record; insertion order is deterministic. */
  roster: Map<number, NpcRecord>;
  allocator: IdAllocator<NpcId>;
  /** city id -> npc id of its current leader. */
  leaders: Map<number, number>;
  /** city id -> distress state. */
  pressures: Map<number, CityPressure>;
  pendingSettlements: PendingSettlement[];
  /** Last calendar year processed by the aging system. */
  lastYear: number;
  /** Transient: concrete entity -> npc id; rebuilt as regions promote. */
  entityToNpc: Map<number, number>;
}

/** Marks ECS entities owned by the npc roster (for fold/cleanup on restore). */
export const NpcLinkC = defineComponent<{ npc: number }>('npc.link');

/** Module-private event: a memory was passed between related NPCs. */
export const NpcGossiped = defineEvent<{ from: NpcId; to: NpcId; about: number }>('npc:gossiped');

/** Bounded episodic store size per NPC. */
export const MAX_MEMORIES = 40;
