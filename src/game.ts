/**
 * Game assembly: the one place where every subsystem module is wired into an
 * Engine. Everything else (demo, tests, a future renderer/server) builds
 * worlds through createGame().
 */

import { buildingModule } from './building/index.js';
import { cityModule } from './city/index.js';
import { combatModule } from './combat/index.js';
import type { GameModule } from './core/module.js';
import { economyModule } from './economy/index.js';
import { ecosystemModule } from './ecosystem/index.js';
import { Engine } from './engine.js';
import { factionModule } from './faction/index.js';
import { npcModule } from './npc/index.js';
import { questModule } from './quest/index.js';
import { survivalModule } from './survival/index.js';
import { worldModule } from './world/index.js';

export const ALL_MODULES: readonly GameModule[] = [
  worldModule,
  cityModule,
  npcModule,
  economyModule,
  ecosystemModule,
  factionModule,
  survivalModule,
  buildingModule,
  combatModule,
  questModule,
];

/** Create and initialize a full game world from a seed. */
export function createGame(worldSeed: number): Engine {
  const engine = new Engine({ worldSeed, modules: ALL_MODULES });
  engine.init();
  return engine;
}
