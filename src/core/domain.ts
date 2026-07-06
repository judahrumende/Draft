/**
 * Shared domain vocabulary: branded ids, spatial types, and the canonical
 * enumerations that cross module boundaries (biomes, goods, species, skills…).
 *
 * Module-private detail (e.g. a species' diet, a good's base price) lives in
 * the owning module; only the *identity* vocabulary lives here so modules can
 * talk about the same things in events without importing each other.
 */

// ---------------------------------------------------------------------------
// Branded ids

declare const brand: unique symbol;
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type CityId = Brand<number, 'CityId'>;
export type RegionId = Brand<string, 'RegionId'>; // "rx,ry" grid key
export type FactionId = Brand<number, 'FactionId'>;
export type NpcId = Brand<number, 'NpcId'>;
export type QuestId = Brand<number, 'QuestId'>;
export type BuildingId = Brand<number, 'BuildingId'>;
export type CaravanId = Brand<number, 'CaravanId'>;
export type RouteId = Brand<number, 'RouteId'>;
export type StructureId = Brand<number, 'StructureId'>;
export type EncounterId = Brand<number, 'EncounterId'>;
export type WarId = Brand<number, 'WarId'>;

// ---------------------------------------------------------------------------
// Space

/** Absolute tile coordinates in world space. */
export interface WorldPos {
  x: number;
  y: number;
}

export const CHUNK_SIZE = 32; // tiles per chunk edge
export const REGION_CHUNKS = 16; // chunks per region edge
export const REGION_SIZE = CHUNK_SIZE * REGION_CHUNKS; // 512 tiles per region edge

export function chunkOf(pos: WorldPos): { cx: number; cy: number } {
  return { cx: Math.floor(pos.x / CHUNK_SIZE), cy: Math.floor(pos.y / CHUNK_SIZE) };
}

export function regionOf(pos: WorldPos): RegionId {
  const rx = Math.floor(pos.x / REGION_SIZE);
  const ry = Math.floor(pos.y / REGION_SIZE);
  return `${rx},${ry}` as RegionId;
}

export function regionIdOfCell(rx: number, ry: number): RegionId {
  return `${rx},${ry}` as RegionId;
}

export function regionCell(region: RegionId): { rx: number; ry: number } {
  const idx = (region as string).indexOf(',');
  return {
    rx: Number((region as string).slice(0, idx)),
    ry: Number((region as string).slice(idx + 1)),
  };
}

/** Center tile of a region — a stable representative location. */
export function regionCenter(region: RegionId): WorldPos {
  const { rx, ry } = regionCell(region);
  return { x: rx * REGION_SIZE + REGION_SIZE / 2, y: ry * REGION_SIZE + REGION_SIZE / 2 };
}

// ---------------------------------------------------------------------------
// Geography

export const BIOMES = [
  'ocean',
  'deepOcean',
  'beach',
  'plains',
  'savanna',
  'forest',
  'jungle',
  'swamp',
  'desert',
  'taiga',
  'tundra',
  'snow',
  'mountain',
  'snowyMountain',
  'volcano',
  'river',
  'lake',
] as const;
export type BiomeId = (typeof BIOMES)[number];

export const WATER_BIOMES: ReadonlySet<BiomeId> = new Set([
  'ocean',
  'deepOcean',
  'river',
  'lake',
]);

export const STRUCTURE_KINDS = [
  'ancientRuin',
  'dungeon',
  'hiddenTemple',
  'abandonedSettlement',
  'castle',
  'mine',
  'watchtower',
  'shrine',
  'barrow',
] as const;
export type StructureKind = (typeof STRUCTURE_KINDS)[number];

// ---------------------------------------------------------------------------
// Time

export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];

export const WEATHER_KINDS = [
  'clear',
  'overcast',
  'rain',
  'storm',
  'snow',
  'blizzard',
  'heatwave',
  'fog',
] as const;
export type WeatherKind = (typeof WEATHER_KINDS)[number];

// ---------------------------------------------------------------------------
// Economy

export const GOODS = [
  'grain',
  'bread',
  'meat',
  'fish',
  'vegetables',
  'fruit',
  'salt',
  'ale',
  'wine',
  'spices',
  'wood',
  'stone',
  'clay',
  'coal',
  'ironOre',
  'ironIngot',
  'copperOre',
  'gold',
  'gems',
  'tools',
  'weapons',
  'armor',
  'cloth',
  'leather',
  'pottery',
  'furniture',
  'herbs',
  'medicine',
  'books',
  'jewelry',
  'horses',
  'livestock',
] as const;
export type GoodId = (typeof GOODS)[number];

// ---------------------------------------------------------------------------
// Cities

export const CITY_SPECIALIZATIONS = [
  'tradeCapital',
  'militaryStronghold',
  'miningCity',
  'religiousCenter',
  'farmingTown',
  'portCity',
  'frontierTown',
  'craftingCity',
] as const;
export type CitySpecialization = (typeof CITY_SPECIALIZATIONS)[number];

export const DISTRICT_KINDS = [
  'market',
  'residential',
  'slums',
  'noble',
  'temple',
  'keep',
  'harbor',
  'industrial',
  'barracks',
  'farmland',
  'gardens',
  'necropolis',
] as const;
export type DistrictKind = (typeof DISTRICT_KINDS)[number];

export const BUILDING_KINDS = [
  'home',
  'manor',
  'workshop',
  'market_stall',
  'warehouse',
  'tavern',
  'inn',
  'temple',
  'library',
  'blacksmith',
  'barracks',
  'stable',
  'dock',
  'farmhouse',
  'mill',
  'mine_entrance',
  'wall',
  'gate',
  'tower',
  'keep',
  'well',
  'bathhouse',
  'guildhall',
  'shop',
] as const;
export type BuildingKind = (typeof BUILDING_KINDS)[number];

// ---------------------------------------------------------------------------
// Ecosystem

export const SPECIES = [
  'deer',
  'elk',
  'boar',
  'rabbit',
  'fox',
  'wolf',
  'bear',
  'mountainLion',
  'wildGoat',
  'riverFish',
  'oceanFish',
  'sheep',
  'cow',
  'pig',
  'chicken',
  'horse',
] as const;
export type SpeciesId = (typeof SPECIES)[number];

export const LIVESTOCK: ReadonlySet<SpeciesId> = new Set([
  'sheep',
  'cow',
  'pig',
  'chicken',
  'horse',
]);

// ---------------------------------------------------------------------------
// Survival & progression

export const SKILLS = [
  'mining',
  'woodcutting',
  'construction',
  'farming',
  'fishing',
  'hunting',
  'cooking',
  'smithing',
  'alchemy',
  'archery',
  'melee',
  'block',
  'stealth',
  'magic',
  'riding',
  'persuasion',
  'trading',
  'medicine',
  'survival',
] as const;
export type SkillId = (typeof SKILLS)[number];

export const DISEASES = [
  'greyFever',
  'marshChill',
  'redCough',
  'rotPlague',
  'sleepingBlight',
] as const;
export type DiseaseId = (typeof DISEASES)[number];

export const DAMAGE_TYPES = [
  'slash',
  'pierce',
  'blunt',
  'fire',
  'frost',
  'poison',
  'arcane',
] as const;
export type DamageType = (typeof DAMAGE_TYPES)[number];

// ---------------------------------------------------------------------------
// Factions

export const FACTION_KINDS = [
  'kingdom',
  'cityState',
  'merchantGuild',
  'religiousOrder',
  'banditClan',
  'tribalConfederation',
] as const;
export type FactionKind = (typeof FACTION_KINDS)[number];

export const TECHS = [
  'cropRotation',
  'blastFurnace',
  'deepMining',
  'shipwright',
  'siegecraft',
  'aqueducts',
  'printingPress',
  'alchemyGuilds',
  'banking',
  'masonry',
] as const;
export type TechId = (typeof TECHS)[number];

export type DiplomaticStance = 'war' | 'hostile' | 'neutral' | 'tradePact' | 'alliance' | 'vassal';
