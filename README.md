# Infinite Survival

An open-world survival game where **every playthrough is completely unique** — and where
the world does not revolve around you.

Infinite Survival is a deterministic, headless **living-world simulation engine**: an
effectively infinite procedural world whose civilizations rise and fall, whose economies
shift with every lost caravan, and whose quests are generated from things that *actually
happened* — never from templates spun in a vacuum. Instead of scattered villages, the
world is anchored by **massive procedural cities**: living settlements with districts,
markets, walls, politics, plagues, and tens of thousands of simulated citizens.

```
npm install
npm test          # full unit + integration suite
npm run demo      # generate a world, simulate 30 days, print its chronicle
node dist/demo/run.js --seed 91 --days 60 --chronicle
```

Every run of the demo prints a world that never existed before and will never exist
again — unless you reuse the seed, in which case it is reproduced *exactly*, down to the
last wolf.

## What the simulation does

- **Infinite deterministic worlds** — continents, mountain belts, rivers traced from
  springs to the sea, biomes from a climate model, cave systems, ruins, dungeons and
  temples: all pure functions of one 64-bit seed, generated lazily chunk by chunk.
  Nothing is stored unless it changed.
- **Procedural living cities** — sited where water, farmland, ore and harbors actually
  are; specialized (trade capitals, mining cities, religious centers, military
  strongholds, ports…); laid out district by district; growing, shrinking, celebrating
  festivals, suffering famines and plagues, and collapsing into ruins that later
  generations will delve.
- **A world that runs without you** — kingdoms form from city clusters, declare wars
  over border friction and greedy leaders, fight battles, besiege cities, sign peaces,
  discover technologies, and collapse. Every world begins with ~200 years of generated
  pre-history you can uncover.
- **Unique NPCs with real memory** — every notable citizen has a name, personality,
  occupation, family, goals, fears — and an episodic memory. They remember crimes,
  gifts, rescues, and broken promises; they gossip, so *other* people remember too,
  imperfectly. Disposition toward you is computed from what they know of you.
- **A dynamic economy** — per-city markets with supply, demand and moving prices; trade
  routes that open where price spreads justify the danger; caravans that physically
  cross the map and can be lost to bandits, beasts or storms — rippling prices and
  spawning investigations.
- **A dynamic ecosystem** — regional wildlife populations with logistic growth,
  predator/prey coupling, seasonal breeding and migration. Overhunt the deer and the
  wolves will start taking the town's sheep — and the town will post a bounty.
- **Emergent quests only** — the quest system is a rule engine over the world chronicle.
  A famine, a lost caravan, a plague, a wolf problem, a war, a discovered ruin: each
  becomes a quest naming the real city, the real species, the real prices. If the world
  is quiet, there are no quests, because nothing needs doing.
- **Deep survival** — hunger, thirst, temperature vs. weather and clothing, fatigue,
  disease with incubation and stages, bleeding, broken bones; foraging, hunting,
  fishing, mining, cooking, smithing, alchemy; use-based skills with no classes.
- **Building that matters** — place real structures; cluster homes, a well and a farm
  and the simulation registers a settlement; NPCs migrate in, merchants open stalls, a
  market appears, guards patrol — your camp becomes a city the world treats as real.
- **Squad combat AI** — encounters with focus-fire, flanking bonuses, morale and
  retreat; wolves circle, guards hold lines, the badly wounded run.

## Architecture (short version)

Production-shaped, headless, data-oriented:

- **ECS** — all state in component stores; systems are stateless functions over queries.
- **Event-driven** — modules never call each other; they share components, typed events,
  and read-only service views. Significant events land in the **Chronicle**: a permanent
  causal history (`famine ← wolves raided the flocks ← deer population collapsed ←
  overhunting`) that powers quests, NPC memory, and storytelling.
- **Deterministic** — one seed, zero `Math.random`, reproducible worlds, delta-only
  saves, lockstep-multiplayer-ready command queue.
- **Simulation LOD** — regions near players run concrete agents; the rest of the planet
  runs statistically (population curves, market clearing, war math), so the whole world
  evolves at scale. Aggregates expand deterministically into agents when you approach.

Full design contract: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

```
src/core       deterministic foundation: rng, noise, ecs, events, time, contracts
src/engine.ts  phase-ordered tick loop, RNG streams, save/restore
src/world      terrain, climate, rivers, caves, structures, weather, LOD
src/city       city siting, layout, districts, growth, plagues, collapse
src/npc        identity, memory, gossip, relationships, migration
src/economy    markets, prices, trade routes, caravans
src/ecosystem  species, populations, predation, migration, livestock raids
src/faction    kingdoms, diplomacy, wars, sieges, rebellions, technology
src/survival   the player: vitals, disease, items, crafting, skills
src/building   construction → settlements → real cities
src/combat     encounters, focus fire, flanking, morale
src/quest      emergent quests from chronicle events
src/demo       headless world demo (npm run demo)
```

## Rendering & multiplayer

This repository is the simulation core. It is intentionally headless: a renderer (voxel
or otherwise) is a *client* that samples the same deterministic generators
(`elevationAt`, `biomeAt`, city layouts, `sampleCaveDensity`) and subscribes to the
event bus. Player input is a command queue, so a server can order commands from many
players and every client replays the identical world — the multiplayer path is lockstep
by construction.
