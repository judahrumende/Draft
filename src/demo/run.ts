/**
 * Headless demo: generate a world from a seed, drop a player in, let the
 * simulation run for N days with a simple survival autopilot, and print what
 * happened — cities, factions, markets, wildlife, and the world chronicle.
 *
 * Usage: node dist/demo/run.js [--seed 12345] [--days 30] [--chronicle]
 */

import { regionOf } from '../core/domain.js';
import type { ChronicleEntry } from '../core/events.js';
import {
  CityDirectoryKey,
  EcosystemQueryKey,
  FactionDirectoryKey,
  MarketKey,
  PlayerKey,
  QuestBoardKey,
  type CityView,
} from '../core/services.js';
import { PositionC } from '../core/components.js';
import { formatTime, TICKS_PER_DAY, TICKS_PER_YEAR } from '../core/time.js';
import type { Engine } from '../engine.js';
import { createGame } from '../game.js';
import { writeSaveFile } from '../persistence/saveFile.js';

interface Args {
  seed: number;
  days: number;
  fullChronicle: boolean;
  save?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { seed: 20260706, days: 30, fullChronicle: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed') args.seed = Number(argv[++i]);
    else if (a === '--days') args.days = Number(argv[++i]);
    else if (a === '--chronicle') args.fullChronicle = true;
    else if (a === '--save') args.save = argv[++i];
  }
  return args;
}

function formatEntryTime(entry: ChronicleEntry): string {
  if (entry.tick < 0) {
    const yearsAgo = Math.max(1, Math.round(-entry.tick / TICKS_PER_YEAR));
    return `${yearsAgo} years before the founding`;
  }
  return formatTime(entry.tick);
}

function printChronicle(entries: readonly ChronicleEntry[]): void {
  for (const e of entries) {
    console.log(`  [${formatEntryTime(e)}] ${e.message}${e.causeId ? `  (← #${e.causeId})` : ''}`);
  }
}

function cityLine(c: CityView): string {
  const status = c.ruined ? 'RUINS' : `pop ${Math.round(c.population)}`;
  return `  ${c.name.padEnd(22)} ${c.specialization.padEnd(18)} ${status.padEnd(11)} at (${Math.round(c.location.x)}, ${Math.round(c.location.y)}) stability ${c.stability.toFixed(2)} food ${Math.round(c.foodReserveDays)}d`;
}

/**
 * Minimal survival autopilot so the demo player participates in the world.
 * Runs several times a day: keeping a wanderer alive takes more than one
 * decision every 16 hours.
 */
function autopilot(engine: Engine, day: number, slot: number): void {
  const players = engine.services.get(PlayerKey);
  const entity = players.player();
  if (!entity || !engine.ecs.isAlive(entity)) return;
  const vitals = players.vitals(entity);
  if (!vitals) return;
  const inventory = players.inventoryOf(entity);
  const rng = engine.rngStream('demo.autopilot');

  if (vitals.thirst > 30) engine.postCommand({ kind: 'player.drinkWild', data: {} });
  if (vitals.hunger > 30) {
    const food = ['bread', 'stew', 'cookedMeat', 'cookedFish', 'berries', 'rawMeat'].find(
      (f) => (inventory.get(f) ?? 0) > 0,
    );
    if (food) engine.postCommand({ kind: 'player.eat', data: { item: food } });
    else {
      engine.postCommand({ kind: 'player.forage', data: {} });
      engine.postCommand({ kind: 'player.forage', data: {} });
    }
  }
  if ((inventory.get('rawMeat') ?? 0) > 0) {
    engine.postCommand({ kind: 'player.craft', data: { recipe: 'cookMeat' } });
  }
  if (vitals.fatigue > 65) engine.postCommand({ kind: 'player.sleep', data: { hours: 6 } });

  // One piece of "work" per slot: gather, hunt, wander.
  const job = (day + slot) % 3;
  if (job === 0) engine.postCommand({ kind: 'player.forage', data: {} });
  else if (job === 1) engine.postCommand({ kind: 'player.hunt', data: {} });
  else engine.postCommand({ kind: 'player.move', data: { dx: rng.int(-3, 3), dy: rng.int(-3, 3) } });
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  console.log(`\n=== INFINITE SURVIVAL — world seed ${args.seed} ===\n`);

  const startedAt = process.hrtime.bigint();
  const engine = createGame(args.seed);
  const genMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

  const cities = engine.services.get(CityDirectoryKey);
  const factions = engine.services.get(FactionDirectoryKey);
  const players = engine.services.get(PlayerKey);

  console.log(`World generated in ${genMs.toFixed(0)}ms.`);
  console.log(`\n--- THE DEEP PAST (pre-history chronicle) ---`);
  printChronicle(engine.chronicle.all().filter((e) => e.tick < 0));

  console.log(`\n--- CITIES (${cities.cities().length}) ---`);
  for (const c of cities.cities()) console.log(cityLine(c));

  console.log(`\n--- FACTIONS ---`);
  for (const f of factions.factions()) {
    const capital = f.capital !== undefined ? cities.get(f.capital)?.name : undefined;
    console.log(
      `  ${f.name.padEnd(26)} ${f.kind.padEnd(18)} cities ${f.cities.length}` +
        (capital ? `  capital ${capital}` : '') +
        `  might ${Math.round(f.might)}`,
    );
  }

  // Spawn the player just outside the first living city.
  const home = cities.cities().find((c) => !c.ruined);
  const spawnPos = home
    ? { x: home.location.x + home.radius + 6, y: home.location.y }
    : { x: 0, y: 0 };
  const player = players.spawn(spawnPos);
  console.log(`\nPlayer spawned near ${home ? home.name : 'the origin'} at (${Math.round(spawnPos.x)}, ${Math.round(spawnPos.y)}).`);

  console.log(`\n--- SIMULATING ${args.days} DAYS ---`);
  const chronicleStart = engine.chronicle.length;
  const SLOTS_PER_DAY = 4;
  for (let day = 0; day < args.days; day++) {
    for (let slot = 0; slot < SLOTS_PER_DAY; slot++) {
      autopilot(engine, day, slot);
      engine.advanceTicks(TICKS_PER_DAY / SLOTS_PER_DAY);
    }
    if ((day + 1) % 8 === 0 || day === args.days - 1) {
      const living = cities.cities().filter((c) => !c.ruined);
      const totalPop = living.reduce((sum, c) => sum + c.population, 0);
      console.log(
        `  ${engine.clock.format().padEnd(28)} | cities ${living.length}, total pop ${Math.round(totalPop)}, chronicle +${engine.chronicle.length - chronicleStart}`,
      );
    }
  }

  console.log(`\n--- THE CHRONICLE (what happened) ---`);
  const lived = engine.chronicle.all().filter((e) => e.tick >= 0);
  printChronicle(args.fullChronicle ? lived : lived.slice(-45));
  if (!args.fullChronicle && lived.length > 45) {
    console.log(`  … ${lived.length - 45} earlier entries (--chronicle for all)`);
  }

  // A sampled causal chain, to show emergent cause → effect storytelling.
  const caused = lived.filter((e) => e.causeId !== undefined).at(-1);
  if (caused) {
    console.log(`\n--- A CAUSAL CHAIN ---`);
    printChronicle(engine.chronicle.causeChain(caused.id));
  }

  const market = engine.services.tryGet(MarketKey);
  const living = cities.cities().filter((c) => !c.ruined).slice(0, 3);
  if (market && living.length > 0) {
    console.log(`\n--- MARKET PRICES ---`);
    const goods = ['grain', 'bread', 'ironOre', 'tools', 'meat'] as const;
    for (const c of living) {
      console.log(
        `  ${c.name.padEnd(22)} ` +
          goods.map((g) => `${g} ${market.priceOf(c.id, g).toFixed(1)}`).join('  '),
      );
    }
  }

  const eco = engine.services.tryGet(EcosystemQueryKey);
  const pos = engine.ecs.get(player, PositionC);
  if (eco && pos) {
    const region = regionOf(pos);
    const speciesHere = eco.speciesIn(region);
    if (speciesHere.length > 0) {
      console.log(`\n--- WILDLIFE AROUND THE PLAYER ---`);
      console.log(
        '  ' +
          speciesHere
            .map((s) => `${s} ${Math.round(eco.populationOf(region, s))}`)
            .join(', '),
      );
    }
  }

  const quests = engine.services.tryGet(QuestBoardKey);
  if (quests) {
    const offered = quests.all().filter((q) => q.state === 'offered');
    console.log(`\n--- OPEN QUESTS (${offered.length}) ---`);
    for (const q of offered.slice(0, 8)) {
      const where = q.city !== undefined ? cities.get(q.city)?.name : 'the wilds';
      console.log(`  [${q.kind}] ${q.title} — ${where}, reward ${Math.round(q.rewardCoins)} coins`);
    }
  }

  const vitals = players.vitals(player);
  if (vitals && engine.ecs.isAlive(player)) {
    console.log(
      `\nPlayer after ${args.days} days: hunger ${Math.round(vitals.hunger)}, thirst ${Math.round(vitals.thirst)}, fatigue ${Math.round(vitals.fatigue)}, coins ${players.coinsOf(player)}.`,
    );
  } else {
    console.log(`\nThe player did not survive. The world, indifferent, went on without them.`);
  }

  if (args.save) {
    writeSaveFile(engine, args.save);
    console.log(`\nSaved world to ${args.save}.`);
  }
  console.log(`\nChronicle hash ${engine.chronicle.hash()} — same seed always reproduces this world.\n`);
}

main();
