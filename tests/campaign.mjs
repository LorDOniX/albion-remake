import assert from 'node:assert/strict';

const DIRECTIONS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const REACH = Array.from({ length: 49 }, (_, i) => [i % 7 - 3, Math.floor(i / 7) - 3]);
const textOf = node => node.spans.map(span => span.text).join('');

/**
 * Plays the original campaign headlessly over the compiled modules.
 * `answers` maps an NPC id to the dialogue choices (`answer:N`, `topic:word`, `item:id`) taken in order;
 * `confirm` decides yes/no requesters by text id.
 */
export function createCampaign(modules, game, options = {}) {
  const { source, events, map, npcs, party, tiles, movement, converse, runScript, readPicture, places } = modules;
  const { answers = {}, confirm = () => true, encounter, trade } = options;
  const vm = new events.MapEventState(game.events);
  const chapters = [], scripts = [], lines = [], pictures = [], diagnostics = [], talks = [];
  const pending = Object.fromEntries(Object.entries(answers).map(([id, list]) => [id, [...list]]));
  let world, position;
  let ended = false;
  let departing = true;
  const arrived = new Map();
  // Free 3D movement of NPCs (chasing monsters, roaming robots) runs on the game's own NpcClock.
  let clock = new npcs.NpcClock(() => game.events), clockTime = 0;
  const advance = ms => {
    for (let left = ms; left > 0; left -= 100) clock.tick(clockTime += Math.min(100, left), false);
  };
  // Relative paths start when the NPC is switched on, in both kinds of map.
  const usesClock = actor => actor.movement === npcs.REL_PATH_MOVEMENT || (world.kind === '3d'
    && [npcs.RANDOM_MOVEMENT, npcs.CHASING_MOVEMENT].includes(actor.movement));
  const movingNpcs = () => world.kind === '3d' || world.map.npcs.some(usesClock);
  // Numbers typed into keypads, in order.
  const codes = [];
  const key = (mapId, slot) => `${mapId}:${slot}`;
  const refresh = id => map.loadWorld(source, id,
    [...game.permanentChanges.values(), ...game.temporaryChanges.values()], game.party.map(member => member.spriteId));
  const place = at => {
    position = at;
    game.location = { mapId: world.map.id, x: at.x - .5, z: at.y - .5, yaw: at.yaw, pitch: 0 };
  };
  const conscious = (id, awake) => game.party.some(actor => actor.id === id && (!awake || !(actor.stats.conditions & 0x231)));
  /** A merchant place: `trade` buys and sells through the original price rules. Other places run PLACES.C rules,
   *  choosing the first offered member or item, the largest amount and accepting the price. */
  const visitPlace = async (service, texts = []) => {
    if (service.type !== 'merchant') {
      if (!places) return false;
      return places.runPlace(source, game, service, {
        text: async (id, fallback, subject) => (await source.systemText(id).catch(() => undefined) ?? fallback)
          .replace(/\{SUBJ\}\{NAME\}/g, subject ?? '').replace(/\{LEAD\}\{NAME\}/g, game.party[0]?.name ?? ''),
        block: index => texts[index],
        async say(text) { lines.push(text); },
        async choose(_title, choices) { return choices[0]?.value; },
        async amount(_text, max) { return max; },
        async confirm() { return true; },
      });
    }
    if (!trade) return false;
    const { stock: shop, price: rate } = service;
    await trade({
      shop, rate,
      sell: (item, count = 1) => party.sell(source, game, shop, rate, { item, count }),
      buy: (slot, count = 1) => party.buy(source, game, shop, rate, slot, count),
      stock: () => party.merchantStock(source, game, shop),
    });
    return true;
  };

  async function talkTo(id) {
    talks.push(id);
    const queue = pending[id] ?? [];
    await converse(source, await npcs.readNpcCharacter(source, id, game.events), game.events, {
      async present(text, choices) {
        lines.push(textOf(text));
        options.trace?.(id, textOf(text), choices);
        const next = queue[0];
        if (!next) return '';
        if (next.startsWith('topic:')) return 'default:0';
        if (next.startsWith('item:')) return 'default:1';
        queue.shift();
        assert.ok(choices.some(choice => choice.value === next), `${id}: ${next} not in ${JSON.stringify(choices)}`);
        return next;
      },
      async topics(words) {
        const word = queue.shift().slice(6);
        const choice = words.find(entry => entry.label.toLowerCase() === word.toLowerCase());
        assert.ok(choice, `${id}: unknown topic ${word} in ${words.map(entry => entry.label).join(', ')}`);
        return choice.value;
      },
      async items(items) {
        const item = queue.shift().slice(5);
        assert.ok(items.some(entry => entry.value === item), `${id}: item ${item} not carried`);
        return item;
      },
      recruit: member => party.recruit(source, game, member),
      hasMember: conscious,
      resources: resource => party.partyTotal(game, resource),
      alterResource: (resource, delta) => party.alterResources(game, resource, delta),
      activeMember: member => game.party[0]?.id === member,
      mapId: () => world.map.id,
      async confirm() { return true; },
      changeCharacter: data => party.applyCharacterChange(source, game, data),
      dismiss: (member, mode, returnSlot) => party.dismissMember(source, game, member, mode, returnSlot),
      diagnostic: message => diagnostics.push(message),
      async script(script) { await effects(world.map).script(script, position); },
      encounter: (group, background) => effects(world.map).encounter(group, background),
      place: (service, texts) => visitPlace(service, texts),
      async changeIcon(data) {
        const signed = byte => byte << 24 >> 24, raw = data[6] | data[7] << 8;
        await effects(world.map).change([{
          mapId: (data[8] | data[9] << 8) || world.map.id,
          x: data[3] & 1 ? position.x + signed(data[1]) : data[1],
          y: data[3] & 1 ? position.y + signed(data[2]) : data[2],
          kind: data[4], value: data[4] === 7 ? world.map.events.chains[raw] ?? 0xffff : raw,
          temporary: Boolean(data[3] & 2), ...(data[4] === 8 || data[4] === 9 ? { layers: data[5] } : {}),
        }]);
      },
      async exit(data) {
        const destination = events.readExit(data, world.map.id, position);
        await enter(destination.mapId, destination.position);
      },
    }, { leader: person(game.party[0]), self: person(game.party.find(member => member.id === 1)) });
    return { mapId: world.map.id, position };
  }
  const person = member => member && { name: member.name, sex: member.stats?.sex, race: member.stats?.race, profession: member.stats?.profession };

  const effects = current => ({
    async text(id, _speaker, _npc, raw) { lines.push(raw ?? events.readMapText(await source.mapText(current.id), id)); },
    place: service => visitPlace(service),
    async confirm(id) { return id === 168 ? departing : confirm(id); },
    async ending() { ended = true; },
    async number() { return codes.shift(); },
    signal: id => events.readDefaultSignal(source, id),
    random: options.random,
    diagnostic(message) { diagnostics.push(message); },
    recruit: id => party.recruit(source, game, id),
    dismiss: (member, mode, returnSlot) => party.dismissMember(source, game, member, mode, returnSlot),
    hasMember: conscious,
    activeMember: id => game.party[0]?.id === id,
    activeId: () => game.party[0]?.id,
    resource: (resource, delta) => delta === undefined || party.alterResources(game, resource, delta)
      ? party.partyTotal(game, resource) : undefined,
    changeCharacter: data => party.applyCharacterChange(source, game, data),
    is2D: () => world.kind === '2d',
    npcPose(slot) {
      const actor = current.npcs.find(candidate => candidate.slot === slot);
      return actor && npcPose(actor);
    },
    async encounter(group, background) {
      assert.ok(encounter, `Unexpected encounter ${group} on map ${current.id}`);
      return encounter(group, background);
    },
    async change(edits) {
      for (const change of await map.expandMapChanges(source, edits)) {
        const changes = change.temporary ? game.temporaryChanges : game.permanentChanges;
        changes.set(`${change.mapId}:${change.x}:${change.y}:${change.kind}`, change);
      }
      world = await refresh(current.id);
    },
    async script(id, at) {
      scripts.push(id);
      const text = events.readStringTable(await source.mapText(current.id));
      return runScript(id, await source.entry('SCRIPT', id), { mapId: current.id, position: at }, {
        async show(frame, next, speech) {
          place(next);
          if (frame.picture && !pictures.length) pictures.push(readPicture(await source.entry('PICTURE', frame.picture)));
          for (const entry of speech) {
            assert.notEqual(text[entry.text], undefined);
            if (entry.who === 'npc') assert.ok((await npcs.readNpcCharacter(source, entry.speaker)).name);
            lines.push(events.formatText(text[entry.text]));
          }
        },
        npc(slot) {
          const actor = current.npcs.find(candidate => candidate.slot === slot);
          return game.events.npcPoses?.get(key(current.id, slot)) ?? (actor && npcs.npcPosition(actor, game.events.hour, 0));
        },
        positionNpc(slot, at) {
          if (at) (game.events.npcPoses ??= new Map()).set(key(current.id, slot), at);
          else game.events.npcPoses?.delete(key(current.id, slot));
        },
        visibleNpc(slot, enabled) {
          const set = game.events.disabledNpcs ??= new Set();
          if (enabled) set.delete(key(current.id, slot)); else set.add(key(current.id, slot));
        },
        quest(bit, enabled) { events.changeBit(game.events.switches, bit, enabled ? 1 : 0); },
        awaken(member) {
          const stats = game.party.find(actor => actor.id === member)?.stats;
          if (stats && !stats.health.value) { stats.health.value = 1; stats.conditions &= ~1; }
        },
        async chain(chain, at) {
          const active = world.map;
          if (!game.events.disabledChains.has(key(active.id, chain))) {
            await vm.run(active, active.events.chains[chain], at, effects(active), { x: 0, y: 0, trigger: events.SCRIPT_TRIGGER });
          }
          return { mapId: world.map.id, position };
        },
        sound() {},
      });
    },
    dialogue: talkTo,
    exit: enter,
    async unlock(id, inventory) {
      if (inventory.has(id)) return source.item(id);
    },
    async chest(id, looted) { return looted ? undefined : source.loot(id); },
    pickup: (loot, progress) => party.canTake(source, game, loot, progress),
    visible: () => party.partyCanSee(source, game, current.flags),
    trap: async data => (await party.springTrap(source, game, data, options.random)).success,
    /** A player opens a lock with its key, or else breaks it with a lockpick when the lock allows it. */
    async lock({ percentage, key, opened }) {
      // DOOR.C shows a door's opening text over the lock screen, so the lock reports it.
      const open = async outcome => {
        if (opened !== undefined) lines.push(events.readMapText(await source.mapText(current.id), opened));
        return outcome;
      };
      const carried = id => (game.events.inventory.get(id) ?? 0) > 0;
      if (key && carried(key)) {
        if ((await source.item(key)).consumed) party.setPackCount(game.events, key, game.events.inventory.get(key) - 1);
        return open('unlocked');
      }
      if (percentage >= 100) return;
      for (const [id, count] of game.events.inventory) {
        if (count > 0 && (await source.item(id)).type === 21) {
          party.setPackCount(game.events, id, count - 1);
          return open('picked');
        }
      }
    },
    sound() {},
  });

  async function act(x, y, trigger, item) {
    const current = world.map;
    // MAP_PUM.C: touching, taking or using an item runs an NPC's own chain on the tile before the map's.
    const person = [events.MANIPULATE, events.TAKE, events.USE_ITEM].includes(trigger) ? npcAt(x, y) : undefined;
    const own = person && person.type !== 2 ? vm.npcStart(current, person, trigger) : undefined;
    if (own !== undefined) {
      await vm.run(current, own, position, effects(current), { x, y, trigger, item, npc: person.slot });
      return;
    }
    const start = vm.find(current, x, y, trigger);
    if (start !== undefined) await vm.run(current, start, position, effects(current), { x, y, trigger, item });
  }
  const npcPose = actor => {
    const actorKey = key(world.map.id, actor.slot);
    if (game.events.disabledNpcs?.has(actorKey)) return;
    if (usesClock(actor)) {
      const at = clock.position(world.map.id, actor);
      return at && { x: Math.round(at.x), y: Math.round(at.y), yaw: at.yaw };
    }
    return game.events.npcPoses?.get(actorKey) ?? npcs.npcPosition(actor, game.events.hour, 0);
  };
  const npcAt = (x, y) => world.map.npcs.find(actor => {
    const at = npcPose(actor);
    return at?.x === x && at?.y === y;
  });
  async function enter(id, at, restored = false) {
    if (!restored && world?.map.id !== id) game.temporaryChanges.clear();
    world = await refresh(id);
    chapters.push(id);
    place(at);
    clock = new npcs.NpcClock(() => game.events);
    clock.tick(clockTime, false);
    if (world.kind === '3d') {
      clock.motion3D = {
        squareSize: world.lab.squareSize,
        canStand: (x, y, travelMode) => map.canStand(world, x - 0.5, y - 0.5, 0.16, travelMode),
        sees: (x, y) => map.visionClear(world, x, y, position.x, position.y),
        party: () => ({ x: position.x, y: position.y }),
      };
    }
    if (!restored) {
      const current = world.map;
      await vm.globals(current, events.MAP_INIT, () => position, effects(current), () => world.map.id === id);
      if (world.map.id === id) await stepEvents();
    }
  }
  // Big guys (2D_MAP.C Big_guy_list) stand on the leader's square and the one to the right.
  const big = () => world.kind === '2d' && movement.bigGuy(world);
  /** MAP.C Execute_normal_map_events: the square stepped on, then for a big guy who stayed there the one to the right. */
  async function stepEvents() {
    const { x, y } = position, current = world.map;
    await act(x, y, events.STEP);
    if (big() && world.map.id === current.id && position.x === x && position.y === y) await act(x + 1, y, events.STEP);
  }
  /** Whether the party at x,y may touch, use an item on or take from tx,ty, as the original map selection allows. */
  const inReach = (x, y, tx, ty) => {
    const dx = tx - x, dy = ty - y;
    // 2D_MAP.C Select_M2_ModInit: two columns either side and a row above and below the leader's figure.
    if (world.kind === '2d') return big() ? dx >= -2 && dx <= 3 && dy >= -3 && dy <= 1 : Math.abs(dx) <= 2 && dy >= -2 && dy <= 1;
    // 3D_MAP.C: whole squares of distance times the square size, at most MAX_MANIPULATE_DISTANCE (3 × 512).
    if (Math.floor(Math.hypot(dx, dy)) * world.lab.squareSize > 3 * 512) return false;
    // Check_line_to_selected_map_square: no wall that blocks vision between the square and the party.
    const blocksVision = (cx, cy) => {
      // Get_location_status: the wall's status where there is a wall, otherwise the floor's.
      const tile = ((cy - 1) * world.map.width + cx - 1) * 3, contents = world.map.cells[tile];
      const status = contents >= map.FIRST_WALL ? world.lab.walls[contents - map.FIRST_WALL]?.flags
        : world.lab.floors[world.map.cells[tile + 1] - 1]?.flags;
      return Boolean((status ?? 0) & 4);
    };
    const ax = Math.abs(dx), ay = Math.abs(dy), sx = -Math.sign(dx), sy = -Math.sign(dy);
    let cx = tx, cy = ty, rest = Math.floor(Math.max(ax, ay) / 2);
    for (let i = 0; i < Math.max(ax, ay) - 1; i++) {
      if (ax > ay) {
        rest += ay;
        if (rest > ax) { rest -= ax; cy += sy; }
        cx += sx;
      } else {
        rest += ax;
        if (rest > ay) { rest -= ay; cx += sx; }
        cy += sy;
      }
      if (blocksVision(cx, cy)) return false;
    }
    return true;
  };
  const passable = (x, y, d) => {
    const [dx, dy] = DIRECTIONS[d];
    if (world.kind === '2d') {
      // 2D_COLL.C: a straight step of a party already facing that way, without sliding or sitting down.
      const moved = movement.tryMove2D(world, { x, y, view: d, state: 0 }, d * 2, () => false);
      return moved.success && moved.dx === dx && moved.dy === dy && moved.state === 0;
    }
    return map.canStand(world, x + dx / 2 - .5, y + dy / 2 - .5, .16) && map.canStand(world, x + dx - .5, y + dy - .5, .16);
  };
  /** A closed door: a blocked tile whose MANIPULATE chain only changes icons, as a player opens it with the R key. */
  const door = (x, y, depth = 0) => {
    if (depth > 2) return false;
    const { blocks } = world.map.events, seen = new Set();
    const signed = byte => byte > 127 ? byte - 256 : byte;
    const pending = [vm.find(world.map, x, y, events.MANIPULATE)];
    let icons = false;
    while (pending.length) {
      const index = pending.pop();
      if (index === undefined || index === 0xffff || seen.has(index) || !blocks[index]) continue;
      seen.add(index);
      const { data, next } = blocks[index];
      // Offset events hand the action to the door's centre tile.
      if (data[0] === 25) return door(x + signed(data[1]), y + signed(data[2]), depth + 1);
      // Switches and levers also change icons, but they test or set flags as well; locked doors (2) are fine.
      if (!([2, 9, 4, 17, 23].includes(data[0]) || (data[0] === 12 && (data[1] === 20 || data[1] === 9)))) return false;
      icons ||= data[0] === 9;
      pending.push(next);
      if (data[0] === 12) pending.push(data[8] | data[9] << 8);
    }
    return icons;
  };
  /** The squares in front of the party's figure: for a big guy east of the right foot, or ahead of both feet. */
  const ahead = (x, y, d) => {
    const [dx, dy] = DIRECTIONS[d];
    if (!big()) return [[x + dx, y + dy]];
    return dx ? [[x + (dx > 0 ? 2 : -1), y]] : [[x, y + dy], [x + 1, y + dy]];
  };
  async function walk(route) {
    for (const letter of route) {
      const d = 'wdsa'.indexOf(letter), [dx, dy] = DIRECTIONS[d];
      const { x, y } = position;
      const shut = passable(x, y, d) ? undefined : ahead(x, y, d).find(at => door(...at));
      if (shut) {
        place({ ...position, yaw: -d * Math.PI / 2 });
        await act(...shut, events.MANIPULATE);
      }
      assert.ok(passable(x, y, d), `Blocked at ${world.map.id}:${x},${y} towards ${letter}`);
      if (stepCost(x + dx, y + dy) >= 400) await defuse(x + dx, y + dy);
      if (big() && stepCost(x + dx + 1, y + dy) >= 400) await defuse(x + dx + 1, y + dy);
      const current = world.map;
      place({ x: x + dx, y: y + dy, yaw: -d * Math.PI / 2 });
      await stepEvents();
      if (world.map.id !== current.id) continue;
      // A step takes as long as in the game: 166 * 60 / 4096 ≈ 2.43 tiles a second in 3D; in 2D four frames for a big
      // guy (200 ms), eight for a small one (400 ms, scene2d.ts moveMs).
      await pass(current, world.kind === '3d' ? 1000 / (166 * 60 / 4096) : big() ? 200 : 400);
      if (world.map.id !== current.id) continue;
      await npcSteps(current);
      if (world.map.id === current.id) await meetMonsters();
    }
  }
  let sinceStep = 0;
  const currentStepMs = () => party.stepMs(world.kind, world.kind === '2d' ? big() : true);
  /** Game time running while the party walks, like the clock in main.ts: every stepMs a clock step runs the map's
   *  every-step chains (GAMETIME.C Next_step) and every hour its every-hour chains; free 3D NPCs move meanwhile. */
  async function pass(current, ms) {
    const step = currentStepMs();
    clock.stepMs = step;
    if (movingNpcs()) advance(ms);
    for (sinceStep += ms; sinceStep >= step && world.map.id === current.id; sinceStep -= step) {
      const hours = party.advanceTime(game, 1);
      // GAMETIME.C Next_step: Next_hour first (lights, poison, tiredness), then the every-step chains.
      if (hours) await party.nextHour(source, game, { spaceship: Boolean(current.flags & 16) });
      await vm.globals(current, events.EVERY_STEP, () => position, effects(current), () => world.map.id === current.id);
      // GAMETIME.C Next_step: the square the party stands on runs its events again (Execute_normal_map_events).
      if (world.map.id === current.id) await stepEvents();
      if (hours && world.map.id === current.id) {
        await vm.globals(current, events.EVERY_HOUR, () => position, effects(current), () => world.map.id === current.id);
      }
    }
  }
  /** Like NpcClock.arrivals and main.ts npcStep: NPCs reaching a new square trigger its NPC_STEP chain (if they can) and,
   *  on the party's square, their own chain. */
  async function npcSteps(current) {
    const step = currentStepMs();
    for (const actor of current.npcs) {
      if (world.map.id !== current.id) return;
      const actorKey = key(current.id, actor.slot);
      if (game.events.disabledNpcs?.has(actorKey)) continue;
      // Path NPCs take one waypoint per clock step (400/800 ms in 2D, 2666.7 ms in 3D).
      const at = usesClock(actor) ? npcPose(actor) : game.events.npcPoses?.get(actorKey)
        ?? npcs.npcPosition(actor, game.events.hour, (game.events.clockStep ?? 0) * step, undefined, step);
      if (!at || arrived.get(actorKey) === `${at.x},${at.y}`) continue;
      arrived.set(actorKey, `${at.x},${at.y}`);
      const start = actor.activates ? vm.find(current, at.x, at.y, events.NPC_STEP) : undefined;
      if (start !== undefined) {
        await vm.run(current, start, position, effects(current), { x: at.x, y: at.y, trigger: events.NPC_STEP, npc: actor.slot });
      }
      // NPCS.C Check_for_NPC_reaction: an NPC stepping onto the party's square runs its own chain.
      const own = actor.type !== 2 && world.map.id === current.id && at.x === position.x && at.y === position.y
        && !game.events.disabledNpcs?.has(actorKey) ? vm.npcStart(current, actor, events.STEP) : undefined;
      if (own !== undefined) {
        await vm.run(current, own, position, effects(current), { x: at.x, y: at.y, trigger: events.STEP, npc: actor.slot });
      }
    }
  }
  let retreating = 0;
  /** Like the game: in 3D a monster within one and a half squares attacks (NpcClock.contacts), in 2D one on or next
   *  to the party's tile (playerStep in main.ts). */
  async function meetMonsters() {
    if (retreating) { retreating--; return; }
    let monster;
    if (world.kind === '3d') clock.contacts(world.map, npc => Boolean(monster = npc));
    else monster = monsterNear(position.x, position.y);
    if (!monster || !encounter) return;
    const result = await encounter(monster.id, 0, { map: world.map.id, slot: monster.slot });
    clock.holdMonsters(npcs.MONSTER_DELAY_STEPS * currentStepMs());
    if (result === 'retreat') retreating = 4;
  }
  const monsterNear = (x, y) => world.map.npcs.find(actor => {
    if (actor.type !== 2) return false;
    const at = npcPose(actor);
    if (!at) return false;
    if (at.x === x && at.y === y) return true;
    const d = DIRECTIONS.findIndex(([dx, dy]) => at.x === x + dx && at.y === y + dy);
    return d >= 0 && passable(x, y, d);
  });
  /** Blocks of a chain, following both branches of queries. */
  const chainBlocks = start => {
    const { blocks } = world.map.events, pending = [start], seen = new Set(), found = [];
    while (pending.length) {
      const index = pending.pop();
      if (index === undefined || index === 0xffff || seen.has(index) || !blocks[index]) continue;
      seen.add(index);
      const { data, next } = blocks[index];
      found.push(data);
      pending.push(next);
      if (data[0] === 12) pending.push(data[8] | data[9] << 8);
    }
    return found;
  };
  /** Item a chain asks for (QUERY used item) that the party carries. */
  const askedItem = start => chainBlocks(start)
    .map(data => data[0] === 12 && data[1] === 7 ? data[6] | data[7] << 8 : undefined)
    .find(item => item !== undefined && (game.events.inventory.get(item) ?? 0) > 0);
  /** Before stepping onto an armed trap a player uses what disarms it: meat for jaws, water for fire, staffs for fields. */
  async function defuse(x, y, depth = 0) {
    const step = vm.find(world.map, x, y, events.STEP);
    const offset = step === undefined ? undefined : world.map.events.blocks[step]?.data;
    if (offset?.[0] === 25 && depth < 2) return defuse(x + (offset[1] << 24 >> 24), y + (offset[2] << 24 >> 24), depth + 1);
    const start = vm.find(world.map, x, y, events.USE_ITEM);
    const item = start === undefined ? undefined : askedItem(start);
    if (item !== undefined) await act(x, y, events.USE_ITEM, item);
  }
  /** Walking cost of a tile: event tiles cost extra, exits to other maps more and armed traps (flames, jaws, fields) most. */
  const stepCost = (x, y, depth = 0) => {
    const start = vm.find(world.map, x, y, events.STEP);
    if (start === undefined) return 1;
    // Follow the chain as a step would: switch and trigger-mode queries take their current branch.
    const { blocks } = world.map.events, pending = [start], seen = new Set();
    while (pending.length) {
      const index = pending.pop();
      if (index === 0xffff || seen.has(index) || !blocks[index]) continue;
      seen.add(index);
      const { data, next } = blocks[index];
      if (data[0] === 6) return 400;
      // An exit to another map ends the walk, so routes only pass through it when it is the goal.
      if (data[0] === 1 && (data[6] | data[7] << 8) !== world.map.id) return 300;
      // Offsets hand the step to another tile, such as the centre of a wide jaw.
      if (data[0] === 25 && depth < 2 && stepCost(x + (data[1] << 24 >> 24), y + (data[2] << 24 >> 24), depth + 1) >= 400) return 400;
      if (data[0] !== 12) pending.push(next);
      else if (data[1] === 0) pending.push(game.events.switches.has(data[6] | data[7] << 8) ? next : data[8] | data[9] << 8);
      else if (data[1] === 20) pending.push(data[6] === 0 ? next : data[8] | data[9] << 8);
      else pending.push(next, data[8] | data[9] << 8);
    }
    return 25;
  };
  /** Shortest route of `wdsa` letters to any of the goal tiles, or undefined; `seen` collects the explored tiles. */
  function route(goals, seen = new Map(), avoidTraps = false) {
    const targets = new Set(goals.map(([x, y]) => `${x},${y}`));
    const start = `${position.x},${position.y}`;
    seen.clear();
    seen.set(start, undefined);
    // Dial's algorithm: stepping on another event tile (plates, traps, exits) costs extra, so detours avoid them.
    const prowled = new Set();
    for (const actor of world.map.npcs) {
      const at = actor.type === 2 && npcPose(actor);
      if (at) for (const [dx, dy] of [[0, 0], ...DIRECTIONS]) prowled.add(`${at.x + dx},${at.y + dy}`);
    }
    const buckets = [[[position.x, position.y]]], cost = new Map([[start, 0]]);
    for (let c = 0; c < buckets.length; c++) {
      for (const [x, y] of buckets[c] ?? []) {
        if (cost.get(`${x},${y}`) !== c) continue;
        if (targets.has(`${x},${y}`)) {
          let path = '', at = `${x},${y}`;
          while (seen.get(at)) { const [from, letter] = seen.get(at); path = letter + path; at = from; }
          return path;
        }
        for (let d = 0; d < 4; d++) {
          const [dx, dy] = DIRECTIONS[d], nx = x + dx, ny = y + dy, next = `${nx},${ny}`;
          if (nx < 1 || ny < 1 || nx > world.map.width || ny > world.map.height) continue;
          // Like the scenes, only 2D maps treat NPCs as obstacles; wandering ones (NPCS.C random movement) step aside.
          const blocker = world.kind === '2d' && npcAt(nx + (big() && dx > 0 ? 1 : 0), ny);
          if (!passable(x, y, d) || (blocker && blocker.movement !== npcs.RANDOM_MOVEMENT)) continue;
          const danger = Math.max(stepCost(nx, ny), big() ? stepCost(nx + 1, ny) : 0);
          const step = c + (targets.has(next) ? 1 : danger + (prowled.has(next) ? 200 : 0));
          if (avoidTraps && step - c >= 400) continue;
          if (step >= (cost.get(next) ?? Infinity)) continue;
          cost.set(next, step);
          seen.set(next, [`${x},${y}`, 'wdsa'[d]]);
          (buckets[step] ??= []).push([nx, ny]);
        }
      }
    }
  }
  async function travel(x, y) {
    await reach([[x, y]], `No route on map ${world.map.id} from ${position.x},${position.y} to ${x},${y}`);
  }
  /** Walks to a goal; when walls cut it off, opens the reachable closed door nearest to the goal and tries again. */
  async function reach(goals, failure) {
    const mapId = world.map.id, tried = new Set(), seen = new Map();
    for (let attempt = 0; attempt < 20; attempt++) {
      const path = route(goals, seen);
      if (path !== undefined) {
        let blocked = false;
        for (const letter of path) {
          if (world.map.id !== mapId) return;
          // A step event may move walls (rising blades, closing doors): plan again from here.
          if (!passable(position.x, position.y, 'wdsa'.indexOf(letter))) {
            blocked = true;
            break;
          }
          await walk(letter);
        }
        if (!blocked) return;
        continue;
      }
      const distance = ([x, y]) => Math.min(...goals.map(([gx, gy]) => Math.abs(gx - x) + Math.abs(gy - y)));
      const doors = [...seen.keys()].flatMap(key => {
        const [x, y] = key.split(',').map(Number);
        return DIRECTIONS.flatMap((_, d) => ahead(x, y, d).map(at => ({ from: key, d, at })))
          .filter(({ at, d }) => !tried.has(`${at}`) && !passable(x, y, d) && door(...at));
      }).sort((a, b) => distance(a.at) - distance(b.at));
      assert.ok(doors.length, failure);
      const [{ from, d, at }] = doors;
      tried.add(`${at}`);
      const [fx, fy] = from.split(',').map(Number);
      await reach([[fx, fy]], failure);
      if (world.map.id !== mapId) return;
      place({ ...position, yaw: -d * Math.PI / 2 });
      await act(...at, events.MANIPULATE);
    }
    assert.fail(failure);
  }
  async function talk(x, y) {
    const person = npcAt(x, y);
    assert.ok(person, `No NPC at ${world.map.id}:${x},${y}`);
    const current = world.map;
    const start = vm.npcStart(current, person, events.SPEAK);
    if (start !== undefined) await vm.run(current, start, position, effects(current), { x, y, trigger: events.SPEAK });
    // Like main.ts interact: a simple person only says the map text with its id.
    else if (person.simple) lines.push(events.readMapText(await source.mapText(current.id), person.id));
    else await talkTo(person.id);
  }

  return {
    get world() { return world; }, get position() { return position; },
    get ended() { return ended; },
    chapters, scripts, lines, pictures, diagnostics, talks, pending, codes, enter, act, walk, travel, talk, route, npcPose,
    /** Uses an item from the inventory: its chain in the item event set runs on this map. */
    async useItem(item) {
      const data = await source.item(item);
      const set = await events.readItemUse(source, item, data.type);
      assert.ok(set, `Item ${item} has no use event`);
      await vm.run(world.map, set.start, position, effects(world.map), { x: position.x, y: position.y, trigger: 0 }, set);
      // INVITEMS.C Do_use_item: a consumable is destroyed after the chain.
      const left = game.events.inventory.get(item) ?? 0;
      if (data.consumed && left) party.setPackCount(game.events, item, left - 1);
    },
    /** Walks up to the monster in this NPC slot, which starts its encounter. */
    async hunt(slot) {
      const monster = world.map.npcs.find(actor => actor.slot === slot && actor.type === 2);
      assert.ok(monster && npcPose(monster), `No monster in slot ${slot} on map ${world.map.id}`);
      for (let attempt = 0; attempt < 8; attempt++) {
        const at = npcPose(monster);
        if (!at) return;
        await reach(DIRECTIONS.map(([dx, dy]) => [at.x + dx, at.y + dy]), `Cannot reach monster ${slot} on map ${world.map.id}`);
        if (world.kind !== '3d') return;
        // In 3D a monster attacks within one and a half squares; give it a moment to close in (and any post-fight hold).
        for (let wait = 0; wait < 40 && npcPose(monster); wait++) await this.idle(400);
        if (!npcPose(monster)) return;
      }
    },
    /** Walks next to the NPC with this character id and speaks to it, waiting an hour when other people block the way. */
    async meet(id) {
      for (let hour = 0; ; hour++) {
        const person = world.map.npcs.find(actor => actor.id === id && npcPose(actor));
        assert.ok(person, `NPC ${id} not on map ${world.map.id}`);
        const at = npcPose(person);
        // Where the party stands k squares from the person; a big guy's right foot may be the square beside it.
        const besides = k => DIRECTIONS.flatMap(([dx, dy]) => !big() ? [[at.x + dx * k, at.y + dy * k]]
          : dx ? [[at.x + (dx < 0 ? -k - 1 : k), at.y]] : [[at.x, at.y + dy * k], [at.x - 1, at.y + dy * k]]);
        const near = besides(1);
        if (near.some(([x, y]) => x === position.x && y === position.y)) return talk(at.x, at.y);
        // Like the 2D map selection, speaking reaches up to three tiles across a shop counter.
        const across = world.kind === '2d' ? [2, 3].flatMap(besides) : [];
        const goals = route(near) !== undefined || !across.length ? near : across;
        if (route(goals) === undefined && hour < 12) {
          await this.wait(1);
          continue;
        }
        await reach(goals, `Cannot reach NPC ${id} at ${world.map.id}:${at.x},${at.y}`);
        const there = npcPose(person);
        return talk(there.x, there.y);
      }
    },
    /**
     * Plays a puzzle area like a player probing it: until the goal tile is reachable, it steps on unvisited plates
     * and presses, takes or uses (with a carried item the event asks for) the mechanism nearest to the goal.
     * Returns the actions taken.
     */
    async solve(gx, gy, { limit = 80, until } = {}) {
      const mapId = world.map.id, tried = new Set(), actions = [];
      const near = (x, y) => Math.abs(x - gx) + Math.abs(y - gy);
      const asked = start => {
        const { blocks } = world.map.events, pending = [start], seen = new Set();
        while (pending.length) {
          const index = pending.pop();
          if (index === 0xffff || seen.has(index) || !blocks[index]) continue;
          seen.add(index);
          const { data, next } = blocks[index];
          const item = data[6] | data[7] << 8;
          if (data[0] === 12 && data[1] === 7 && (game.events.inventory.get(item) ?? 0) > 0) return item;
          pending.push(next);
          if (data[0] === 12) pending.push(data[8] | data[9] << 8);
        }
      };
      for (let step = 0; step < limit && world.map.id === mapId; step++) {
        if (until?.()) return actions;
        const seen = new Map();
        if (route([[gx, gy]], seen, true) !== undefined) {
          await travel(gx, gy);
          return actions;
        }
        const options = [];
        for (const key of seen.keys()) {
          const [x, y] = key.split(',').map(Number);
          // A big guy also steps on the square under his right foot.
          for (const px of big() ? [x, x + 1] : [x]) {
            const plate = vm.find(world.map, px, y, events.STEP);
            if (plate !== undefined && !tried.has(`step ${px},${y}`)
                && !chainBlocks(plate).some(data => data[0] === 1 || data[0] === 6)) {
              options.push({ id: `step ${px},${y}`, at: [x, y], cost: near(px, y) + 30 });
            }
          }
          for (const [dx, dy] of REACH) {
            const at = [x + dx, y + dy];
            if ((dx || dy) && seen.has(`${at}`) || !inReach(x, y, ...at)) continue;
            for (const trigger of [events.MANIPULATE, events.USE_ITEM, events.TAKE]) {
              const start = vm.find(world.map, ...at, trigger), id = `${trigger} ${at}`;
              if (start === undefined || tried.has(id)) continue;
              const item = trigger === events.USE_ITEM ? asked(start) : undefined;
              if (trigger === events.USE_ITEM && item === undefined) continue;
              options.push({ id, from: [x, y], at, trigger, item, cost: near(...at) + Math.abs(dx) + Math.abs(dy) });
            }
          }
        }
        assert.ok(options.length, `Stuck on map ${mapId} at ${position.x},${position.y} before ${gx},${gy} after ${actions.join('; ')}`);
        const [next] = options.sort((a, b) => a.cost - b.cost);
        tried.add(next.id);
        actions.push(next.id + (next.item ? ` with ${next.item}` : ''));
        if (!next.from) {
          await travel(...next.at);
          continue;
        }
        await travel(...next.from);
        if (world.map.id === mapId) await act(...next.at, next.trigger, next.item);
      }
      // Stairs, holes and scenes may carry the party elsewhere; the caller checks where it arrived.
      if (world.map.id !== mapId) return actions;
      assert.fail(`No way to ${gx},${gy} on map ${mapId}`);
    },
    /** Stands still for a while: time passes and NPCs move as during a walk, in steps of at most 400 ms. */
    async idle(ms) {
      const current = world.map;
      for (let left = ms; left > 0 && world.map.id === current.id; left -= 400) {
        await pass(current, Math.min(400, left));
        if (world.map.id !== current.id) return;
        await npcSteps(current);
        if (world.map.id === current.id) await meetMonsters();
      }
    },
    /** Rests like the map menu's camp (MAP_PUM.C, CAMP.C): not in cities, houses or the ship, eight hours apart. */
    async camp() {
      const mapType = world.map.flags >> 2 & 3;
      assert.ok(mapType !== 0 && mapType !== 3 && !(world.map.flags & 16), `No camping on map ${world.map.id}`);
      assert.ok((game.events.campHours ?? 0) >= 8, `Rested less than eight hours ago on map ${world.map.id}`);
      return (await party.restParty(source, game, { mapType })).hours;
    },
    /** Waits for whole or partial hours, one clock step (1/48 hour) at a time. */
    async wait(hours, confirmDeparture) {
      departing = confirmDeparture;
      const current = world.map;
      for (let step = 0; step < Math.round(hours * 48) && world.map.id === current.id; step++) {
        const passed = party.advanceTime(game, 1);
        // A whole clock step has passed, so the walking clock starts the next one afresh.
        sinceStep = 0;
        if (passed) await party.nextHour(source, game, { waiting: true, spaceship: Boolean(current.flags & 16) });
        const stepMs = currentStepMs();
        clock.stepMs = stepMs;
        // Sample NPC_STEP often enough that roaming NPCs do not skip tiles.
        for (let left = movingNpcs() ? stepMs : 0; left > 0 && world.map.id === current.id; left -= 400) {
          advance(Math.min(400, left));
          await npcSteps(current);
        }
        await vm.globals(current, events.EVERY_STEP, () => position, effects(current), () => world.map.id === current.id);
        if (world.map.id !== current.id) break;
        await npcSteps(current);
        if (world.map.id === current.id && world.kind === '3d') await meetMonsters();
        if (passed && world.map.id === current.id) {
          await vm.globals(current, events.EVERY_HOUR, () => position, effects(current), () => world.map.id === current.id);
        }
      }
    },
  };
}
