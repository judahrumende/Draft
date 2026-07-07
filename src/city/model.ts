/**
 * City data model: records, culture-flavored name generation, site scoring,
 * and deterministic district/building layout generation. Layouts are pure
 * functions of the city seed and its current population tier, so they are
 * cached and regenerable — saves store only the dynamic city state.
 */

import type {
  BuildingKind,
  CityId,
  CitySpecialization,
  DistrictKind,
  FactionId,
  NpcId,
  RegionId,
  WorldPos,
} from '../core/domain.js';
import { Rng, deriveSeed } from '../core/rng.js';
import type { BuildingView, DistrictView, WorldQuery } from '../core/services.js';

export interface PlagueState {
  disease: string;
  infected: number;
  daysLeft: number;
  deaths: number;
  causeId?: number;
}

export interface CityRecord {
  id: CityId;
  seed: number;
  name: string;
  location: WorldPos;
  region: RegionId;
  specialization: CitySpecialization;
  population: number;
  lastEmittedPop: number;
  capacity: number;
  avgFertility: number;
  wealth: number;
  foodReserveDays: number;
  stability: number;
  faction?: FactionId;
  leader?: NpcId;
  foundedTick: number;
  ruined: boolean;
  playerFounded: boolean;
  radius: number;
  shortage: boolean;
  siege: boolean;
  plague: PlagueState | null;
  /** Rolling caravan arrivals (trade connectivity, decays). */
  connectivity: number;
  collapseDays: number;
  /** Districts already announced via DistrictBuilt. */
  builtDistricts: DistrictKind[];
}

// ---------------------------------------------------------------------------
// Names

const CULTURES: string[][] = [
  ['va', 'len', 'mir', 'dor', 'sa', 'ri', 'thane', 'bel', 'ka', 'lor'],
  ['ash', 'gar', 'ul', 'brak', 'mod', 'ir', 'dun', 'kel', 'vor', 'grim'],
  ['ae', 'syl', 'ith', 'lan', 'or', 'wyn', 'el', 'ta', 'ver', 'is'],
  ['zan', 'qua', 'mek', 'ral', 'osh', 'tep', 'anu', 'sek', 'har', 'im'],
];

export function cityName(rng: Rng, region: RegionId): string {
  const [rxs] = (region as string).split(',');
  const culture = CULTURES[Math.abs(Math.round(Number(rxs) / 4)) % CULTURES.length]!;
  let name = '';
  const n = rng.int(2, 3);
  for (let i = 0; i < n; i++) name += rng.pick(culture);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// ---------------------------------------------------------------------------
// Site scoring

export interface SiteScore {
  pos: WorldPos;
  total: number;
  water: number;
  fertility: number;
  ore: number;
  harbor: number;
  defense: number;
}

export function scoreSite(world: WorldQuery, x: number, y: number): SiteScore | null {
  if (world.isWater(x, y)) return null;
  const elevation = world.elevationAt(x, y);
  if (elevation > 350) return null;

  let water = 0;
  for (const r of [3, 6, 8]) {
    for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) {
      const biome = world.biomeAt(x + dx, y + dy);
      if (biome === 'river' || biome === 'lake') {
        water = 1;
        break;
      }
    }
    if (water) break;
  }

  let fertility = 0;
  for (const [dx, dy] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]] as const) {
    fertility += world.fertilityAt(x + dx, y + dy) / 5;
  }

  const ore = world.oreRichnessAt(x, y);

  let harbor = 0;
  for (const [dx, dy] of [[6, 0], [-6, 0], [0, 6], [0, -6]] as const) {
    const biome = world.biomeAt(x + dx, y + dy);
    if (biome === 'ocean' || biome === 'deepOcean') {
      harbor = 1;
      break;
    }
  }

  let spread = 0;
  for (const [dx, dy] of [[10, 0], [-10, 0], [0, 10], [0, -10]] as const) {
    spread += Math.abs(world.elevationAt(x + dx, y + dy) - elevation) / 4;
  }
  const flatness = Math.max(0, 1 - spread / 80);
  const defense = Math.min(1, Math.max(0, elevation - 80) / 250);

  const total =
    water * 1.2 + fertility * 1.6 + ore * 0.8 + harbor * 0.9 + flatness * 0.6 + defense * 0.3;
  return { pos: { x, y }, total, water, fertility, ore, harbor, defense };
}

export function pickSpecialization(rng: Rng, s: SiteScore, central: boolean): CitySpecialization {
  const options: [CitySpecialization, number][] = [
    ['tradeCapital', central ? s.total * 0.8 : 0.2],
    ['portCity', s.harbor * 2.2],
    ['miningCity', s.ore * 2.4],
    ['farmingTown', s.fertility * 1.8],
    ['militaryStronghold', s.defense * 2 + 0.2],
    ['religiousCenter', 0.5],
    ['craftingCity', 0.6],
    ['frontierTown', 0.4],
  ];
  return rng.weightedPick(options, ([, w]) => w)[0];
}

// ---------------------------------------------------------------------------
// Layout

export interface CityLayout {
  districts: DistrictView[];
  buildings: BuildingView[];
}

const DISTRICT_BUILDINGS: Record<DistrictKind, BuildingKind[]> = {
  market: ['market_stall', 'shop', 'warehouse', 'tavern', 'inn', 'well'],
  residential: ['home', 'home', 'home', 'well', 'tavern', 'shop'],
  slums: ['home', 'home', 'home', 'home'],
  noble: ['manor', 'manor', 'bathhouse', 'stable'],
  temple: ['temple', 'library', 'guildhall'],
  keep: ['keep', 'tower', 'barracks', 'stable'],
  harbor: ['dock', 'dock', 'warehouse', 'tavern'],
  industrial: ['workshop', 'workshop', 'blacksmith', 'warehouse', 'mine_entrance'],
  barracks: ['barracks', 'tower', 'stable', 'blacksmith'],
  farmland: ['farmhouse', 'farmhouse', 'mill', 'well'],
  gardens: ['manor', 'bathhouse', 'well'],
  necropolis: ['temple', 'tower'],
};

export function districtsFor(record: CityRecord): DistrictKind[] {
  const pop = record.population;
  const list: DistrictKind[] = ['market', 'residential'];
  if (record.specialization === 'portCity') list.push('harbor');
  if (record.specialization === 'miningCity' || record.specialization === 'craftingCity') {
    list.push('industrial');
  }
  if (record.specialization === 'religiousCenter' || pop > 8000) list.push('temple');
  if (record.specialization === 'militaryStronghold') list.push('keep');
  if (record.specialization === 'militaryStronghold' || pop > 5000) list.push('barracks');
  if (pop > 4000) list.push('slums');
  if (pop > 6000) list.push('noble', 'gardens');
  list.push('farmland');
  return list;
}

export function generateLayout(record: CityRecord): CityLayout {
  const rng = new Rng(deriveSeed(record.seed, 'layout', districtsFor(record).length));
  const districts: DistrictView[] = [];
  const buildings: BuildingView[] = [];
  const kinds = districtsFor(record);
  const radius = record.radius;

  kinds.forEach((kind, i) => {
    const angle = (i / kinds.length) * Math.PI * 2 + rng.float(-0.3, 0.3);
    const ringDist =
      kind === 'market' ? 0 : kind === 'farmland' ? radius * 0.95 : radius * rng.float(0.3, 0.7);
    const center = {
      x: Math.round(record.location.x + Math.cos(angle) * ringDist),
      y: Math.round(record.location.y + Math.sin(angle) * ringDist),
    };
    const districtRadius = Math.max(6, Math.round(radius * (kind === 'farmland' ? 0.5 : 0.25)));
    // Building counts scale with population but stay bounded for memory.
    const count = Math.max(2, Math.min(30, Math.round(2 + Math.sqrt(record.population) / 6)));
    const palette = DISTRICT_BUILDINGS[kind];
    for (let b = 0; b < count; b++) {
      const bAngle = rng.float(0, Math.PI * 2);
      const bDist = rng.float(0, districtRadius);
      buildings.push({
        kind: palette[b % palette.length]!,
        location: {
          x: Math.round(center.x + Math.cos(bAngle) * bDist),
          y: Math.round(center.y + Math.sin(bAngle) * bDist),
        },
        district: kind,
        jobs: rng.int(1, 6),
      });
    }
    districts.push({ kind, center, radius: districtRadius, buildingCount: count });
  });

  // Walls for large or military cities: gate + towers on the perimeter.
  if (record.population > 4000 || record.specialization === 'militaryStronghold') {
    for (let g = 0; g < 4; g++) {
      const angle = (g / 4) * Math.PI * 2;
      buildings.push({
        kind: g === 0 ? 'gate' : 'tower',
        location: {
          x: Math.round(record.location.x + Math.cos(angle) * radius * 0.85),
          y: Math.round(record.location.y + Math.sin(angle) * radius * 0.85),
        },
        district: 'market',
        jobs: 2,
      });
    }
  }
  return { districts, buildings };
}

export function radiusFor(population: number): number {
  return Math.round(24 + Math.sqrt(Math.max(0, population)));
}
