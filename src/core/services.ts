/**
 * Cross-module read services. Each interface here is *provided* by exactly one
 * module and *consumed* by any other, via `ctx.services.get(Key)`. Interfaces
 * are views: they expose stable read access (plus a few carefully-scoped
 * transactional calls like Market.buy) without leaking module internals.
 *
 * Provider → key map:
 *   world     → WorldQueryKey, LodKey, WeatherKey, StructureIndexKey
 *   city      → CityDirectoryKey
 *   economy   → MarketKey
 *   npc       → NpcDirectoryKey
 *   ecosystem → EcosystemQueryKey
 *   faction   → FactionDirectoryKey
 *   survival  → ItemCatalogKey, PlayerKey
 *   quest     → QuestBoardKey
 */

import type { Entity } from './ecs.js';
import type {
  BiomeId,
  BuildingKind,
  CaravanId,
  CityId,
  CitySpecialization,
  DamageType,
  DiplomaticStance,
  DiseaseId,
  DistrictKind,
  FactionId,
  FactionKind,
  GoodId,
  NpcId,
  QuestId,
  RegionId,
  RouteId,
  SkillId,
  SpeciesId,
  StructureId,
  StructureKind,
  TechId,
  WeatherKind,
  WorldPos,
} from './domain.js';
import { ServiceKey } from './module.js';

// ---------------------------------------------------------------------------
// World geography (provider: world)

export interface ClimateSample {
  /** Annual mean, °C-ish scale (season/weather adjustments layered on top). */
  temperature: number;
  /** 0..1 moisture. */
  moisture: number;
}

export interface WorldQuery {
  /** Terrain elevation in meters; sea level = 0, negative under water. */
  elevationAt(x: number, y: number): number;
  biomeAt(x: number, y: number): BiomeId;
  isWater(x: number, y: number): boolean;
  climateAt(x: number, y: number): ClimateSample;
  /** 0..1 agricultural fertility (floodplains high, desert/rock low). */
  fertilityAt(x: number, y: number): number;
  /** 0..1 subsurface ore richness for siting mines and mining cities. */
  oreRichnessAt(x: number, y: number): number;
  /**
   * Signed cave-density sample; > 0 is solid rock, < 0 is open cave.
   * z in meters below the surface (positive = deeper).
   */
  sampleCaveDensity(x: number, y: number, z: number): number;
}

export const WorldQueryKey = new ServiceKey<WorldQuery>('world.query');

// ---------------------------------------------------------------------------
// Simulation LOD (provider: world)

export type LodTier = 'active' | 'warm' | 'cold';

export interface LodQuery {
  tierOf(region: RegionId): LodTier;
  tierAt(pos: WorldPos): LodTier;
  activeRegions(): readonly RegionId[];
  warmRegions(): readonly RegionId[];
}

export const LodKey = new ServiceKey<LodQuery>('world.lod');

// ---------------------------------------------------------------------------
// Weather (provider: world)

export interface WeatherState {
  kind: WeatherKind;
  /** 0..1 severity. */
  intensity: number;
}

export interface WeatherQuery {
  weatherAt(region: RegionId): WeatherState;
  /** Effective air temperature now (climate + season + weather), °C-ish. */
  effectiveTemperatureAt(pos: WorldPos): number;
}

export const WeatherKey = new ServiceKey<WeatherQuery>('world.weather');

// ---------------------------------------------------------------------------
// Generated structures (provider: world)

export interface StructureView {
  id: StructureId;
  kind: StructureKind;
  location: WorldPos;
  region: RegionId;
  name: string;
  /** 0..1 danger level (monsters, traps, bandit occupancy). */
  danger: number;
  looted: boolean;
}

export interface StructureIndex {
  structuresIn(region: RegionId): readonly StructureView[];
  structuresNear(pos: WorldPos, radiusTiles: number): readonly StructureView[];
  get(id: StructureId): StructureView | undefined;
  markLooted(id: StructureId): void;
}

export const StructureIndexKey = new ServiceKey<StructureIndex>('world.structures');

// ---------------------------------------------------------------------------
// Cities (provider: city)

export interface DistrictView {
  kind: DistrictKind;
  /** Approximate tile footprint of the district. */
  center: WorldPos;
  radius: number;
  buildingCount: number;
}

export interface BuildingView {
  kind: BuildingKind;
  location: WorldPos;
  district: DistrictKind;
  jobs: number;
}

export interface CityView {
  id: CityId;
  name: string;
  location: WorldPos;
  region: RegionId;
  specialization: CitySpecialization;
  population: number;
  wealth: number;
  /** Days of food reserve at current consumption. */
  foodReserveDays: number;
  /** 0..1 civic stability; low values risk unrest and collapse. */
  stability: number;
  faction?: FactionId;
  leader?: NpcId;
  foundedTick: number;
  ruined: boolean;
  /** True for settlements founded by player construction. */
  playerFounded: boolean;
  districts: readonly DistrictView[];
  /** Tiles from center to outer wall/farmland edge. */
  radius: number;
}

export interface CityDirectory {
  cities(): readonly CityView[];
  get(id: CityId): CityView | undefined;
  /** Nearest non-ruined city within maxDist tiles (Infinity = anywhere). */
  nearest(pos: WorldPos, maxDist?: number): CityView | undefined;
  /** City whose footprint contains pos, if any. */
  cityAt(pos: WorldPos): CityView | undefined;
  citiesIn(region: RegionId): readonly CityView[];
  buildingsOf(id: CityId): readonly BuildingView[];
  /** Apply a population delta (migration, plague, war). Clamped at 0. */
  adjustPopulation(id: CityId, delta: number, reason: string): void;
  /**
   * Register a player-founded settlement as a real city record (the building
   * module calls this once thresholds are met). The city module emits
   * SettlementFounded and manages the settlement like any other city.
   */
  foundSettlement(name: string, location: WorldPos, founder: Entity): CityId;
}

export const CityDirectoryKey = new ServiceKey<CityDirectory>('city.directory');

// ---------------------------------------------------------------------------
// Economy (provider: economy)

export interface TradeRouteView {
  id: RouteId;
  from: CityId;
  to: CityId;
  goods: readonly GoodId[];
  /** 0..1 danger; raised by banditry/war events, decays with safe passage. */
  danger: number;
  active: boolean;
}

export interface CaravanView {
  id: CaravanId;
  route: RouteId;
  position: WorldPos;
  cargoValue: number;
}

export interface Market {
  priceOf(city: CityId, good: GoodId): number;
  supplyOf(city: CityId, good: GoodId): number;
  demandOf(city: CityId, good: GoodId): number;
  /**
   * Transactional trade against real supply/demand. Returns the units filled
   * and total cost/revenue. Player and NPC trades both move the market.
   */
  buy(city: CityId, good: GoodId, quantity: number): { filled: number; cost: number };
  sell(city: CityId, good: GoodId, quantity: number): { filled: number; revenue: number };
  routes(): readonly TradeRouteView[];
  routesFrom(city: CityId): readonly TradeRouteView[];
  caravans(): readonly CaravanView[];
}

export const MarketKey = new ServiceKey<Market>('economy.market');

// ---------------------------------------------------------------------------
// NPCs (provider: npc)

export interface NpcView {
  id: NpcId;
  entity: Entity;
  name: string;
  age: number;
  occupation: string;
  home?: CityId;
  faction?: FactionId;
  alive: boolean;
  /** Whether this NPC is permanently concrete (leaders, player contacts). */
  notable: boolean;
  /** -100..100 disposition toward a given entity (player or NPC). */
  dispositionToward(other: Entity): number;
}

export interface NpcDirectory {
  get(id: NpcId): NpcView | undefined;
  byEntity(entity: Entity): NpcView | undefined;
  notablesOf(city: CityId): readonly NpcView[];
  /** Concrete (ECS-instantiated) NPCs currently in a region. */
  activeIn(region: RegionId): readonly NpcView[];
  /** Promote an NPC to notable so LOD never abstracts them away. */
  markNotable(id: NpcId): void;
}

export const NpcDirectoryKey = new ServiceKey<NpcDirectory>('npc.directory');

// ---------------------------------------------------------------------------
// Ecosystem (provider: ecosystem)

export interface EcosystemQuery {
  populationOf(region: RegionId, species: SpeciesId): number;
  speciesIn(region: RegionId): readonly SpeciesId[];
  /** 0..1 how depleted the region's huntable wildlife is. */
  depletionOf(region: RegionId): number;
  /** Remove `count` animals (hunting, predation by cities…). Returns killed. */
  cull(region: RegionId, species: SpeciesId, count: number, reason: string): number;
}

export const EcosystemQueryKey = new ServiceKey<EcosystemQuery>('ecosystem.query');

// ---------------------------------------------------------------------------
// Factions (provider: faction)

export interface FactionView {
  id: FactionId;
  name: string;
  kind: FactionKind;
  capital?: CityId;
  cities: readonly CityId[];
  leader?: NpcId;
  techs: readonly TechId[];
  treasury: number;
  /** Abstract military strength. */
  might: number;
  collapsed: boolean;
}

export interface FactionDirectory {
  factions(): readonly FactionView[];
  get(id: FactionId): FactionView | undefined;
  factionOf(city: CityId): FactionId | undefined;
  stance(a: FactionId, b: FactionId): DiplomaticStance;
  hasTech(id: FactionId, tech: TechId): boolean;
}

export const FactionDirectoryKey = new ServiceKey<FactionDirectory>('faction.directory');

// ---------------------------------------------------------------------------
// Items & player (provider: survival)

export type ItemId = string;

export type ItemKind = 'weapon' | 'armor' | 'tool' | 'food' | 'drink' | 'material' | 'potion' | 'misc';

export interface ItemDef {
  id: ItemId;
  name: string;
  kind: ItemKind;
  weight: number;
  /** Baseline value in coins; markets fluctuate around good-class prices. */
  value: number;
  damage?: number;
  damageType?: DamageType;
  armor?: number;
  nutrition?: number;
  hydration?: number;
  /** Good this item maps to when traded in bulk markets, if any. */
  good?: GoodId;
  /** Skill governing effective use, if any. */
  skill?: SkillId;
}

export interface ItemCatalog {
  get(id: ItemId): ItemDef | undefined;
  all(): readonly ItemDef[];
  byKind(kind: ItemKind): readonly ItemDef[];
}

export const ItemCatalogKey = new ServiceKey<ItemCatalog>('survival.items');

export interface VitalsView {
  hunger: number; // 0 sated .. 100 starving
  thirst: number;
  fatigue: number;
  warmth: number; // negative = freezing, positive = overheating
  bleeding: number;
  poison: number;
  diseases: readonly DiseaseId[];
  brokenBones: number;
}

export interface PlayerAccess {
  /** Spawn the (single-player) player entity; idempotent per engine. */
  spawn(pos: WorldPos): Entity;
  player(): Entity | undefined;
  vitals(entity: Entity): VitalsView | undefined;
  skillLevel(entity: Entity, skill: SkillId): number;
  grantSkillXp(entity: Entity, skill: SkillId, xp: number): void;
  inventoryOf(entity: Entity): ReadonlyMap<ItemId, number>;
  giveItem(entity: Entity, item: ItemId, count: number): void;
  takeItem(entity: Entity, item: ItemId, count: number): number;
  coinsOf(entity: Entity): number;
  adjustCoins(entity: Entity, delta: number): void;
}

export const PlayerKey = new ServiceKey<PlayerAccess>('survival.player');

// ---------------------------------------------------------------------------
// Quests (provider: quest)

export type QuestState = 'offered' | 'active' | 'completed' | 'failed' | 'expired';

export interface QuestView {
  id: QuestId;
  kind: string;
  title: string;
  description: string;
  city?: CityId;
  giver?: NpcId;
  /** Chronicle entry that caused this quest to exist. */
  causeChronicleId: number;
  state: QuestState;
  rewardCoins: number;
  expiresTick?: number;
}

export interface QuestBoard {
  offeredAt(city: CityId): readonly QuestView[];
  all(): readonly QuestView[];
  get(id: QuestId): QuestView | undefined;
  accept(id: QuestId, by: Entity): boolean;
}

export const QuestBoardKey = new ServiceKey<QuestBoard>('quest.board');
