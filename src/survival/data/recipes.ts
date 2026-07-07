/**
 * Recipe master data across cooking, crafting, smithing, and alchemy.
 * `station: 'forge' | 'alchemyTable'` recipes require the facilities of a
 * city; 'campfire' and 'none' work anywhere.
 */

import type { SkillId } from '../../core/domain.js';
import type { ItemId } from '../../core/services.js';

export interface Recipe {
  id: string;
  inputs: Record<ItemId, number>;
  output: ItemId;
  count: number;
  station: 'none' | 'campfire' | 'forge' | 'alchemyTable';
  skill: SkillId;
  minLevel: number;
  xp: number;
}

export const RECIPES: readonly Recipe[] = [
  // cooking
  { id: 'cookMeat', inputs: { rawMeat: 1 }, output: 'cookedMeat', count: 1, station: 'campfire', skill: 'cooking', minLevel: 0, xp: 6 },
  { id: 'cookFish', inputs: { rawFish: 1 }, output: 'cookedFish', count: 1, station: 'campfire', skill: 'cooking', minLevel: 0, xp: 5 },
  { id: 'bakeBread', inputs: { grain: 2 }, output: 'bread', count: 2, station: 'campfire', skill: 'cooking', minLevel: 1, xp: 8 },
  { id: 'makeStew', inputs: { rawMeat: 1, vegetables: 2, herbs: 1 }, output: 'stew', count: 2, station: 'campfire', skill: 'cooking', minLevel: 2, xp: 14 },
  { id: 'dryMeat', inputs: { rawMeat: 2, saltPouch: 1 }, output: 'driedMeat', count: 2, station: 'none', skill: 'cooking', minLevel: 1, xp: 8 },
  // crafting
  { id: 'tanLeather', inputs: { hide: 2 }, output: 'leather', count: 1, station: 'none', skill: 'survival', minLevel: 0, xp: 6 },
  { id: 'twistRope', inputs: { herbs: 3 }, output: 'rope', count: 1, station: 'none', skill: 'survival', minLevel: 0, xp: 4 },
  { id: 'craftTorch', inputs: { wood: 1, flint: 1 }, output: 'torch', count: 2, station: 'none', skill: 'survival', minLevel: 0, xp: 3 },
  { id: 'craftBedroll', inputs: { hide: 2, rope: 1 }, output: 'bedroll', count: 1, station: 'none', skill: 'survival', minLevel: 1, xp: 8 },
  { id: 'craftFishingRod', inputs: { wood: 2, rope: 1 }, output: 'fishingRod', count: 1, station: 'none', skill: 'construction', minLevel: 0, xp: 6 },
  { id: 'craftBow', inputs: { wood: 3, rope: 1 }, output: 'bow', count: 1, station: 'none', skill: 'construction', minLevel: 2, xp: 15 },
  { id: 'craftArrows', inputs: { wood: 1, flint: 1 }, output: 'arrows', count: 3, station: 'none', skill: 'construction', minLevel: 1, xp: 5 },
  { id: 'craftSpear', inputs: { wood: 2, flint: 1, rope: 1 }, output: 'spear', count: 1, station: 'none', skill: 'construction', minLevel: 1, xp: 10 },
  { id: 'sewTunic', inputs: { cloth: 2 }, output: 'clothTunic', count: 1, station: 'none', skill: 'construction', minLevel: 0, xp: 6 },
  { id: 'sewFurCloak', inputs: { hide: 3, rope: 1 }, output: 'furCloak', count: 1, station: 'none', skill: 'survival', minLevel: 3, xp: 20 },
  { id: 'sewLeatherArmor', inputs: { leather: 4, rope: 1 }, output: 'leatherArmor', count: 1, station: 'none', skill: 'construction', minLevel: 3, xp: 20 },
  { id: 'bandages', inputs: { cloth: 1 }, output: 'bandage', count: 2, station: 'none', skill: 'medicine', minLevel: 0, xp: 4 },
  // smithing
  { id: 'smeltIron', inputs: { ironOre: 2, coal: 1 }, output: 'ironIngot', count: 1, station: 'forge', skill: 'smithing', minLevel: 0, xp: 10 },
  { id: 'forgeKnife', inputs: { ironIngot: 1, wood: 1 }, output: 'knife', count: 1, station: 'forge', skill: 'smithing', minLevel: 1, xp: 10 },
  { id: 'forgeAxe', inputs: { ironIngot: 2, wood: 1 }, output: 'axe', count: 1, station: 'forge', skill: 'smithing', minLevel: 1, xp: 12 },
  { id: 'forgePickaxe', inputs: { ironIngot: 2, wood: 1 }, output: 'pickaxe', count: 1, station: 'forge', skill: 'smithing', minLevel: 1, xp: 12 },
  { id: 'forgeShortsword', inputs: { ironIngot: 2, leather: 1 }, output: 'shortsword', count: 1, station: 'forge', skill: 'smithing', minLevel: 2, xp: 18 },
  { id: 'forgeLongsword', inputs: { ironIngot: 3, leather: 1 }, output: 'longsword', count: 1, station: 'forge', skill: 'smithing', minLevel: 4, xp: 30 },
  { id: 'forgeMace', inputs: { ironIngot: 2, wood: 1 }, output: 'mace', count: 1, station: 'forge', skill: 'smithing', minLevel: 3, xp: 22 },
  { id: 'forgeHelm', inputs: { ironIngot: 2 }, output: 'ironHelm', count: 1, station: 'forge', skill: 'smithing', minLevel: 3, xp: 22 },
  { id: 'forgeCuirass', inputs: { ironIngot: 4, leather: 2 }, output: 'ironCuirass', count: 1, station: 'forge', skill: 'smithing', minLevel: 5, xp: 40 },
  // alchemy
  { id: 'brewHealing', inputs: { herbs: 2, waterskin: 1 }, output: 'healingPotion', count: 1, station: 'alchemyTable', skill: 'alchemy', minLevel: 1, xp: 15 },
  { id: 'brewAntidote', inputs: { herbs: 3 }, output: 'antidote', count: 1, station: 'alchemyTable', skill: 'alchemy', minLevel: 2, xp: 18 },
  { id: 'brewWarming', inputs: { herbs: 1, ale: 1 }, output: 'warmingDraught', count: 1, station: 'alchemyTable', skill: 'alchemy', minLevel: 1, xp: 12 },
  { id: 'mixMedicine', inputs: { herbs: 2, saltPouch: 1 }, output: 'medicine', count: 1, station: 'alchemyTable', skill: 'medicine', minLevel: 2, xp: 16 },
];
