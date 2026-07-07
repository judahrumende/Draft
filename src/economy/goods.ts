/**
 * Goods master data: base prices, class, elasticity (how hard demand shifts
 * move price), and transportability (value density for caravans), plus the
 * per-specialization production and population consumption tables that drive
 * every city market.
 */

import type { CitySpecialization, GoodId } from '../core/domain.js';

export type GoodClass = 'staple' | 'raw' | 'craft' | 'luxury';

export interface GoodDef {
  base: number;
  cls: GoodClass;
  elasticity: number;
  transport: number;
}

export const GOOD_DEFS: Record<GoodId, GoodDef> = {
  grain: { base: 2, cls: 'staple', elasticity: 1.4, transport: 0.6 },
  bread: { base: 3, cls: 'staple', elasticity: 1.3, transport: 0.5 },
  meat: { base: 6, cls: 'staple', elasticity: 1.1, transport: 0.5 },
  fish: { base: 5, cls: 'staple', elasticity: 1.1, transport: 0.5 },
  vegetables: { base: 3, cls: 'staple', elasticity: 1.2, transport: 0.4 },
  fruit: { base: 4, cls: 'staple', elasticity: 1.1, transport: 0.4 },
  salt: { base: 8, cls: 'raw', elasticity: 0.9, transport: 1 },
  ale: { base: 4, cls: 'staple', elasticity: 0.9, transport: 0.6 },
  wine: { base: 10, cls: 'luxury', elasticity: 0.8, transport: 0.9 },
  spices: { base: 25, cls: 'luxury', elasticity: 0.7, transport: 1.4 },
  wood: { base: 2, cls: 'raw', elasticity: 1, transport: 0.3 },
  stone: { base: 3, cls: 'raw', elasticity: 1, transport: 0.2 },
  clay: { base: 2, cls: 'raw', elasticity: 0.9, transport: 0.3 },
  coal: { base: 5, cls: 'raw', elasticity: 1, transport: 0.5 },
  ironOre: { base: 7, cls: 'raw', elasticity: 1.1, transport: 0.5 },
  ironIngot: { base: 15, cls: 'craft', elasticity: 1, transport: 0.9 },
  copperOre: { base: 6, cls: 'raw', elasticity: 1, transport: 0.5 },
  gold: { base: 60, cls: 'luxury', elasticity: 0.6, transport: 2 },
  gems: { base: 80, cls: 'luxury', elasticity: 0.6, transport: 2.2 },
  tools: { base: 18, cls: 'craft', elasticity: 1, transport: 1 },
  weapons: { base: 30, cls: 'craft', elasticity: 0.9, transport: 1.1 },
  armor: { base: 40, cls: 'craft', elasticity: 0.9, transport: 1 },
  cloth: { base: 8, cls: 'craft', elasticity: 1, transport: 0.8 },
  leather: { base: 7, cls: 'raw', elasticity: 1, transport: 0.7 },
  pottery: { base: 5, cls: 'craft', elasticity: 0.9, transport: 0.5 },
  furniture: { base: 20, cls: 'craft', elasticity: 0.8, transport: 0.6 },
  herbs: { base: 6, cls: 'raw', elasticity: 0.9, transport: 0.9 },
  medicine: { base: 22, cls: 'craft', elasticity: 0.8, transport: 1.2 },
  books: { base: 35, cls: 'luxury', elasticity: 0.7, transport: 1.2 },
  jewelry: { base: 70, cls: 'luxury', elasticity: 0.6, transport: 2 },
  horses: { base: 50, cls: 'raw', elasticity: 0.8, transport: 1.2 },
  livestock: { base: 12, cls: 'raw', elasticity: 1, transport: 0.6 },
};

export const ALL_GOODS = Object.keys(GOOD_DEFS) as GoodId[];

/** Daily production per 1000 population, by specialization. */
export const PRODUCTION: Record<CitySpecialization, Partial<Record<GoodId, number>>> = {
  tradeCapital: { bread: 30, ale: 20, cloth: 10, furniture: 4, jewelry: 1.5, books: 2 },
  portCity: { fish: 70, salt: 20, spices: 4, ale: 10 },
  miningCity: { ironOre: 45, coal: 35, stone: 40, copperOre: 15, gems: 1.5, gold: 0.8 },
  farmingTown: { grain: 90, vegetables: 40, livestock: 12, fruit: 20, wood: 10 },
  militaryStronghold: { weapons: 6, armor: 4, horses: 3, stone: 10 },
  religiousCenter: { books: 5, medicine: 8, wine: 8, herbs: 10 },
  craftingCity: { tools: 15, cloth: 20, pottery: 15, furniture: 8, ironIngot: 10 },
  frontierTown: { wood: 25, leather: 10, meat: 15, herbs: 6 },
};

/** Daily consumption per 1000 population (staples heavy). */
export const CONSUMPTION: Partial<Record<GoodId, number>> = {
  grain: 45,
  bread: 25,
  meat: 12,
  fish: 10,
  vegetables: 18,
  fruit: 6,
  ale: 12,
  salt: 3,
  wood: 15,
  cloth: 4,
  pottery: 2,
  tools: 2,
  herbs: 1.5,
  medicine: 1,
  furniture: 0.8,
  wine: 1.2,
  spices: 0.5,
};
