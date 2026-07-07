/**
 * Item master data. Items whose id matches a GoodId (grain, bread, wood…)
 * are the physical form of bulk market goods — buying 5 grain yields 5 grain
 * items. Armor carries a `warmth` rating that feeds the temperature model.
 */

import type { ItemDef } from '../../core/services.js';

export interface SurvivalItemDef extends ItemDef {
  warmth?: number;
}

const I = (def: SurvivalItemDef): SurvivalItemDef => def;

export const ITEMS: readonly SurvivalItemDef[] = [
  // --- foods ---
  I({ id: 'berries', name: 'Wild berries', kind: 'food', weight: 0.2, value: 1, nutrition: 8 }),
  I({ id: 'rawMeat', name: 'Raw meat', kind: 'food', weight: 1, value: 4, nutrition: 10, good: 'meat' }),
  I({ id: 'cookedMeat', name: 'Cooked meat', kind: 'food', weight: 1, value: 7, nutrition: 32, skill: 'cooking' }),
  I({ id: 'rawFish', name: 'Raw fish', kind: 'food', weight: 0.8, value: 3, nutrition: 8, good: 'fish' }),
  I({ id: 'cookedFish', name: 'Cooked fish', kind: 'food', weight: 0.8, value: 6, nutrition: 26 }),
  I({ id: 'bread', name: 'Bread', kind: 'food', weight: 0.5, value: 3, nutrition: 24, good: 'bread' }),
  I({ id: 'grain', name: 'Sack of grain', kind: 'food', weight: 1.5, value: 2, nutrition: 6, good: 'grain' }),
  I({ id: 'vegetables', name: 'Vegetables', kind: 'food', weight: 0.6, value: 3, nutrition: 14, good: 'vegetables' }),
  I({ id: 'fruit', name: 'Fruit', kind: 'food', weight: 0.5, value: 4, nutrition: 12, hydration: 6, good: 'fruit' }),
  I({ id: 'stew', name: 'Hearty stew', kind: 'food', weight: 1, value: 10, nutrition: 55, hydration: 10 }),
  I({ id: 'driedMeat', name: 'Dried meat', kind: 'food', weight: 0.5, value: 8, nutrition: 25 }),
  // --- drinks ---
  I({ id: 'waterskin', name: 'Waterskin', kind: 'drink', weight: 1, value: 4, hydration: 45 }),
  I({ id: 'ale', name: 'Ale', kind: 'drink', weight: 1, value: 4, hydration: 20, good: 'ale' }),
  I({ id: 'wine', name: 'Wine', kind: 'drink', weight: 1, value: 10, hydration: 15, good: 'wine' }),
  // --- tools ---
  I({ id: 'axe', name: 'Woodcutter axe', kind: 'tool', weight: 3, value: 15, damage: 6, damageType: 'slash', skill: 'woodcutting', good: 'tools' }),
  I({ id: 'pickaxe', name: 'Pickaxe', kind: 'tool', weight: 4, value: 18, damage: 5, damageType: 'pierce', skill: 'mining', good: 'tools' }),
  I({ id: 'fishingRod', name: 'Fishing rod', kind: 'tool', weight: 1, value: 8, skill: 'fishing' }),
  I({ id: 'knife', name: 'Knife', kind: 'tool', weight: 0.5, value: 5, damage: 4, damageType: 'slash', skill: 'melee' }),
  I({ id: 'hammer', name: 'Hammer', kind: 'tool', weight: 2, value: 10, skill: 'construction', good: 'tools' }),
  // --- weapons ---
  I({ id: 'dagger', name: 'Dagger', kind: 'weapon', weight: 1, value: 12, damage: 7, damageType: 'pierce', skill: 'melee', good: 'weapons' }),
  I({ id: 'shortsword', name: 'Shortsword', kind: 'weapon', weight: 2, value: 25, damage: 12, damageType: 'slash', skill: 'melee', good: 'weapons' }),
  I({ id: 'longsword', name: 'Longsword', kind: 'weapon', weight: 3.5, value: 45, damage: 18, damageType: 'slash', skill: 'melee', good: 'weapons' }),
  I({ id: 'spear', name: 'Spear', kind: 'weapon', weight: 2.5, value: 20, damage: 13, damageType: 'pierce', skill: 'melee', good: 'weapons' }),
  I({ id: 'bow', name: 'Hunting bow', kind: 'weapon', weight: 1.5, value: 30, damage: 14, damageType: 'pierce', skill: 'archery', good: 'weapons' }),
  I({ id: 'arrows', name: 'Arrows (bundle)', kind: 'weapon', weight: 0.5, value: 5, damage: 0, skill: 'archery' }),
  I({ id: 'staff', name: 'Ashwood staff', kind: 'weapon', weight: 2, value: 22, damage: 8, damageType: 'blunt', skill: 'magic' }),
  I({ id: 'mace', name: 'Mace', kind: 'weapon', weight: 3, value: 28, damage: 15, damageType: 'blunt', skill: 'melee', good: 'weapons' }),
  // --- armor ---
  I({ id: 'clothTunic', name: 'Cloth tunic', kind: 'armor', weight: 1, value: 6, armor: 1, warmth: 4, good: 'cloth' }),
  I({ id: 'clothCloak', name: 'Wool cloak', kind: 'armor', weight: 2, value: 12, armor: 1, warmth: 12, good: 'cloth' }),
  I({ id: 'leatherArmor', name: 'Leather armor', kind: 'armor', weight: 5, value: 30, armor: 4, warmth: 8, good: 'armor' }),
  I({ id: 'leatherBoots', name: 'Leather boots', kind: 'armor', weight: 1.5, value: 12, armor: 1, warmth: 5, good: 'armor' }),
  I({ id: 'ironHelm', name: 'Iron helm', kind: 'armor', weight: 3, value: 35, armor: 3, warmth: 1, good: 'armor' }),
  I({ id: 'ironCuirass', name: 'Iron cuirass', kind: 'armor', weight: 12, value: 80, armor: 8, warmth: 2, good: 'armor' }),
  I({ id: 'furCloak', name: 'Fur cloak', kind: 'armor', weight: 3, value: 40, armor: 1, warmth: 22 }),
  // --- materials ---
  I({ id: 'wood', name: 'Wood', kind: 'material', weight: 2, value: 2, good: 'wood' }),
  I({ id: 'stone', name: 'Stone', kind: 'material', weight: 3, value: 3, good: 'stone' }),
  I({ id: 'clay', name: 'Clay', kind: 'material', weight: 2, value: 2, good: 'clay' }),
  I({ id: 'ironOre', name: 'Iron ore', kind: 'material', weight: 4, value: 7, good: 'ironOre' }),
  I({ id: 'ironIngot', name: 'Iron ingot', kind: 'material', weight: 3, value: 15, good: 'ironIngot' }),
  I({ id: 'coal', name: 'Coal', kind: 'material', weight: 2, value: 5, good: 'coal' }),
  I({ id: 'gems', name: 'Rough gems', kind: 'material', weight: 0.3, value: 80, good: 'gems' }),
  I({ id: 'hide', name: 'Animal hide', kind: 'material', weight: 2, value: 5 }),
  I({ id: 'leather', name: 'Leather', kind: 'material', weight: 1.5, value: 7, good: 'leather' }),
  I({ id: 'cloth', name: 'Cloth', kind: 'material', weight: 0.5, value: 8, good: 'cloth' }),
  I({ id: 'herbs', name: 'Herbs', kind: 'material', weight: 0.2, value: 6, good: 'herbs' }),
  I({ id: 'rope', name: 'Rope', kind: 'material', weight: 1, value: 6 }),
  I({ id: 'flint', name: 'Flint', kind: 'material', weight: 0.3, value: 2 }),
  // --- potions & medicine ---
  I({ id: 'healingPotion', name: 'Healing potion', kind: 'potion', weight: 0.5, value: 30, skill: 'alchemy' }),
  I({ id: 'antidote', name: 'Antidote', kind: 'potion', weight: 0.5, value: 25, skill: 'alchemy' }),
  I({ id: 'warmingDraught', name: 'Warming draught', kind: 'potion', weight: 0.5, value: 20, skill: 'alchemy' }),
  I({ id: 'medicine', name: 'Medicine', kind: 'potion', weight: 0.3, value: 22, good: 'medicine' }),
  // --- misc ---
  I({ id: 'torch', name: 'Torch', kind: 'misc', weight: 1, value: 3 }),
  I({ id: 'bedroll', name: 'Bedroll', kind: 'misc', weight: 3, value: 12 }),
  I({ id: 'bandage', name: 'Bandage', kind: 'misc', weight: 0.2, value: 6 }),
  I({ id: 'book', name: 'Bound book', kind: 'misc', weight: 1, value: 35, good: 'books' }),
  I({ id: 'saltPouch', name: 'Salt pouch', kind: 'misc', weight: 0.5, value: 8, good: 'salt' }),
  I({ id: 'pottery', name: 'Pottery', kind: 'misc', weight: 2, value: 5, good: 'pottery' }),
  I({ id: 'furniture', name: 'Furniture (flatpack)', kind: 'misc', weight: 15, value: 20, good: 'furniture' }),
  I({ id: 'jewelry', name: 'Jewelry', kind: 'misc', weight: 0.2, value: 70, good: 'jewelry' }),
];
