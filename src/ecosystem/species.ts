/**
 * Species master data: diet, prey webs, biome affinity, growth and carrying
 * density, breeding seasons, migration temperament, hunting yields, and the
 * combat statline used when a pool member is expanded into a concrete agent.
 */

import type { BiomeId, Season, SpeciesId } from '../core/domain.js';

export interface SpeciesDef {
  diet: 'herbivore' | 'carnivore' | 'omnivore';
  prey: SpeciesId[];
  /** Biomes this species thrives in (weight 1); tolerated biomes weight 0.3. */
  biomes: BiomeId[];
  tolerated: BiomeId[];
  /** Intrinsic daily logistic growth rate. */
  r: number;
  /** Carrying capacity per region at fertility 1 and full affinity. */
  density: number;
  packSize: number;
  migratory: boolean;
  breedingSeason: Season;
  yield: { meat: number; hide: number };
  combat: { attack: number; defense: number; speed: number; aggressive: boolean };
  livestock: boolean;
}

export const SPECIES_DEFS: Record<SpeciesId, SpeciesDef> = {
  deer: {
    diet: 'herbivore', prey: [], biomes: ['forest', 'plains', 'taiga'], tolerated: ['savanna', 'tundra'],
    r: 0.012, density: 400, packSize: 6, migratory: true, breedingSeason: 'spring',
    yield: { meat: 4, hide: 2 }, combat: { attack: 2, defense: 2, speed: 1.6, aggressive: false }, livestock: false,
  },
  elk: {
    diet: 'herbivore', prey: [], biomes: ['taiga', 'tundra', 'forest'], tolerated: ['snow', 'mountain'],
    r: 0.008, density: 250, packSize: 8, migratory: true, breedingSeason: 'autumn',
    yield: { meat: 7, hide: 3 }, combat: { attack: 5, defense: 4, speed: 1.4, aggressive: false }, livestock: false,
  },
  boar: {
    diet: 'omnivore', prey: [], biomes: ['forest', 'swamp'], tolerated: ['plains', 'jungle'],
    r: 0.014, density: 220, packSize: 4, migratory: false, breedingSeason: 'spring',
    yield: { meat: 5, hide: 2 }, combat: { attack: 7, defense: 5, speed: 1.1, aggressive: false }, livestock: false,
  },
  rabbit: {
    diet: 'herbivore', prey: [], biomes: ['plains', 'forest', 'savanna'], tolerated: ['desert', 'taiga'],
    r: 0.03, density: 900, packSize: 10, migratory: false, breedingSeason: 'spring',
    yield: { meat: 1, hide: 1 }, combat: { attack: 0, defense: 0, speed: 2, aggressive: false }, livestock: false,
  },
  fox: {
    diet: 'carnivore', prey: ['rabbit', 'chicken'], biomes: ['forest', 'plains', 'taiga'], tolerated: ['tundra', 'snow'],
    r: 0.01, density: 120, packSize: 1, migratory: false, breedingSeason: 'winter',
    yield: { meat: 1, hide: 2 }, combat: { attack: 3, defense: 1, speed: 1.8, aggressive: false }, livestock: false,
  },
  wolf: {
    diet: 'carnivore', prey: ['deer', 'rabbit', 'sheep', 'elk'], biomes: ['forest', 'taiga', 'tundra'], tolerated: ['mountain', 'snow', 'plains'],
    r: 0.008, density: 90, packSize: 5, migratory: false, breedingSeason: 'winter',
    yield: { meat: 2, hide: 3 }, combat: { attack: 9, defense: 3, speed: 1.7, aggressive: true }, livestock: false,
  },
  bear: {
    diet: 'omnivore', prey: ['riverFish', 'deer', 'sheep', 'pig'], biomes: ['forest', 'taiga', 'mountain'], tolerated: ['snow', 'tundra'],
    r: 0.004, density: 40, packSize: 1, migratory: false, breedingSeason: 'summer',
    yield: { meat: 10, hide: 5 }, combat: { attack: 16, defense: 8, speed: 1.2, aggressive: true }, livestock: false,
  },
  mountainLion: {
    diet: 'carnivore', prey: ['deer', 'wildGoat', 'sheep'], biomes: ['mountain', 'snowyMountain'], tolerated: ['forest', 'savanna'],
    r: 0.006, density: 50, packSize: 1, migratory: false, breedingSeason: 'spring',
    yield: { meat: 3, hide: 4 }, combat: { attack: 12, defense: 4, speed: 1.9, aggressive: true }, livestock: false,
  },
  wildGoat: {
    diet: 'herbivore', prey: [], biomes: ['mountain', 'snowyMountain'], tolerated: ['taiga', 'tundra'],
    r: 0.012, density: 200, packSize: 7, migratory: false, breedingSeason: 'spring',
    yield: { meat: 3, hide: 2 }, combat: { attack: 3, defense: 3, speed: 1.5, aggressive: false }, livestock: false,
  },
  riverFish: {
    diet: 'herbivore', prey: [], biomes: ['river', 'lake'], tolerated: ['swamp'],
    r: 0.025, density: 1200, packSize: 20, migratory: false, breedingSeason: 'spring',
    yield: { meat: 1, hide: 0 }, combat: { attack: 0, defense: 0, speed: 0.5, aggressive: false }, livestock: false,
  },
  oceanFish: {
    diet: 'herbivore', prey: [], biomes: ['ocean', 'deepOcean'], tolerated: ['beach'],
    r: 0.03, density: 3000, packSize: 50, migratory: true, breedingSeason: 'summer',
    yield: { meat: 1, hide: 0 }, combat: { attack: 0, defense: 0, speed: 0.5, aggressive: false }, livestock: false,
  },
  sheep: {
    diet: 'herbivore', prey: [], biomes: ['plains'], tolerated: ['savanna'],
    r: 0.01, density: 0, packSize: 12, migratory: false, breedingSeason: 'spring',
    yield: { meat: 3, hide: 3 }, combat: { attack: 0, defense: 1, speed: 0.9, aggressive: false }, livestock: true,
  },
  cow: {
    diet: 'herbivore', prey: [], biomes: ['plains'], tolerated: ['savanna'],
    r: 0.006, density: 0, packSize: 8, migratory: false, breedingSeason: 'spring',
    yield: { meat: 8, hide: 4 }, combat: { attack: 2, defense: 4, speed: 0.8, aggressive: false }, livestock: true,
  },
  pig: {
    diet: 'omnivore', prey: [], biomes: ['plains'], tolerated: ['forest'],
    r: 0.014, density: 0, packSize: 6, migratory: false, breedingSeason: 'spring',
    yield: { meat: 6, hide: 2 }, combat: { attack: 1, defense: 2, speed: 0.9, aggressive: false }, livestock: true,
  },
  chicken: {
    diet: 'omnivore', prey: [], biomes: ['plains'], tolerated: ['savanna', 'forest'],
    r: 0.03, density: 0, packSize: 15, migratory: false, breedingSeason: 'spring',
    yield: { meat: 1, hide: 0 }, combat: { attack: 0, defense: 0, speed: 0.7, aggressive: false }, livestock: true,
  },
  horse: {
    diet: 'herbivore', prey: [], biomes: ['plains', 'savanna'], tolerated: ['taiga'],
    r: 0.005, density: 60, packSize: 6, migratory: true, breedingSeason: 'summer',
    yield: { meat: 5, hide: 4 }, combat: { attack: 4, defense: 3, speed: 2.2, aggressive: false }, livestock: true,
  },
};

export const ALL_SPECIES = Object.keys(SPECIES_DEFS) as SpeciesId[];
export const PREDATORS = ALL_SPECIES.filter((s) => SPECIES_DEFS[s].prey.length > 0);
