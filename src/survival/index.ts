/**
 * Survival module: the player. Vitals (hunger, thirst, fatigue, warmth,
 * bleeding, poison, disease, broken bones) tick against real weather and
 * biome; commands (move/eat/forage/hunt/mine/fish/craft/trade…) resolve in
 * the input phase against real world services; skills grow by use with no
 * classes. Death is an event the world hears about.
 */

import {
  CombatantC,
  HealthC,
  InterestPointC,
  NamedC,
  PositionC,
} from '../core/components.js';
import { DISEASES, type DiseaseId, regionOf, type SkillId, SKILLS } from '../core/domain.js';
import { defineComponent, type Entity } from '../core/ecs.js';
import { defineEvent } from '../core/events.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import {
  CityDirectoryKey,
  EcosystemQueryKey,
  ItemCatalogKey,
  type ItemId,
  MarketKey,
  PlayerKey,
  type VitalsView,
  WeatherKey,
  WorldQueryKey,
} from '../core/services.js';
import {
  AnimalHunted,
  DiseaseContracted,
  EntityDied,
  PlagueEnded,
  PlagueOutbreak,
  PlayerSpawned,
  SkillLevelUp,
} from '../core/worldEvents.js';
import { ITEMS, type SurvivalItemDef } from './data/items.js';
import { RECIPES } from './data/recipes.js';

interface DiseaseState {
  id: DiseaseId;
  startDay: number;
}

export interface Vitals {
  hunger: number;
  thirst: number;
  fatigue: number;
  warmth: number;
  bleeding: number;
  poison: number;
  diseases: DiseaseState[];
  brokenBones: number;
}

export const VitalsC = defineComponent<Vitals>('survival.vitals');
export const SkillsC = defineComponent<{ xp: Partial<Record<SkillId, number>> }>('survival.skills');
export interface Inventory {
  items: Record<ItemId, number>;
  coins: number;
  equipped: { weapon: ItemId | null; armor: ItemId[] };
}
export const InventoryC = defineComponent<Inventory>('survival.inventory');

export const CommandFailed = defineEvent<{ kind: string; reason: string }>('survival:commandFailed');

const ITEM_BY_ID = new Map<ItemId, SurvivalItemDef>(ITEMS.map((i) => [i.id, i]));
const RECIPE_BY_ID = new Map(RECIPES.map((r) => [r.id, r]));

const HUNTABLE_YIELDS: Partial<Record<string, { meat: number; hide: number }>> = {
  deer: { meat: 4, hide: 2 },
  elk: { meat: 7, hide: 3 },
  boar: { meat: 5, hide: 2 },
  rabbit: { meat: 1, hide: 1 },
  fox: { meat: 1, hide: 2 },
  wildGoat: { meat: 3, hide: 2 },
  wolf: { meat: 2, hide: 3 },
  bear: { meat: 10, hide: 5 },
  mountainLion: { meat: 3, hide: 4 },
};

export function skillLevel(xp: number): number {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 40));
}

export const survivalModule: GameModule = {
  id: 'survival',
  dependsOn: ['world'],

  init(ctx: EngineContext) {
    let player: Entity | null = null;
    /** Cities with an active plague (player presence risks infection). */
    const plagueCities = new Set<number>();

    // ---------------- Item catalog ----------------
    ctx.services.provide(ItemCatalogKey, {
      get: (id) => ITEM_BY_ID.get(id),
      all: () => ITEMS,
      byKind: (kind) => ITEMS.filter((i) => i.kind === kind),
    });

    const inventoryOf = (e: Entity): Inventory | undefined => ctx.ecs.get(e, InventoryC);

    const give = (e: Entity, item: ItemId, count: number): void => {
      const inv = inventoryOf(e);
      if (!inv || count <= 0) return;
      inv.items[item] = (inv.items[item] ?? 0) + count;
    };

    const take = (e: Entity, item: ItemId, count: number): number => {
      const inv = inventoryOf(e);
      if (!inv || count <= 0) return 0;
      const have = inv.items[item] ?? 0;
      const removed = Math.min(have, count);
      if (removed > 0) {
        inv.items[item] = have - removed;
        if (inv.items[item] === 0) delete inv.items[item];
      }
      return removed;
    };

    const grantXp = (e: Entity, skill: SkillId, xp: number): void => {
      const skills = ctx.ecs.get(e, SkillsC);
      if (!skills) return;
      const before = skillLevel(skills.xp[skill] ?? 0);
      // Diminishing returns at higher levels keeps mastery a journey.
      skills.xp[skill] = (skills.xp[skill] ?? 0) + xp / (1 + before * 0.15);
      const after = skillLevel(skills.xp[skill] ?? 0);
      if (after > before) {
        ctx.bus.emit(SkillLevelUp, { entity: e, skill, level: after });
        syncCombatant(e);
      }
    };

    const levelOf = (e: Entity, skill: SkillId): number => {
      const skills = ctx.ecs.get(e, SkillsC);
      return skillLevel(skills?.xp[skill] ?? 0);
    };

    const syncCombatant = (e: Entity): void => {
      const combatant = ctx.ecs.get(e, CombatantC);
      const inv = inventoryOf(e);
      if (!combatant || !inv) return;
      const weapon = inv.equipped.weapon ? ITEM_BY_ID.get(inv.equipped.weapon) : undefined;
      const armor = inv.equipped.armor.reduce((sum, id) => sum + (ITEM_BY_ID.get(id)?.armor ?? 0), 0);
      combatant.attack = 3 + (weapon?.damage ?? 0) + levelOf(e, weapon?.skill ?? 'melee') * 1.5;
      combatant.defense = 2 + armor;
    };

    // ---------------- Player service ----------------
    ctx.services.provide(PlayerKey, {
      spawn: (pos) => {
        if (player !== null && ctx.ecs.isAlive(player)) return player;
        const e = ctx.ecs.create();
        player = e;
        ctx.ecs.add(e, PositionC, { x: pos.x, y: pos.y });
        ctx.ecs.add(e, NamedC, { name: 'the Wanderer' });
        ctx.ecs.add(e, HealthC, { hp: 100, maxHp: 100 });
        ctx.ecs.add(e, InterestPointC, { radiusChunks: 2 });
        ctx.ecs.add(e, CombatantC, {
          attack: 5,
          defense: 2,
          speed: 1.3,
          morale: 0.7,
          aggression: 'defensive',
          side: 'player',
        });
        ctx.ecs.add(e, VitalsC, {
          hunger: 20,
          thirst: 20,
          fatigue: 10,
          warmth: 0,
          bleeding: 0,
          poison: 0,
          diseases: [],
          brokenBones: 0,
        });
        ctx.ecs.add(e, SkillsC, { xp: {} });
        ctx.ecs.add(e, InventoryC, {
          items: { knife: 1, waterskin: 2, bread: 3, bedroll: 1, flint: 2 },
          coins: 25,
          equipped: { weapon: 'knife', armor: ['clothTunic'] },
        });
        syncCombatant(e);
        ctx.bus.emit(
          PlayerSpawned,
          { entity: e, location: { ...pos } },
          { location: { ...pos }, actors: [e], message: 'A wanderer sets foot in the world' },
        );
        return e;
      },
      player: () => (player !== null && ctx.ecs.isAlive(player) ? player : undefined),
      vitals: (e): VitalsView | undefined => {
        const v = ctx.ecs.get(e, VitalsC);
        if (!v) return undefined;
        return { ...v, diseases: v.diseases.map((d) => d.id) };
      },
      skillLevel: levelOf,
      grantSkillXp: grantXp,
      inventoryOf: (e) => new Map(Object.entries(inventoryOf(e)?.items ?? {})),
      giveItem: give,
      takeItem: take,
      coinsOf: (e) => inventoryOf(e)?.coins ?? 0,
      adjustCoins: (e, delta) => {
        const inv = inventoryOf(e);
        if (inv) inv.coins = Math.max(0, inv.coins + delta);
      },
    });

    // ---------------- Vitals ----------------
    ctx.addSystem({
      id: 'survival.vitals',
      phase: 'survival',
      cadence: 10,
      tick: (c) => {
        for (const [e, v] of c.ecs.pairs(VitalsC)) {
          const hp = c.ecs.get(e, HealthC);
          const pos = c.ecs.get(e, PositionC);
          if (!hp || !pos) continue;

          v.hunger = Math.min(100, v.hunger + 0.35);
          v.thirst = Math.min(100, v.thirst + 0.7);
          v.fatigue = Math.min(100, v.fatigue + 0.28);

          // Warmth drifts toward effective temperature plus clothing.
          const weather = c.services.tryGet(WeatherKey);
          if (weather) {
            const inv = inventoryOf(e);
            const clothing = (inv?.equipped.armor ?? []).reduce(
              (sum, id) => sum + (ITEM_BY_ID.get(id)?.warmth ?? 0),
              0,
            );
            const target = weather.effectiveTemperatureAt(pos) - 12 + clothing;
            v.warmth += (target - v.warmth) * 0.15;
          }

          let cause: string | null = null;
          if (v.hunger >= 100) {
            hp.hp -= 0.4;
            cause = 'starvation';
          } else if (v.hunger > 85) hp.hp -= 0.1;
          if (v.thirst >= 100) {
            hp.hp -= 0.6;
            cause = cause ?? 'thirst';
          }
          if (v.warmth < -20) {
            hp.hp -= 0.5;
            cause = cause ?? 'cold';
          } else if (v.warmth > 30) v.fatigue = Math.min(100, v.fatigue + 1);
          if (v.bleeding > 0) {
            hp.hp -= v.bleeding * 0.05;
            v.bleeding *= 0.92;
            if (v.bleeding < 0.1) v.bleeding = 0;
            cause = cause ?? 'bleeding';
          }
          if (v.poison > 0) {
            hp.hp -= v.poison * 0.04;
            v.poison *= 0.96;
            if (v.poison < 0.1) v.poison = 0;
            cause = cause ?? 'poison';
          }

          // Disease progression & environmental contraction.
          const world = c.services.get(WorldQueryKey);
          const rng = c.rng('survival.disease');
          const day = c.clock.day;
          for (const disease of [...v.diseases]) {
            const age = day - disease.startDay;
            if (age >= 2 && age < 9) {
              // Acute stage: each disease has a signature toll.
              switch (disease.id) {
                case 'greyFever': v.fatigue = Math.min(100, v.fatigue + 0.5); break;
                case 'marshChill': v.warmth -= 0.5; break;
                case 'redCough': hp.hp -= 0.15; cause = cause ?? 'disease'; break;
                case 'rotPlague': hp.hp -= 0.4; cause = cause ?? 'disease'; break;
                case 'sleepingBlight': v.fatigue = Math.min(100, v.fatigue + 1); break;
              }
            } else if (age >= 12) {
              v.diseases = v.diseases.filter((d) => d !== disease);
            }
          }
          if (world.biomeAt(pos.x, pos.y) === 'swamp' && rng.chance(0.002)) {
            contract(c, e, v, 'marshChill');
          }
          const cityDir = c.services.tryGet(CityDirectoryKey);
          if (cityDir && plagueCities.size > 0) {
            const city = cityDir.cityAt(pos);
            if (city && plagueCities.has(city.id as number) && rng.chance(0.004)) {
              contract(c, e, v, 'rotPlague');
            }
          }

          // Broken bones knit slowly.
          if (v.brokenBones > 0 && rng.chance(0.002)) v.brokenBones--;

          if (hp.hp <= 0) {
            const location = { ...pos };
            c.ecs.destroy(e);
            if (player === e) player = null;
            c.bus.emit(
              EntityDied,
              { entity: e, cause: cause ?? 'misadventure', location },
              { location, actors: [e], message: `The wanderer dies of ${cause ?? 'misadventure'}` },
            );
          }
        }
      },
    });

    const contract = (c: EngineContext, e: Entity, v: Vitals, id: DiseaseId): void => {
      if (v.diseases.some((d) => d.id === id)) return;
      v.diseases.push({ id, startDay: c.clock.day });
      c.bus.emit(
        DiseaseContracted,
        { entity: e, disease: id },
        { actors: [e], message: `The wanderer contracts ${id}` },
      );
    };

    ctx.bus.on(PlagueOutbreak, (p) => plagueCities.add(p.city as number));
    ctx.bus.on(PlagueEnded, (p) => plagueCities.delete(p.city as number));

    // ---------------- Commands ----------------
    ctx.addSystem({
      id: 'survival.commands',
      phase: 'input',
      tick: (c) => {
        const commands = [
          ...c.drainCommands('player.move'),
          ...c.drainCommands('player.eat'),
          ...c.drainCommands('player.drink'),
          ...c.drainCommands('player.drinkWild'),
          ...c.drainCommands('player.sleep'),
          ...c.drainCommands('player.forage'),
          ...c.drainCommands('player.chopWood'),
          ...c.drainCommands('player.mine'),
          ...c.drainCommands('player.fish'),
          ...c.drainCommands('player.hunt'),
          ...c.drainCommands('player.craft'),
          ...c.drainCommands('player.equip'),
          ...c.drainCommands('player.buy'),
          ...c.drainCommands('player.sell'),
        ];
        if (commands.length === 0) return;
        const e = player;
        if (e === null || !c.ecs.isAlive(e)) {
          for (const cmd of commands) fail(c, cmd.kind, 'no living player');
          return;
        }
        for (const cmd of commands) handleCommand(c, e, cmd.kind, cmd.data as Record<string, unknown>);
      },
    });

    const fail = (c: EngineContext, kind: string, reason: string): void => {
      c.bus.emit(CommandFailed, { kind, reason });
    };

    const handleCommand = (
      c: EngineContext,
      e: Entity,
      kind: string,
      data: Record<string, unknown>,
    ): void => {
      const pos = c.ecs.require(e, PositionC);
      const v = c.ecs.require(e, VitalsC);
      const hp = c.ecs.require(e, HealthC);
      const inv = c.ecs.require(e, InventoryC);
      const world = c.services.get(WorldQueryKey);
      const rng = c.rng('survival.actions');
      const fatiguePenalty = v.fatigue > 90 ? 0.5 : 1;

      switch (kind) {
        case 'player.move': {
          const dx = Number(data.dx ?? 0);
          const dy = Number(data.dy ?? 0);
          const speed = (v.brokenBones > 0 ? 1 : 3) * fatiguePenalty * 2;
          const nx = pos.x + Math.max(-speed, Math.min(speed, dx));
          const ny = pos.y + Math.max(-speed, Math.min(speed, dy));
          if (world.isWater(nx, ny)) return fail(c, kind, 'water blocks the way');
          pos.x = nx;
          pos.y = ny;
          return;
        }
        case 'player.eat':
        case 'player.drink': {
          const item = String(data.item ?? '');
          const def = ITEM_BY_ID.get(item);
          if (!def || (def.nutrition === undefined && def.hydration === undefined)) {
            return fail(c, kind, `cannot consume ${item}`);
          }
          if (take(e, item, 1) === 0) return fail(c, kind, `no ${item} to consume`);
          v.hunger = Math.max(0, v.hunger - (def.nutrition ?? 0));
          v.thirst = Math.max(0, v.thirst - (def.hydration ?? 0));
          if (item === 'healingPotion') hp.hp = Math.min(hp.maxHp, hp.hp + 40);
          if (item === 'antidote') {
            v.poison = 0;
            v.diseases = [];
          }
          if (item === 'warmingDraught') v.warmth += 15;
          if (item === 'medicine') v.diseases = v.diseases.slice(1);
          return;
        }
        case 'player.drinkWild': {
          if (world.isWater(pos.x + 1, pos.y) || world.isWater(pos.x - 1, pos.y) ||
              world.isWater(pos.x, pos.y + 1) || world.isWater(pos.x, pos.y - 1) ||
              world.biomeAt(pos.x, pos.y) === 'river') {
            v.thirst = Math.max(0, v.thirst - 45);
            if (rng.chance(0.05)) contract(c, e, v, 'marshChill');
            return;
          }
          // No adjacent water: sip from dew/plants, less effective.
          v.thirst = Math.max(0, v.thirst - 12);
          return;
        }
        case 'player.sleep': {
          const hours = Math.max(1, Math.min(12, Number(data.hours ?? 8)));
          v.fatigue = Math.max(0, v.fatigue - hours * 12);
          hp.hp = Math.min(hp.maxHp, hp.hp + hours * 1.5);
          return;
        }
        case 'player.forage': {
          const fertility = world.fertilityAt(pos.x, pos.y);
          const found = rng.int(0, Math.max(1, Math.round(fertility * 4)));
          if (found > 0) give(e, 'berries', found);
          if (rng.chance(fertility * 0.5)) give(e, 'herbs', 1);
          if (rng.chance(0.3)) give(e, 'wood', 1);
          if (rng.chance(0.2)) give(e, 'flint', 1);
          grantXp(e, 'survival', 4);
          return;
        }
        case 'player.chopWood': {
          if ((inv.items.axe ?? 0) === 0) return fail(c, kind, 'an axe is required');
          const biome = world.biomeAt(pos.x, pos.y);
          if (biome !== 'forest' && biome !== 'taiga' && biome !== 'jungle') {
            return fail(c, kind, 'no trees here');
          }
          give(e, 'wood', rng.int(2, 4) * fatiguePenalty >= 2 ? rng.int(2, 4) : 1);
          grantXp(e, 'woodcutting', 6);
          return;
        }
        case 'player.mine': {
          if ((inv.items.pickaxe ?? 0) === 0) return fail(c, kind, 'a pickaxe is required');
          const richness = world.oreRichnessAt(pos.x, pos.y);
          give(e, 'stone', rng.int(1, 3));
          if (rng.chance(richness * 0.8)) give(e, 'ironOre', rng.int(1, 2));
          if (rng.chance(richness * 0.5)) give(e, 'coal', 1);
          if (rng.chance(richness * 0.05)) give(e, 'gems', 1);
          grantXp(e, 'mining', 7);
          if (rng.chance(0.005)) {
            v.brokenBones++;
            v.bleeding += 2;
          }
          return;
        }
        case 'player.fish': {
          if ((inv.items.fishingRod ?? 0) === 0) return fail(c, kind, 'a fishing rod is required');
          const nearWater =
            world.isWater(pos.x + 2, pos.y) || world.isWater(pos.x - 2, pos.y) ||
            world.isWater(pos.x, pos.y + 2) || world.isWater(pos.x, pos.y - 2) ||
            world.isWater(pos.x + 1, pos.y) || world.isWater(pos.x - 1, pos.y);
          if (!nearWater) return fail(c, kind, 'no water within reach');
          if (rng.chance(0.4 + levelOf(e, 'fishing') * 0.06)) {
            const eco = c.services.tryGet(EcosystemQueryKey);
            const caught = eco ? eco.cull(regionOf(pos), 'riverFish', 1, 'fishing') : 1;
            give(e, 'rawFish', Math.max(0, caught) > 0 ? rng.int(1, 2) : 0);
          }
          grantXp(e, 'fishing', 5);
          return;
        }
        case 'player.hunt': {
          const weapon = inv.equipped.weapon ? ITEM_BY_ID.get(inv.equipped.weapon) : undefined;
          if (!weapon?.damage || weapon.damage < 4) return fail(c, kind, 'a real weapon is required to hunt');
          const eco = c.services.tryGet(EcosystemQueryKey);
          const region = regionOf(pos);
          const huntable = eco
            ? eco.speciesIn(region).filter((s) => HUNTABLE_YIELDS[s] && eco.populationOf(region, s) >= 1)
            : [];
          if (eco && huntable.length === 0) return fail(c, kind, 'the land here is empty of game');
          const success = rng.chance(0.35 + levelOf(e, 'hunting') * 0.07);
          grantXp(e, 'hunting', 8);
          if (!success) return;
          if (eco && huntable.length > 0) {
            const species = rng.weightedPick(huntable, (s) => eco.populationOf(region, s));
            const killed = eco.cull(region, species, 1, 'hunting');
            if (killed > 0) {
              const yields = HUNTABLE_YIELDS[species]!;
              give(e, 'rawMeat', yields.meat);
              give(e, 'hide', yields.hide);
              c.bus.emit(AnimalHunted, { entity: e, region, species, count: 1 });
            }
          } else {
            give(e, 'rawMeat', 1);
            give(e, 'hide', 1);
          }
          return;
        }
        case 'player.craft': {
          const recipe = RECIPE_BY_ID.get(String(data.recipe ?? ''));
          if (!recipe) return fail(c, kind, 'unknown recipe');
          if (levelOf(e, recipe.skill) < recipe.minLevel) {
            return fail(c, kind, `${recipe.skill} level ${recipe.minLevel} required`);
          }
          if (recipe.station === 'forge' || recipe.station === 'alchemyTable') {
            const cityDir = c.services.tryGet(CityDirectoryKey);
            if (!cityDir?.cityAt(pos)) return fail(c, kind, `a ${recipe.station} is only found in cities`);
          }
          for (const [item, count] of Object.entries(recipe.inputs)) {
            if ((inv.items[item] ?? 0) < count) return fail(c, kind, `missing ${item}`);
          }
          for (const [item, count] of Object.entries(recipe.inputs)) take(e, item, count);
          give(e, recipe.output, recipe.count);
          grantXp(e, recipe.skill, recipe.xp);
          return;
        }
        case 'player.equip': {
          const item = String(data.item ?? '');
          const def = ITEM_BY_ID.get(item);
          if (!def || (inv.items[item] ?? 0) === 0) return fail(c, kind, `no ${item} to equip`);
          if (def.damage !== undefined && def.damage > 0) inv.equipped.weapon = item;
          else if (def.armor !== undefined) {
            if (!inv.equipped.armor.includes(item)) inv.equipped.armor.push(item);
          } else return fail(c, kind, `${item} cannot be equipped`);
          syncCombatant(e);
          return;
        }
        case 'player.buy':
        case 'player.sell': {
          const market = c.services.tryGet(MarketKey);
          if (!market) return fail(c, kind, 'no market reachable');
          const cityId = Number(data.city);
          const good = String(data.good ?? '') as never;
          const qty = Math.max(1, Number(data.qty ?? 1));
          const item = ITEMS.find((i) => i.good === good && i.id === (good as string)) ?? ITEMS.find((i) => i.good === good);
          if (!item) return fail(c, kind, `no tradeable item for ${good}`);
          if (kind === 'player.buy') {
            const price = market.priceOf(cityId as never, good);
            const affordable = Math.min(qty, Math.floor(inv.coins / Math.max(0.01, price * 1.05)));
            if (affordable <= 0) return fail(c, kind, 'not enough coin');
            const { filled, cost } = market.buy(cityId as never, good, affordable);
            if (filled === 0) return fail(c, kind, 'the market has no stock');
            inv.coins = Math.max(0, inv.coins - Math.ceil(cost));
            give(e, item.id, filled);
          } else {
            const have = inv.items[item.id] ?? 0;
            if (have === 0) return fail(c, kind, `nothing to sell`);
            const { filled, revenue } = market.sell(cityId as never, good, Math.min(qty, have));
            take(e, item.id, filled);
            inv.coins += Math.floor(revenue);
          }
          grantXp(e, 'trading', 5);
          return;
        }
        default:
          return fail(c, kind, 'unknown command');
      }
    };

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'survival',
      version: 1,
      capture: () => ({ player, plagueCities: [...plagueCities] }),
      restore: (data) => {
        const d = data as { player: Entity | null; plagueCities: number[] };
        player = d.player;
        plagueCities.clear();
        for (const city of d.plagueCities) plagueCities.add(city);
      },
    });
  },
};
