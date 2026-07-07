/**
 * The canonical cross-module event vocabulary — the public API each module
 * exposes to the rest of the simulation. Modules may define additional
 * *private* events locally with defineEvent(); anything another module might
 * care about belongs here.
 *
 * `significant: true` events are chronicled (permanent world history) and are
 * the raw material for quests, NPC memories, rumors, and narrative logs.
 */

import type { Entity } from './ecs.js';
import { defineEvent } from './events.js';
import type {
  BuildingKind,
  CaravanId,
  CityId,
  CitySpecialization,
  DiseaseId,
  EncounterId,
  FactionId,
  FactionKind,
  GoodId,
  NpcId,
  QuestId,
  RegionId,
  RouteId,
  Season,
  SkillId,
  SpeciesId,
  StructureId,
  StructureKind,
  TechId,
  WarId,
  WeatherKind,
  WorldPos,
} from './domain.js';

// ---------------------------------------------------------------------------
// Time & weather (emitted by engine / world module)

export const DayStarted = defineEvent<{ day: number; season: Season; year: number }>(
  'time:dayStarted',
);
export const SeasonChanged = defineEvent<{ season: Season; year: number }>(
  'time:seasonChanged',
  { significant: true },
);
export const WeatherChanged = defineEvent<{
  region: RegionId;
  kind: WeatherKind;
  intensity: number;
}>('weather:changed');
export const NaturalDisaster = defineEvent<{
  kind: 'flood' | 'storm' | 'drought' | 'eruption' | 'wildfire';
  region: RegionId;
  location: WorldPos;
}>('weather:disaster', { significant: true });

// ---------------------------------------------------------------------------
// World / structures

export const StructureDiscovered = defineEvent<{
  structure: StructureId;
  kind: StructureKind;
  location: WorldPos;
  by: Entity;
}>('world:structureDiscovered', { significant: true });
export const StructureLooted = defineEvent<{
  structure: StructureId;
  kind: StructureKind;
  by: Entity;
  valueRecovered: number;
}>('world:structureLooted', { significant: true });

// ---------------------------------------------------------------------------
// Cities

export const CityFounded = defineEvent<{
  city: CityId;
  name: string;
  location: WorldPos;
  specialization: CitySpecialization;
  faction?: FactionId;
  byPlayer: boolean;
}>('city:founded', { significant: true });
export const CityGrew = defineEvent<{ city: CityId; population: number; delta: number }>(
  'city:grew',
);
export const CityShrank = defineEvent<{
  city: CityId;
  population: number;
  delta: number;
  reason: string;
}>('city:shrank');
export const DistrictBuilt = defineEvent<{ city: CityId; district: string }>(
  'city:districtBuilt',
  { significant: true },
);
export const FoodShortage = defineEvent<{
  city: CityId;
  /** 0..1, 1 = famine. */
  severity: number;
  reason: string;
}>('city:foodShortage', { significant: true });
export const FoodShortageEnded = defineEvent<{ city: CityId }>('city:foodShortageEnded');
export const PlagueOutbreak = defineEvent<{
  city: CityId;
  disease: DiseaseId;
  infected: number;
}>('city:plagueOutbreak', { significant: true });
export const PlagueEnded = defineEvent<{ city: CityId; disease: DiseaseId; deaths: number }>(
  'city:plagueEnded',
  { significant: true },
);
export const CityAbandoned = defineEvent<{ city: CityId; reason: string }>('city:abandoned', {
  significant: true,
});
export const CityOverrun = defineEvent<{
  city: CityId;
  by: 'monsters' | 'bandits' | FactionId;
}>('city:overrun', { significant: true });
export const CityLeaderChanged = defineEvent<{
  city: CityId;
  leader: NpcId;
  how: 'election' | 'succession' | 'coup' | 'appointment' | 'founding';
}>('city:leaderChanged', { significant: true });
export const CityFestival = defineEvent<{ city: CityId; kind: string }>('city:festival', {
  significant: true,
});

// ---------------------------------------------------------------------------
// Economy

export const PriceSpike = defineEvent<{
  city: CityId;
  good: GoodId;
  price: number;
  prevPrice: number;
}>('economy:priceSpike', { significant: true });
export const PriceCrash = defineEvent<{
  city: CityId;
  good: GoodId;
  price: number;
  prevPrice: number;
}>('economy:priceCrash', { significant: true });
export const TradeRouteOpened = defineEvent<{
  route: RouteId;
  from: CityId;
  to: CityId;
  goods: readonly GoodId[];
}>('economy:tradeRouteOpened', { significant: true });
export const TradeRouteClosed = defineEvent<{ route: RouteId; reason: string }>(
  'economy:tradeRouteClosed',
  { significant: true },
);
export const CaravanDeparted = defineEvent<{
  caravan: CaravanId;
  route: RouteId;
  from: CityId;
  to: CityId;
  cargoValue: number;
}>('economy:caravanDeparted');
export const CaravanArrived = defineEvent<{
  caravan: CaravanId;
  route: RouteId;
  to: CityId;
  cargoValue: number;
}>('economy:caravanArrived');
export const CaravanLost = defineEvent<{
  caravan: CaravanId;
  route: RouteId;
  location: WorldPos;
  cause: 'bandits' | 'beasts' | 'weather' | 'unknown';
  cargoValue: number;
}>('economy:caravanLost', { significant: true });

// ---------------------------------------------------------------------------
// NPCs

export const NpcBorn = defineEvent<{ npc: NpcId; city: CityId }>('npc:born');
export const NpcDied = defineEvent<{
  npc: NpcId;
  city?: CityId;
  cause: string;
  killer?: Entity;
}>('npc:died', { significant: true });
export const NpcMigrated = defineEvent<{
  npc: NpcId;
  from?: CityId;
  to: CityId;
  reason: string;
}>('npc:migrated');
export const CrimeCommitted = defineEvent<{
  perpetrator: Entity;
  victim?: Entity;
  city?: CityId;
  kind: 'theft' | 'assault' | 'murder' | 'vandalism' | 'smuggling';
  witnesses: readonly NpcId[];
}>('npc:crimeCommitted', { significant: true });
export const GiftGiven = defineEvent<{ from: Entity; to: NpcId; value: number }>(
  'npc:giftGiven',
);
export const PromiseMade = defineEvent<{ from: Entity; to: NpcId; what: string; dueTick?: number }>(
  'npc:promiseMade',
  { significant: true },
);
export const PromiseBroken = defineEvent<{ from: Entity; to: NpcId; what: string }>(
  'npc:promiseBroken',
  { significant: true },
);
export const NpcRescued = defineEvent<{ npc: NpcId; by: Entity; from: string }>(
  'npc:rescued',
  { significant: true },
);

// ---------------------------------------------------------------------------
// Factions & wars

export const FactionFormed = defineEvent<{
  faction: FactionId;
  name: string;
  kind: FactionKind;
  homeCity?: CityId;
}>('faction:formed', { significant: true });
export const FactionCollapsed = defineEvent<{ faction: FactionId; reason: string }>(
  'faction:collapsed',
  { significant: true },
);
export const WarDeclared = defineEvent<{
  war: WarId;
  aggressor: FactionId;
  defender: FactionId;
  cause: string;
}>('faction:warDeclared', { significant: true });
export const PeaceSigned = defineEvent<{ war: WarId; a: FactionId; b: FactionId }>(
  'faction:peaceSigned',
  { significant: true },
);
export const AllianceFormed = defineEvent<{ a: FactionId; b: FactionId }>(
  'faction:allianceFormed',
  { significant: true },
);
export const BattleFought = defineEvent<{
  war: WarId;
  attacker: FactionId;
  defender: FactionId;
  location: WorldPos;
  attackerLosses: number;
  defenderLosses: number;
  victor: FactionId | null;
}>('faction:battle', { significant: true });
export const SiegeStarted = defineEvent<{ war: WarId; city: CityId; attacker: FactionId }>(
  'faction:siegeStarted',
  { significant: true },
);
export const SiegeEnded = defineEvent<{
  war: WarId;
  city: CityId;
  attacker: FactionId;
  outcome: 'captured' | 'repelled' | 'lifted';
}>('faction:siegeEnded', { significant: true });
export const Rebellion = defineEvent<{
  faction: FactionId;
  city: CityId;
  rebels?: FactionId;
}>('faction:rebellion', { significant: true });
export const TechDiscovered = defineEvent<{ faction: FactionId; tech: TechId }>(
  'faction:techDiscovered',
  { significant: true },
);
// Bookkeeping, not story: SiegeEnded/Rebellion already chronicle the drama.
export const CityChangedHands = defineEvent<{
  city: CityId;
  from?: FactionId;
  to: FactionId;
  how: 'conquest' | 'treaty' | 'rebellion' | 'founding';
}>('faction:cityChangedHands');

// ---------------------------------------------------------------------------
// Ecosystem

export const PopulationBoom = defineEvent<{
  region: RegionId;
  species: SpeciesId;
  population: number;
}>('ecosystem:populationBoom');
export const PopulationCollapse = defineEvent<{
  region: RegionId;
  species: SpeciesId;
  cause: string;
}>('ecosystem:populationCollapse', { significant: true });
export const HerdMigration = defineEvent<{
  species: SpeciesId;
  from: RegionId;
  to: RegionId;
  count: number;
}>('ecosystem:migration');
export const LivestockRaided = defineEvent<{
  city: CityId;
  predator: SpeciesId;
  losses: number;
}>('ecosystem:livestockRaided', { significant: true });
export const HabitatShift = defineEvent<{
  region: RegionId;
  change: 'forestRegrowth' | 'deforestation' | 'desertification' | 'recovery';
}>('ecosystem:habitatShift');

// ---------------------------------------------------------------------------
// Survival / player

export const PlayerSpawned = defineEvent<{ entity: Entity; location: WorldPos }>(
  'player:spawned',
  { significant: true },
);
export const DiseaseContracted = defineEvent<{ entity: Entity; disease: DiseaseId }>(
  'survival:diseaseContracted',
  { significant: true },
);
export const EntityDied = defineEvent<{ entity: Entity; cause: string; location?: WorldPos }>(
  'survival:died',
  { significant: true },
);
export const SkillLevelUp = defineEvent<{ entity: Entity; skill: SkillId; level: number }>(
  'skill:levelUp',
);
export const AnimalHunted = defineEvent<{
  entity: Entity;
  region: RegionId;
  species: SpeciesId;
  count: number;
}>('survival:animalHunted');

// ---------------------------------------------------------------------------
// Building

export const BuildingPlaced = defineEvent<{
  owner: Entity;
  kind: BuildingKind;
  location: WorldPos;
}>('building:placed');
export const SettlementFounded = defineEvent<{
  city: CityId;
  name: string;
  location: WorldPos;
  founder: Entity;
}>('building:settlementFounded', { significant: true });
export const NpcMovedIn = defineEvent<{
  city: CityId;
  npc: NpcId;
  role: string;
}>('building:npcMovedIn', { significant: true });

// ---------------------------------------------------------------------------
// Combat

export const CombatStarted = defineEvent<{
  encounter: EncounterId;
  location: WorldPos;
  attackers: readonly Entity[];
  defenders: readonly Entity[];
}>('combat:started');
export const CombatEnded = defineEvent<{
  encounter: EncounterId;
  victor: 'attackers' | 'defenders' | 'draw';
  casualties: readonly Entity[];
}>('combat:ended', { significant: true });

// ---------------------------------------------------------------------------
// Quests

export const QuestOffered = defineEvent<{
  quest: QuestId;
  kind: string;
  title: string;
  city?: CityId;
  giver?: NpcId;
  causeChronicleId: number;
}>('quest:offered', { significant: true });
export const QuestAccepted = defineEvent<{ quest: QuestId; by: Entity }>('quest:accepted');
export const QuestCompleted = defineEvent<{
  quest: QuestId;
  by: Entity;
  outcome: string;
}>('quest:completed', { significant: true });
export const QuestFailed = defineEvent<{ quest: QuestId; reason: string }>('quest:failed', {
  significant: true,
});
