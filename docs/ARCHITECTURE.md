# Infinite Survival — Architecture

Infinite Survival is an open-world survival game in which every playthrough is unique:
an effectively infinite, deterministic, procedurally generated world populated by
**living procedural cities** instead of villages. Civilizations rise and fall, economies
shift, ecosystems migrate, and quests emerge from real simulation events — whether or not
the player is watching.

This document is the binding contract for the codebase. Every subsystem is implemented
against the interfaces described here.

---

## 1. Design pillars

1. **Determinism first.** One 64-bit world seed fully determines terrain, cities, NPCs,
   and history. Replaying the same seed with the same inputs produces the same world.
   All randomness flows through `core/rng` (no `Math.random`, no `Date.now` in simulation
   code). This enables infinite worlds (generate-on-demand), tiny save files (store only
   deltas), reproducible bugs, and lockstep multiplayer.
2. **The player is not the center.** Simulation is world-driven. Systems tick the world;
   the player is just one entity. Far-away regions run a cheaper *abstract* simulation
   (level-of-detail simulation), so the whole world evolves at scale.
3. **Event-driven coupling.** Subsystems never call each other directly. They communicate
   through ECS components (shared data) and the typed `EventBus` (shared happenings).
   The quest system, for example, knows nothing about wolves — it reacts to
   `ecosystem:predation` and `city:foodShortage` events.
4. **Data-oriented ECS.** Game state lives in component stores, not object graphs.
   Systems are stateless functions over queries. This keeps the simulation cache-friendly,
   serializable, and testable.
5. **Emergence over scripts.** No hand-authored quests, cities, or NPCs. Content is
   produced by generators + simulation, and *meaning* is produced by the event chronicle
   (world history) that ties happenings into causal chains.

---

## 2. Repository layout

```
src/
  core/          Deterministic foundation (no game rules here)
    rng.ts           sfc32 PRNG, splitmix32, seed derivation (deriveSeed)
    noise.ts         Perlin gradient noise, fBm, ridged, domain warp (2D & 3D)
    math.ts          vec2 helpers, lerp/clamp, Poisson-disk sampling, grid utils
    ids.ts           Branded entity/id types and id allocation
    ecs.ts           Entity-Component store, queries, System & phase scheduler
    events.ts        Typed EventBus + deferred queue + Chronicle (world history log)
    time.ts          GameClock: ticks, days, seasons, years, calendar math
    save.ts          SaveRegistry: per-module serializers, snapshot/restore
    module.ts        GameModule contract + EngineContext
  world/         Geography: chunks, biomes, terrain, climate  (contract types in world/types.ts)
    generation/      terrain, climate, rivers, caves, structures (ruins/dungeons/temples)
    chunks.ts        ChunkManager: streaming, interest management, LOD tiers
  city/          Procedural cities: siting, districts, layout, buildings, growth/decline
  npc/           NPC identity, personality, memory, relationships, goals, dialogue
  economy/       Markets, prices, production/consumption, trade routes, caravans
  ecosystem/     Species, animal agents + regional populations, migration, predation
  faction/       Kingdoms, diplomacy, wars, technology discovery, region control
  survival/      Player vitals (hunger/thirst/temp/disease/injury), items, crafting, skills
  building/      Player construction, settlement formation, NPC move-in
  combat/        Real-time combat model, damage, group tactics AI
  quest/         Emergent quest generation from chronicle events
  persistence/   Save/load orchestration: seed + delta journal + module snapshots
  engine.ts      Engine: wires modules, owns ECS + bus + clock + scheduler
  demo/run.ts    Headless demo: generate a world, simulate N days, print the chronicle
```

Rendering is intentionally out of scope for this layer: the engine is **headless** and
deterministic. A client (voxel or otherwise) renders by sampling the same generators
(`heightAt`, `sampleDensity`, city layouts) and subscribing to events.

---

## 3. Core contracts

### 3.1 Determinism & seeding

Every generator derives its seed from the world seed plus a namespace path:

```ts
deriveSeed(worldSeed, 'terrain')            // terrain noise
deriveSeed(worldSeed, 'city', cx, cy)       // the city whose seed cell is (cx, cy)
deriveSeed(worldSeed, 'npc', citySeed, i)   // i-th founding citizen
```

`deriveSeed` is an order-sensitive 32-bit hash (FNV/splitmix mix) over the parts.
Simulation randomness uses per-system `Rng` streams forked from the world seed so that
adding a system never perturbs another system's stream.

### 3.2 ECS

- `Entity` is a branded integer. Component types are created with
  `defineComponent<T>(name)` and stored in per-type `Map`s (sparse stores).
- `EcsWorld.query(A, B, ...)` iterates entities holding all listed components.
- Systems declare a `phase` (see §3.4) and an optional `cadence` (tick every N ticks,
  with a deterministic per-system offset so work spreads across frames).
- ECS state is snapshot-serializable via component serializers registered in `save.ts`.

### 3.3 Events & the Chronicle

`EventBus` is typed by a global `WorldEventMap` (declaration-merged: each module augments
it with its own events, namespaced `module:eventName`). Emission is **deferred**: events
emitted during a phase are delivered between phases in deterministic order.

Events marked `significant` are appended to the **Chronicle** — the permanent world
history (with game timestamp, location, actors, and a `cause` link to a prior chronicle
entry). The Chronicle is what makes emergent stories legible: quests, rumors, NPC memory,
and the demo's narrative log all read from it.

### 3.4 Tick model & phases

`GameClock`: **1 tick = 1 in-game minute**, 960 ticks/day (16h active day model),
8 days/season, 4 seasons/year. Systems run in fixed phase order each tick:

```
input → ambient (weather/climate) → ecosystem → npc → economy → city →
faction → quest → combat → survival → building → cleanup (events flush between phases)
```

Slow processes (city growth, faction politics, ecosystem populations) use cadences of
hours or days rather than ticking every minute.

### 3.5 Simulation LOD (the "living world" scalability answer)

Space is organized as:

- **Chunks** (32×32 tiles) — terrain detail, streamed around *interest points*.
- **Regions** (16×16 chunks = 512×512 tiles) — the unit of abstract simulation.

Three LOD tiers, managed by `ChunkManager` from interest points (players, followed NPCs):

| Tier | Where | What runs |
|------|-------|-----------|
| `active` | chunks near an interest point | full ECS agents: individual animals, NPCs with schedules, combat |
| `warm` | regions adjacent to active ones | daily aggregate ticks: population counts, market clearing, herd positions |
| `cold` | everywhere else | seasonal statistical updates: city growth curves, faction wars resolved by lanchester-style math, ecosystem carrying capacity |

Every module implements both a *concrete* path (ECS agents) and an *abstract* path
(aggregate state on region/city records), plus **promotion/demotion**: when a region
warms up, aggregate state is deterministically expanded into agents
(`deriveSeed(worldSeed, 'expand', regionId, day)`); when it cools, agents are folded
back into aggregates. History must not "pop": aggregates are the source of truth for
cold regions, agents for active ones.

### 3.6 Module contract

```ts
interface GameModule {
  readonly id: string;                       // 'worldgen', 'city', ...
  readonly dependsOn?: readonly string[];    // init ordering only, not call coupling
  init(ctx: EngineContext): void;            // register components, systems, listeners, savers
}
```

`EngineContext` exposes `{ ecs, bus, clock, rng(streamName), worldSeed, save, services }`.
`services` is a tiny typed locator for read-only cross-module queries
(e.g. `services.get(WorldQueryService)` for `heightAt/biomeAt`); mutation still flows
through events only.

---

## 4. World generation

Layered, all derived from the world seed, all pure functions of coordinates:

1. **Continents & elevation** — domain-warped fBm; ridged noise for mountain belts;
   oceans below sea level, islands from secondary continent noise.
2. **Climate** — temperature = latitude band + elevation lapse + noise; moisture =
   distance-to-ocean proxy + prevailing-wind noise. (temperature, moisture, elevation) →
   Whittaker-style biome table: ocean, beach, plains, forest, jungle, swamp, desert,
   savanna, taiga, tundra, snow, mountain, volcano.
3. **Rivers** — deterministic descent tracing from mountain springs to the sea, carving
   valleys and depositing fertile floodplains; lakes at local minima; underground rivers
   from 3D cave noise below the water table.
4. **Caves** — 3D ridged noise tubes + cavern noise, sampled on demand
   (`sampleDensity(x, y, z)`), denser near volcanoes; ore veins seeded per chunk.
5. **Structures** — Poisson-disk candidate points per structure class (ruins, dungeons,
   temples, abandoned settlements, castles, mines), filtered by biome/slope/water
   fitness, each with its own generated micro-history entry in the Chronicle.

Worldgen never allocates whole worlds: everything is computed per-chunk on demand and
cached; only *modifications* (mined tiles, built structures) are stored.

---

## 5. Cities

Cities replace villages. Pipeline:

1. **Siting** — per super-cell (e.g. every 24×24 chunks) score candidate sites:
   fresh water, arable land, ore, harbor access, defensibility. High scores found cities
   at world-history generation; score also drives the *specialization*: trade capital,
   military stronghold, mining city, religious center, farming town, port, frontier town.
   Some rolls produce *ruined/overrun* cities (founded in history, destroyed in history).
2. **Layout** — seeded growth from the city center: districts placed by specialization
   (market, temple, castle/keep, harbor, industrial, residential rings, slums, farms
   outside walls), organic street network (space-colonization along desire lines between
   gates and landmarks), walls sized to historical peak population, underground tunnels
   for old/rich cities.
3. **Buildings** — each district fills lots with parameterized building archetypes
   (homes, workshops, taverns, temples, barracks, libraries, blacksmiths, docks...).
   Buildings are records (owner, function, jobs, capacity) — geometry is generated by
   clients from the record + seed.
4. **Dynamics** — cities are living entities with population, food balance, wealth,
   stability, and leadership. Daily/seasonal ticks grow or shrink districts, found
   daughter towns, or collapse the city (→ ruins + refugees events). Player-built
   settlements register as cities once they cross thresholds (§ Building).

City history (founding, plagues, sieges, golden ages) is generated into the Chronicle
during world-history bootstrap, so a new world starts ~200 years deep in believable past.

---

## 6. NPCs

- **Identity**: generated name (culture-derived phonemes), age, personality (5-axis:
  bravery, empathy, greed, discipline, openness), occupation, skills, goals, fears,
  morality, wealth, home + workplace building ids, faction, family ties.
- **Memory**: bounded episodic store of `MemoryRecord`s (what/who/where/when/valence/
  importance). Decay by importance; crimes/rescues/betrayals decay slowest. Memories are
  written from events the NPC witnessed or was told (gossip propagates memories between
  NPCs with distortion). Dialogue and disposition read from memory: an NPC you saved
  years ago greets you differently.
- **Relationships**: sparse weighted graph (family, friend, rival, employer, debtor...)
  updated by interaction events.
- **Goal planning**: utility-scored goal selection (needs, personality, memory) feeding
  a small hierarchical planner (goal → task queue → primitive actions). Daily schedules
  (work/meals/tavern/sleep) as the default plan; events (crime seen, war, hunger)
  preempt.
- Only NPCs in `active` chunks run full agents; others live as city aggregate stats +
  a persistent roster of *notable* NPCs (leaders, merchants, anyone the player has
  significantly interacted with — those are never abstracted away).

---

## 7. Economy

- Each city market tracks per-good `supply`, `demand`, `price` (clearing price nudged
  toward equilibrium each day; elasticity per good class).
- Production from buildings + district specialization + hinterland (farms, mines,
  fisheries); consumption from population + military + construction.
- **Trade routes** between cities form where price spreads exceed transport cost;
  caravans are entities (attackable, robbable — a lost caravan emits events that ripple
  prices and spawn quests). Roads improve with use; dangerous roads raise transport cost.
- Player trades move real supply/demand — cornering a small town's iron market is
  possible and visible.

## 8. Ecosystem

- Species table (herbivores/predators/fish/livestock) with diet, biome affinity,
  territory size, breeding season, migration triggers.
- `warm/cold` tiers: per-region population pools with logistic growth, predation
  coupling (Lotka-Volterra-flavored), seasonal migration between regions.
- `active` tier: individual animal agents with hunger/fear/territory/sleep behavior
  states, expanded deterministically from the pools.
- Overhunting a region collapses prey → predators raid livestock → city food events →
  quests. Forests regrow over abandoned land (succession on the vegetation layer).

## 9. Factions & living history

- Factions: kingdoms/city-states/guilds/religions/bandit clans; each with leadership,
  legitimacy, treasury, armies (abstract), stances (war/peace/alliance/vassal/trade pact).
- World-history bootstrap simulates ~200 years at cold LOD before play begins.
- Ongoing: seasonal diplomacy ticks score interests (border friction, trade dependency,
  religion, personal grudges of leaders — leaders are NPCs) → wars, alliances, marriages,
  rebellions, technology diffusion. Wars at cold LOD resolve battles statistically but
  emit sieges near players as concrete events.

## 10. Survival, building, combat, progression, quests

- **Survival**: hunger, thirst, temperature (climate + season + clothing + shelter),
  fatigue/sleep, disease (contagion via city outbreak events), bleeding, broken bones,
  poison. Actions: cooking, hunting, fishing, farming, mining, smithing, alchemy.
  Item/recipe system is data-driven (`survival/data/*.ts`).
- **Skills**: no classes; use-based progression with soft caps and learning curves
  (`skill.xp += use; level = curve(xp)`), skills gate recipe quality and action speed.
- **Building**: grid placement of parameterized structures; structural integrity checks;
  named settlements form when thresholds met (beds, food supply, wall integrity) →
  NPC migration events → merchants open shops → guards patrol → the settlement becomes
  a real city record managed by the city module (player retains governance hooks).
- **Combat**: real-time tick combat — melee/archery/magic/stealth/mounted; stamina,
  poise, armor zones; squad AI: shared blackboard per encounter (focus targets,
  flanking slots, retreat morale), archers kite, wolves circle.
- **Quests**: a rule engine over Chronicle events. Each rule template
  (investigation, shortage relief, escort, rebellion, plague, ruin-delving...) matches
  causal event patterns and instantiates a quest with real world entities as
  stakeholders, real rewards from the actual economy, and consequences that are just…
  more events. Nothing is fetch-quest filler; if the chronicle is quiet, quests are rare.

## 11. Persistence

Save = `{ worldSeed, clock, chronicle, module snapshots, chunk delta journal }`.
Unmodified terrain is never saved (regenerable). Module snapshots use versioned
serializers registered in `SaveRegistry`. Load = re-init engine with seed → restore
snapshots → replay nothing (state is snapshotted, not event-sourced, except chunk deltas
which are journaled per chunk).

## 12. Multiplayer readiness

Deterministic lockstep-friendly core: all simulation state advances via
`engine.tick()` from (seed, prior state, ordered player commands). Player actions are
**commands** placed on the input phase queue, so a server can order them and clients
can replay. Networking transport is out of scope here, but nothing in the simulation
reads wall-clock time, unordered maps iteration, or floating-point-hostile operations
(we use integer tile coords and quantized economic values where drift would matter).

## 13. Testing strategy

- Unit tests per module (generation properties, price convergence, memory decay...).
- **Determinism tests**: same seed twice → identical chronicle hash; different seeds →
  different worlds.
- Integration tests: N-day headless runs asserting cross-module causality (e.g. kill
  livestock → food price rises → shortage event → quest generated).
