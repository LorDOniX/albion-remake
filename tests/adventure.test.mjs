import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test as nodeTest } from 'node:test';
import { createCampaign } from './campaign.mjs';

const js = mkdtempSync(join(tmpdir(), 'albion-test-'));
after(() => rmSync(js, { recursive: true, force: true }));
writeFileSync(join(js, 'package.json'), '{"type":"module"}');
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
  '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
const moduleFrom = name => import(pathToFileURL(join(js, 'src', name + '.js')).href);
const [{ Installation, decodeCzech }, { converse, fixCzechCase, loadTextVariables, parseDialogueText }, events, map, npcs, { startOriginalGame }, tiles, party, combat,
  { runScript }, { readPicture }, places, movement, lighting, audio, magic, monsterAi, xmiPlayer, saves, dosSave, hd] =
  await Promise.all(['assets', 'dialogue', 'events', 'map', 'npcs', 'state', 'tiles', 'party', 'combat',
    'campaign-script', 'picture', 'places', 'movement2d', 'lighting', 'audio', 'magic', 'monster-ai', 'xmi-player', 'saves', 'dos-save', 'hd'].map(moduleFrom));

const dataDir = process.env.ALBION_DATA ?? 'original-game-czech-language';
const root = join(dataDir, 'XLDLIBS');
// The original game is not in git: without it (or without the DOS saves) the tests that read it are skipped.
const hasData = existsSync(root);
const test = hasData ? nodeTest : name => nodeTest(name, { skip: `needs the original game data in ${root}` }, () => {});
const files = hasData && readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => {
    const path = join(entry.parentPath, entry.name);
    const file = new File([readFileSync(path)], entry.name);
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  });
const source = hasData && new Installation(files);
const textOf = node => node.spans.map(span => span.text).join('');

async function talk(progress, ...answers) {
  const joe = await npcs.readNpcCharacter(source, 184);
  assert.equal(joe.name, 'Joe Bernard');
  assert.equal(joe.portrait, 94);
  const history = [];
  await converse(source, joe, progress, {
    async present(text, choices) {
      history.push(textOf(text));
      const answer = answers.shift();
      if (!answer) return '';
      assert.ok(choices.some(choice => choice.value === answer), JSON.stringify(choices));
      return answer;
    },
    async topics(words) { return words.find(word => word.label === 'service deck')?.value ?? ''; },
    async items() { return ''; },
  });
  assert.deepEqual(answers, []);
  return history;
}

function adventure(world, progress) {
  const vm = new events.MapEventState(progress);
  const changes = new Map();
  const texts = [];
  let exit;
  return {
    get world() { return world; }, get exit() { return exit; }, texts,
    async act(x, y, trigger, { number, position = { x, y, yaw: 0 }, start, effects } = {}) {
      const original = world.map;
      start ??= vm.find(original, x, y, trigger);
      assert.notEqual(start, undefined, `No event at ${original.id}:${x},${y} with trigger ${trigger}`);
      await vm.run(original, start, position, {
        async text(id) { texts.push(events.readMapText(await source.mapText(original.id), id)); },
        async number() { return number; },
        async chest(id, looted) { return looted ? undefined : source.chest(id); },
        async exit(id, spawn) { exit = { id, ...spawn }; },
        sound() {}, async unlock() {},
        async change(edits) {
          for (const edit of await map.expandMapChanges(source, edits)) {
            changes.set(`${edit.mapId}:${edit.x}:${edit.y}:${edit.kind}`, edit);
          }
          world = await map.loadWorld(source, original.id, changes.values());
        },
        ...effects,
      }, { x, y, trigger });
    },
  };
}

test('the AI in the finale spares Tom and ends the fight instead of wiping the party (MONLOGIC.C AI tactic)', async () => {
  const game = await gratogel();
  const battle = await combat.createCombat(source, game, 182);
  const ai = battle.fighters.find(fighter => fighter.side === 'monster');
  assert.equal(ai.tactic, 9);
  const tom = battle.party()[0];
  for (let round = 0; round < 300 && !battle.result; round++) {
    battle.resolveRound();
    for (const event of battle.events) {
      if (event.kind === 'attack' && event.actor === ai.key) assert.notEqual(event.target, tom.key);
    }
  }
  assert.equal(battle.result, 'ended');
  const alive = battle.party().filter(member => member.character.stats.health.value > 0 && !(member.character.stats.conditions & 1));
  assert.ok(alive.length >= 1 && alive.length <= Math.max(1, battle.party().length - 2), String(alive.length));
});

test('2D monsters hunt the party once they see it and step around walls (NPCS.C Do_chasing_NPC_2D)', () => {
  const party = { x: 10, y: 5 };
  let seen = false;
  const wall = new Set(['6:5']);
  const clock = new npcs.NpcClock(() => ({}), () => .5);
  clock.walkable = (x, y, toX, toY) => !wall.has(`${toX}:${toY}`) && !(toX === party.x && toY === party.y);
  clock.chase2D = { party: () => party, sees: () => seen };
  const monster = { slot: 0, id: 1, type: 2, movement: 3, graphic: 1, path: [2, 5], activates: false, triggers: 0, event: 0 };
  const where = () => { const p = clock.position(1, monster); return `${Math.round(p.x)}:${Math.round(p.y)}`; };
  let time = 0;
  const run = ticks => { for (let index = 0; index < ticks; index++) clock.tick(time += 100, false); };
  clock.tick(time, false);
  assert.equal(where(), '2:5');
  run(30);
  assert.equal(where(), '2:5', 'a waiting chaser stays put until it sees the party');
  seen = true;
  let reached = false;
  for (let index = 0; index < 40 && !reached; index++) {
    clock.tick(time += 100, false);
    const [x, y] = where().split(':').map(Number);
    if (Math.max(Math.abs(x - party.x), Math.abs(y - party.y)) <= 1) reached = true;
  }
  assert.ok(reached, where());
});

test('hours poison, tire and exhaust the party as GAMETIME.C Next_hour does', async () => {
  const game = await gratogel();
  const [tom] = game.party;
  tom.stats.conditions |= 1 << 1;
  const health = tom.stats.health.value;
  game.events.campHours = 0;
  game.events.hour = 9;
  let report = await party.nextHour(source, game);
  assert.ok(tom.stats.health.value < health && tom.stats.health.value >= health - 5, String(tom.stats.health.value));
  assert.equal(report.damage.get(tom), health - tom.stats.health.value);
  assert.equal(game.events.campHours, 1);
  report = await party.nextHour(source, game, { waiting: true });
  assert.equal(game.events.campHours, 1, 'waiting does not count as time without rest');
  tom.stats.conditions &= ~(1 << 1);
  game.events.campHours = 30;
  assert.deepEqual((await party.nextHour(source, game)).texts, [732]);
  game.events.campHours = 60;
  const strength = (await party.effectiveStats(source, tom)).attributes[0].value;
  assert.deepEqual((await party.nextHour(source, game)).texts, [733]);
  assert.ok(tom.stats.conditions & (1 << 3));
  assert.equal((await party.effectiveStats(source, tom)).attributes[0].value, Math.trunc(strength * 3 / 4));
  game.events.hour = 10;
  assert.deepEqual((await party.nextHour(source, game)).texts, [], 'the lack of rest only tells on odd hours');
});

test('located sounds fade over the listening range and loop at probability 100 (SOUND.C)', async () => {
  const played = [];
  const fake = { voice: async (sample, frequency, loop) => {
    const voice = { ended: false, sample, loop, volume: 0, stereo: 0, set(volume, stereo) { voice.volume = volume; voice.stereo = stereo; },
      stop() { voice.ended = true; } };
    played.push(voice);
    return voice;
  } };
  const sounds = new audio.LocatedSounds(fake);
  sounds.reset(20);
  sounds.add({ sample: 7, priority: 100, volume: 100, probability: 100, frequency: 0 }, 10.5, 10.5);
  sounds.listen(10.5 + 5, 10.5);
  sounds.update();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(played.length, 1);
  assert.equal(played[0].loop, true);
  assert.equal(Math.round(played[0].volume), 75, 'a quarter of the range away it plays at three quarters');
  assert.ok(played[0].stereo < 0, 'a sound to the west is on the left in a 2D map');
  sounds.listen(40, 40);
  sounds.update();
  assert.equal(played[0].ended, true, 'out of range it stops');
  sounds.removeAt(10.5, 10.5);
});

test('the party advances when no monster stands in rows 2–4, once a round (TACTICAL.C PUM_Advance_tactical_square)', async () => {
  const game = await gratogel();
  const battle = await combat.createCombat(source, game, 4, () => .5);
  const cells = () => battle.fighters.filter(fighter => fighter.side === 'monster').map(fighter => fighter.cell).sort((a, b) => a - b);
  assert.deepEqual(cells(), [7, 10]);
  battle.traps.set(9, { damage: 24, power: 50, spell: 14 });
  assert.equal(battle.advanceState(), 'ready');
  const moves = battle.advance();
  assert.deepEqual(moves.map(move => move.to).sort((a, b) => a - b), [13, 16]);
  assert.deepEqual(cells(), [13, 16]);
  assert.deepEqual([...battle.traps.keys()], [15]);
  assert.equal(battle.advanceState(), 'absent', 'monsters in row 2 leave nothing to advance to');
});

test('weapons and armour break on a hit and go broken into the combat loot pool (COMACTS.C Break_combat_items / MAIN.EXE 0x4fa8a)', async () => {
  const game = await gratogel();
  let roll = 0;
  // Every hit lands and every break roll succeeds: probes come out at 0.
  const battle = await combat.createCombat(source, game, 4, () => roll);
  const tom = battle.party().find(fighter => fighter.equipment.some(item => item.count && item.data.type === 5));
  assert.ok(tom, 'someone carries a close range weapon');
  const weapon = tom.equipment.find(item => item.count && item.data.type === 5);
  weapon.data = { ...weapon.data, breakChance: 5 };
  const damage = tom.stats.damage;
  const krondir = battle.fighters.find(fighter => fighter.side === 'monster');
  krondir.cell = tom.cell - 6;
  for (const other of battle.fighters.filter(fighter => fighter.side === 'monster' && fighter !== krondir)) other.cell = 0;
  assert.ok(battle.queue(tom, { kind: 'melee', cell: krondir.cell }), 'the attack can be ordered');
  battle.resolveRound();
  assert.equal(weapon.count, 0);
  assert.equal(tom.stats.damage, damage - weapon.data.damage);
  assert.ok(battle.events.some(event => event.kind === 'status' && /je zničen/.test(event.text)));
  assert.ok(battle.apres.some(packet => packet.item === weapon.item && packet.flags & 2));
  assert.ok(battle.spoils().loot.packets.some(packet => packet.item === weapon.item && packet.flags & 2));
  roll = .99;
  // On retreat there is no loot screen, so the broken weapon leaves Tom's body without entering his backpack.
  battle.result = 'retreat';
  await battle.settle(source, game, false);
  const member = game.party.find(other => other.id === tom.character.id);
  assert.ok(!member.equipment.some(item => item.item === weapon.item && item.slot === weapon.slot));
  assert.ok(!game.events.backpacks.get(member.id).some(packet => packet.item === weapon.item && packet.flags & 2));
  await assert.rejects(party.equip(source, game, member, { item: weapon.item, count: 1, flags: 2 }), /Poškozený/);
});

test('MAIN.EXE v1.38 rules: stack limit 99 by ID, NPC sounds, 4x spell training, fixed item spell strength, Czech aliases', async () => {
  // 1. MULTIPLE items (e.g. lockpicks ID 290) stack up to 99 by item ID even when flags/charges differ.
  const game = await gratogel();
  const tom = game.party[0];
  await party.arrangeBackpacks(source, game);
  const bag = game.events.backpacks.get(tom.id);
  bag.fill({ item: 0, count: 0 });
  game.events.inventory.clear();
  game.events.packets?.clear();
  const a = { item: 290, count: 60, flags: 1 };
  const b = { item: 290, count: 50 };
  party.storePacket(game.events, a);
  party.storePacket(game.events, b);
  bag[0] = { ...a };
  bag[1] = { ...b };
  await party.moveItem(source, game, { member: tom.id, slot: 1 }, { member: tom.id, slot: 0 });
  assert.equal(bag[0].count, 99, 'stack tops out at 99 (MAX_ITEMS_PER_SLOT)');
  assert.equal(bag[1].count, 11, 'overflow stays in the source slot');
  await party.arrangeBackpacks(source, game);
  assert.equal(bag[0].count, 99, 'merged stack survives arrangeBackpacks');

  // 2. NPC sounds (NPCSOUND.C / MAIN.EXE 0x13db10) drive permanent, moving and one-shot discover effects.
  const played = [];
  const fake = { voice: async (sample, frequency, loop) => {
    const voice = { ended: false, sample, frequency, loop, volume: 0, stereo: 0,
      set(v, s) { voice.volume = v; voice.stereo = s; }, stop() { voice.ended = true; } };
    played.push(voice);
    return voice;
  } };
  const sounds = new audio.LocatedSounds(fake);
  sounds.reset(20);
  sounds.listen(10, 10);
  const clock = new npcs.NpcClock(() => ({ hour: 8, disabledNpcs: new Set(), npcPoses: new Map() }), () => 0);
  clock.walkable = () => true;
  clock.chase2D = { party: () => ({ x: 10, y: 10 }), sees: () => true };
  const map = { id: 1, npcs: [
    { slot: 0, id: 1, event: 0, graphic: 1, type: 2, simple: false, activates: false, movement: 3, travelMode: 0, soundSet: 1, triggers: 0, path: new Uint8Array([12, 10]) },
    { slot: 1, id: 2, event: 0, graphic: 1, type: 3, simple: false, activates: false, movement: 0, travelMode: 0, soundSet: 2, triggers: 0, path: new Uint8Array([11, 10]) },
  ] };
  const npcSounds = new npcs.NpcSounds();
  clock.position(1, map.npcs[0]);
  for (let t = 0; t <= 500; t += 100) clock.tick(t, false);
  npcSounds.update(map, clock, sounds);
  sounds.update();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(played.some(v => v.sample === 11 && v.loop), 'set 2 plays permanent sample 11');
  assert.ok(played.some(v => v.sample === 56 && !v.loop), 'set 1 plays one-shot discover sample 56');

  // 3. Spell training uses factor 4 and item spells use fixed strength 50.
  assert.equal(magic.magicTalentToStrength(), 4);
  assert.equal(magic.itemSpellStrength(), 50);

  // 4. Czech Font_translation aliases decode German/uppercase bytes from MAIN.EXE 0x13f257.
  assert.equal(decodeCzech(new Uint8Array([0x81, 0x80, 0x82, 0xd4, 0xd8])), 'üčéřš');

  // 5. MAIN.EXE v1.38 timing & speeds: 60 Hz timer, 2D vs 3D clock steps, 2D NPC speeds, 3D chasing speed 30.
  assert.equal(npcs.ORIGINAL_TICKS_PER_SECOND, 60);
  assert.equal(party.stepMs('3d'), 160 * 1000 / 60);
  assert.equal(party.stepMs('2d', true), 400);
  assert.equal(party.stepMs('2d', false), 800);
  const pathNpc = { slot: 0, id: 1, event: 0, graphic: 1, type: 0, simple: false, activates: false, movement: 4, travelMode: 0, triggers: 0,
    path: new Uint8Array([5, 5, 6, 5, 7, 5]) };
  const bigClock = new npcs.NpcClock(() => ({ hour: 8, disabledNpcs: new Set(), npcPoses: new Map() }));
  bigClock.stepMs = party.TICK_MS_2D_BIG;
  bigClock.position(1, pathNpc);
  for (let t = 0; t <= 400; t += 100) bigClock.tick(t, false);
  assert.equal(Math.round(bigClock.position(1, pathNpc).x), 6, 'big-guy 2D path NPC advances 1 tile in 400 ms');
  const smallClock = new npcs.NpcClock(() => ({ hour: 8, disabledNpcs: new Set(), npcPoses: new Map() }));
  smallClock.stepMs = party.TICK_MS_2D_SMALL;
  smallClock.position(1, pathNpc);
  for (let t = 0; t <= 400; t += 100) smallClock.tick(t, false);
  assert.equal(smallClock.position(1, pathNpc).x, 5.5, 'small-guy 2D path NPC covers half a tile in 400 ms');
  // 3D chasing NPC uses speed 30 at 60 Hz (30 * 60 / 5 = 360 3D units/s -> 360 / 512 tiles in 1 s).
  const chaser3D = { slot: 0, id: 1, event: 0, graphic: 1, type: 2, simple: false, activates: false, movement: 3, travelMode: 0, triggers: 0,
    path: new Uint8Array([2, 5]) };
  const clock3D = new npcs.NpcClock(() => ({ hour: 8, disabledNpcs: new Set(), npcPoses: new Map() }), () => 0);
  clock3D.motion3D = { squareSize: 512, canStand: () => true, sees: () => true, party: () => ({ x: 10, y: 5 }) };
  clock3D.position(1, chaser3D);
  for (let t = 0; t <= 1000; t += 50) clock3D.tick(t, false);
  assert.ok(Math.abs((clock3D.position(1, chaser3D).x - 2) - 360 / 512) < 1e-6);
});

test('a panicked party member backs away to the bottom row and flees there (COMBAT.C Select_panicked_action)', async () => {
  const PANICKED = 1 << 8, LAMED = 1 << 4;
  const setUp = async () => {
    const battle = await combat.createCombat(source, await gratogel(), 4, () => .99);
    const tom = battle.party()[0];
    for (const other of battle.party().filter(fighter => fighter !== tom)) other.cell = 18 + battle.party().indexOf(other);
    // The monsters stay out of reach, so that nothing but the panic moves Tom.
    for (const monster of battle.fighters.filter(fighter => fighter.side === 'monster')) monster.cell = monster.cell % 6;
    tom.character.stats.conditions |= PANICKED;
    return { battle, tom };
  };
  // In the middle row (3) he steps down into the bottom row.
  let { battle, tom } = await setUp();
  tom.cell = 3 * 6 + 5;
  battle.resolveRound();
  assert.equal(Math.floor(tom.cell / 6), 4);
  assert.ok(!tom.left);
  // In the bottom row he flees…
  ({ battle, tom } = await setUp());
  tom.cell = 4 * 6 + 5;
  battle.resolveRound();
  assert.ok(tom.left);
  // …unless he is lamed (FLEE_MASK): then he stays.
  ({ battle, tom } = await setUp());
  tom.cell = 4 * 6 + 5;
  tom.character.stats.conditions |= LAMED;
  battle.resolveRound();
  assert.ok(!tom.left);
  assert.equal(tom.cell, 4 * 6 + 5);
});

test('a monster without a weapon takes up a bow only with arrows from its backpack (MONLOGIC.C Search_and_equip_new_weapon)', async () => {
  const battle = await combat.createCombat(source, await gratogel(), 4, () => .99);
  const monster = battle.fighters.find(fighter => fighter.side === 'monster');
  const data = async id => ({ ...await source.item(id) });
  const pack = async entries => {
    monster.backpack = entries.map(([item, count, flags]) => ({ item, count, ...(flags ? { flags } : {}) }));
    monster.packData = new Map(await Promise.all(monster.backpack.map(async packet => [packet, await data(packet.item)])));
    monster.equipment = monster.equipment.filter(item => item.slot !== 3 && item.slot !== 5);
  };
  // A musket (44) with arrows instead of bolts is passed over, a broken sword (13) too; arrows (40) arm the bow (37).
  await pack([[13, 1, 2], [44, 1], [40, 3]]);
  assert.equal(battle.rearm(monster), undefined);
  await pack([[13, 1, 2], [37, 1], [40, 3]]);
  const damage = monster.stats.damage;
  assert.equal(battle.rearm(monster), 6);
  assert.deepEqual(monster.equipment.filter(item => item.count && [3, 5].includes(item.slot)).map(item => [item.slot, item.item, item.count]),
    [[5, 40, 1], [3, 37, 1]]);
  assert.equal(monster.backpack.find(packet => packet.item === 40).count, 2);
  assert.equal(monster.stats.damage, damage + 5);
});

test('3D shade tables pick palette colours as 3D_PREP.C and FINDCOL.C do', async () => {
  const shades = await moduleFrom('shade-table');
  const world = await map.loadWorld(source, 150);
  const palette = world.palette, id = world.map.paletteId;
  const finder = new shades.ColourFinder(palette, id);
  // Find_closest_colour finds a colour at the smallest squared distance among the free colours (BLINK 193 is not).
  let seed = 7;
  const random = () => (seed = seed * 1103515245 + 12345 & 0x7fffffff) % 256;
  for (let n = 0; n < 500; n++) {
    const [r, g, b] = [random(), random(), random()];
    const best = Math.min(...Array.from({ length: 256 }, (_, i) => i === 193 ? Infinity
      : (palette[i * 3] - r) ** 2 + (palette[i * 3 + 1] - g) ** 2 + (palette[i * 3 + 2] - b) ** 2));
    const found = finder.find(r, g, b);
    assert.notEqual(found, 193);
    assert.equal((palette[found * 3] - r) ** 2 + (palette[found * 3 + 1] - g) ** 2 + (palette[found * 3 + 2] - b) ** 2, best);
  }
  // Calculate_shade_table: level 0 keeps every colour, the last level turns the shaded ones into colour 0, colours past
  // the shaded ones never change, and a level in between is the closest colour to the C interpolation.
  const table = shades.shadeTable(palette, id, [0, 0, 12], 192);
  assert.equal(table.length, 64 * 256);
  for (let j = 0; j < 256; j++) {
    assert.equal(table[j], j);
    assert.equal(table[63 * 256 + j], j < 192 ? 0 : j);
    assert.equal(table[30 * 256 + j] === j || j < 192, true);
  }
  const towards = (value, target, part) => Math.trunc((value - target) * part / 64) + target;
  assert.equal(table[30 * 256 + 100], finder.find(towards(palette[300], 0, 34), towards(palette[301], 0, 34), towards(palette[302], 12, 34)));
  // A see-through wall's table sends its own colour to that colour.
  const tint = world.lab.walls.findIndex(wall => wall.transparentIndex) ;
  const colour = world.lab.walls[tint].transparentIndex;
  const pane = shades.transparentTable(palette, id, colour);
  assert.deepEqual([...palette.subarray(pane[colour] * 3, pane[colour] * 3 + 3)], [...palette.subarray(colour * 3, colour * 3 + 3)]);
  // Colour_cycle_forward_3D moves the cycled entries of every level but the last.
  const cycled = shades.cycledShadeTable(table, 14, 1);
  assert.equal(cycled[176], table[179]);
  assert.equal(cycled[177], table[176]);
  assert.equal(cycled[63 * 256 + 176], table[63 * 256 + 176]);
  assert.equal(shades.cycledShadeTable(table, 1, 1), table);
});

test('3D shading follows the 3DM shade function and wall sides', async () => {
  // Kenget at full light: engine shade 92, squares of 512 cm, Function_A 50, Function_B 8.
  const kenget = map.parseLabyrinth(118, await source.entry('LABDATA', 118));
  assert.deepEqual([kenget.shadeStart, kenget.shadeStep, kenget.shadeDeviation, kenget.squareSize], [50, 8, 75, 512]);
  const level = (depth, offset) => lighting.shadeLevel(92, depth, 512, 50, 8, offset);
  assert.deepEqual([1, 2, 8, 20].map(depth => level(depth)), [0, 5, 39, 63]);
  // Shade_offsets {-20, -1, -18, 0} scaled by Shade_deviation 75: north and south sides stay lighter.
  assert.deepEqual([0, 1, 2, 3].map(side => lighting.wallShadeOffset(side, 75)), [-15, 0, -13, 0]);
  assert.deepEqual([level(8, -15), level(2, -15)], [24, 0]);
  // Function_B 0 turns everything past Function_A dark at once.
  assert.deepEqual([lighting.shadeLevel(100, 1, 256, 10, 0), lighting.shadeLevel(100, 0.1, 256, 10, 0)], [63, 0]);
});

test('outdoor labyrinths carry their sky panorama as 3D_PREP.C loads it', async () => {
  // Lab_data: background graphic, offset above the horizon, repeats per turn, sky and floor colours.
  const nakiridaei = map.parseLabyrinth(109, await source.entry('LABDATA', 109));
  const umajo = map.parseLabyrinth(206, await source.entry('LABDATA', 206));
  assert.deepEqual([nakiridaei.background, nakiridaei.skyColor, nakiridaei.floorColor], [{ graphic: 1, offset: 188, repeats: 12 }, 182, 7]);
  assert.deepEqual([umajo.background, umajo.skyColor, umajo.floorColor], [{ graphic: 3, offset: 175, repeats: 12 }, 0, 156]);
  // Dungeons have none and fill with palette colour 0.
  const kenget = map.parseLabyrinth(118, await source.entry('LABDATA', 118));
  assert.deepEqual([kenget.background, kenget.skyColor, kenget.floorColor], [undefined, 0, 0]);
  assert.deepEqual([nakiridaei.viewDepth, umajo.viewDepth, kenget.viewDepth], [30, 35, 20]);
  const world = await map.loadWorld(source, 235);
  assert.deepEqual([world.background.width, world.background.height, world.background.frames.length], [256, 196, 1]);
});

test('palettes cycle colours as COLOURS.C Cycle_colours', () => {
  const palette = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3));
  const colour = (shown, index) => shown[index * 3];
  // Palette 1 moves 153+7, 176+5 and 181+11 forward: each colour takes the one before it.
  const once = lighting.cyclePalette(palette, 1, 1);
  assert.deepEqual([153, 154, 159, 176, 180, 181, 191].map(i => colour(once, i)), [159, 153, 158, 180, 179, 191, 190]);
  assert.deepEqual([152, 160, 175, 192].map(i => colour(once, i)), [152, 160, 175, 192]);
  // After seven steps the seven-colour range is back where it started.
  const seven = lighting.cyclePalette(palette, 1, 7);
  assert.deepEqual([153, 159, 176, 181].map(i => colour(seven, i)), [153, 159, 179, 185]);
  // Palettes without cycles stay as they are.
  assert.equal(lighting.cyclePalette(palette, 18, 5), palette);
  assert.equal(lighting.usesCycledColours(1, [Uint8Array.of(10, 155)]), true);
  assert.equal(lighting.usesCycledColours(1, [Uint8Array.of(10, 160)]), false);
  assert.equal(lighting.usesCycledColours(18, [Uint8Array.of(155)]), false);
  // Update_map_stuff: one step per animation period of 60 Hz ticks, none at 150 or more.
  assert.deepEqual([lighting.animationTick(1000, 12), lighting.animationTick(1000, 5), lighting.animationTick(5000, 150)], [5, 12, 0]);
});

test('maps choose their songs and light as MAP.C, 2D_MAP.C and 3D_MAP.C do', async () => {
  // Set_music: the logical music number picks a song and an ambient song; combat and game over have their own.
  assert.deepEqual(audio.mapSongs(4), [4, 5]);
  assert.deepEqual(audio.mapSongs(1), [1, 15]);
  assert.deepEqual(audio.mapSongs(0), [0, 0]);
  assert.deepEqual([audio.COMBAT_SONG, audio.GAME_OVER_SONG], [26, 43]);
  const toronto = await map.loadWorld(source, 300), cellar = await map.loadWorld(source, 154), north = await map.loadWorld(source, 204);
  assert.equal(toronto.map.music, 4);
  assert.deepEqual([toronto, cellar, north].map(world => lighting.lightState(world.map.flags)),
    [lighting.ALWAYS_LIGHT, lighting.ALWAYS_DARK, lighting.CHANGING_LIGHT]);
  assert.deepEqual([cellar.lab.shadeFactor, [...cellar.lab.target]], [80, [0, 0, 0]]);

  // Changing light: black to night below 100 %, night to day above, by the hour; palette 2 has night palette 47.
  assert.deepEqual([0, 5, 9, 18, 23].map(lighting.dayBlending), [50, 100, 200, 150, 50]);
  assert.deepEqual([2, 14, 6].map(lighting.nightPalette), [47, 49, 6]);
  const day = new Uint8Array(768).fill(200), night = new Uint8Array(768).fill(100), black = new Uint8Array(768);
  const blended = lighting.blendPalette(day, black, day, 33);
  assert.deepEqual([blended[0], blended[3], blended[575], blended[576]], [200, 66, 66, 200]);
  assert.equal(lighting.mapPalette(lighting.CHANGING_LIGHT, day, night, 50, 0, false)[3], 50);
  assert.equal(lighting.mapPalette(lighting.CHANGING_LIGHT, day, night, 150, 0, false)[3], 150);

  // Always dark: carried light or the spell, an Iskai leader sees 25 % more; 2D darkens the palette, 3D the view.
  assert.deepEqual([lighting.lightStrength(30, 50), lighting.lightStrength(90, 0, 1), lighting.lightStrength(0, 0, 0)], [50, 100, 0]);
  assert.equal(lighting.mapPalette(lighting.ALWAYS_DARK, day, night, 100, 0, false)[3], 0);
  assert.equal(lighting.mapPalette(lighting.ALWAYS_DARK, day, night, 100, 0, true), day);
  assert.deepEqual([0, 50, 100].map(strength => lighting.targetShadeFactor(lighting.ALWAYS_DARK, 80, strength)), [254, 824, 1004]);
  assert.equal(lighting.targetShadeFactor(lighting.ALWAYS_LIGHT, 80, 0), 1016);
  assert.deepEqual([lighting.nextShadeFactor(254, 1016), lighting.nextShadeFactor(1010, 1016)], [274, 1016]);
});

test('Joe remembers a refusal and teaches the service deck topic and code', async () => {
  assert.match(await source.systemText(201), /Zadej číslo/);
  assert.equal((await source.portrait(94)).height, 37);
  const { events: progress } = await startOriginalGame(source);
  const refusal = await talk(progress, 'answer:10', 'answer:10', 'answer:11');
  assert.match(refusal.join('\n'), /změnil mínění/);
  assert.match(refusal.at(-1), /Dávej pozor, Tome/);
  assert.equal(progress.switches.has(551), false);
  const restored = structuredClone(progress);
  const acceptance = await talk(restored, 'answer:10');
  assert.match(acceptance[0], /vyhnout bezpečnostním složkám/);
  assert.match(acceptance.join('\n'), /1042/);
  assert.ok(restored.switches.has(551));
  assert.match((await talk(restored, 'answer:11')).join('\n'), /1042/);
  assert.match((await talk(restored, 'default:0')).join('\n'), /Servisní paluba vede/);
});

test('the actual keypad rejects a wrong number and reveals a usable ladder after the correct one', async () => {
  const game = await startOriginalGame(source);
  const deck = adventure(await map.loadWorld(source, 300), game.events);
  const position = { x: 212, y: 7, yaw: 0 };
  assert.equal(tiles.canStep2D(deck.world, 211, 6, 0), false);
  await deck.act(212, 5, events.MANIPULATE, { number: 1000, position });
  assert.match(textOf(parseDialogueText(deck.texts.at(-1))), /NESPRÁVNÝ KÓD/);
  assert.equal(tiles.canStep2D(deck.world, 211, 6, 0), false);
  await deck.act(212, 5, events.MANIPULATE, { number: 1042, position });
  assert.equal(tiles.canStep2D(deck.world, 211, 6, 0), true);
  await deck.act(212, 6, events.STEP);
  assert.deepEqual(deck.exit, { id: 150, x: 45, y: 6, yaw: -Math.PI });
});

test('a service robot opens a gate on its original path', async () => {
  const game = await startOriginalGame(source);
  const deck = adventure(await map.loadWorld(source, 150), game.events);
  const robot = deck.world.map.npcs[0];
  assert.equal(robot.activates, true);
  const { x, y } = npcs.npcPosition(robot, 8, 13 * party.TICK_MS);
  assert.deepEqual([x, y], [24, 16]);
  assert.equal(map.canStand(deck.world, 21.5, 15.5, .16), false);
  await deck.act(x, y, events.NPC_STEP, { position: { x: 23, y: 15, yaw: 0 } });
  assert.equal(map.canStand(deck.world, 21.5, 15.5, .16), true);
});

test('the COM discovery and guard search affect Joe’s follow-up', async () => {
  const { events: progress } = await startOriginalGame(source);
  progress.switches.add(551);
  const deck = adventure(await map.loadWorld(source, 300), progress);
  await deck.act(135, 7, events.STEP);
  await deck.act(151, 5, events.EXAMINE);
  assert.equal(progress.inventory.get(47), 1);
  await deck.act(149, 8, events.STEP);
  const unsearched = structuredClone(progress);
  assert.match((await talk(unsearched, 'answer:10')).join('\n'), /Nikomu to neukazuj/);
  await deck.act(160, 24, events.STEP);
  assert.equal(progress.inventory.has(47), false);
  assert.match((await talk(structuredClone(progress), 'answer:10')).join('\n'), /Neměl bys schovávat/);
});

test('Beloveno: recruit Siobhan, collect the cellar gold, trade with Bagga and recover at the inn', async () => {
  const game = await startOriginalGame(source);
  const house = await map.loadWorld(source, 261);
  const guest = house.map.npcs.find(npc => npc.id === 244);
  const siobhan = await npcs.readNpcCharacter(source, guest.id);
  let responses = ['answer:11'];
  let lastText;
  const dialogue = {
    async present(text, choices) {
      lastText = textOf(text);
      const answer = responses.shift() ?? '';
      if (answer) assert.ok(choices.some(choice => choice.value === answer));
      return answer;
    },
    async topics() { return ''; }, async items() { return ''; },
    recruit: id => party.recruit(source, game, id),
    hasMember: id => game.party.some(member => member.id === id),
  };
  await converse(source, siobhan, game.events, dialogue);
  assert.equal(game.party.length, 1);
  responses = ['answer:10'];
  await converse(source, siobhan, game.events, dialogue);
  assert.match(lastText, /půdu s vámi/);
  assert.deepEqual(game.party.map(member => member.name), ['Tom', 'Siobhan']);
  assert.ok(game.events.disabledNpcs.has(`261:${guest.slot}`));
  assert.equal(party.partyTotal(game, 'gold'), 220);
  assert.equal(party.partyTotal(game, 'rations'), 15);

  const cellar = adventure(await map.loadWorld(source, 262), game.events);
  const loot = {
    async chest(id, looted) { return looted ? undefined : source.loot(id); },
    resource(key, delta) {
      if (delta !== undefined) assert.ok(party.alterResources(game, key, delta));
      return party.partyTotal(game, key);
    },
  };
  await cellar.act(30, 12, events.MANIPULATE, { effects: loot });
  await cellar.act(30, 12, events.MANIPULATE, { effects: loot });
  assert.equal(party.partyTotal(game, 'gold'), 566);

  const street = await map.loadWorld(source, 283);
  assert.ok(map.canStand(street, 10.5, 40.5, .16));
  // The armourer is open from 8 a.m. to 10 p.m.: closed at 22:00, open again at 8:00.
  party.advanceTime(game, 14 * 48, false, true);
  const beforeOpen = adventure(street, game.events);
  await beforeOpen.act(11, 41, events.STEP);
  assert.deepEqual([beforeOpen.exit.id, beforeOpen.exit.x, beforeOpen.exit.y], [283, 11, 42]);
  party.advanceTime(game, 10 * 48, false, true);
  const afterOpen = adventure(street, game.events);
  await afterOpen.act(11, 41, events.STEP);
  assert.equal(afterOpen.exit.id, 268);

  const shopMap = await map.loadWorld(source, afterOpen.exit.id);
  const bagga = await npcs.readNpcCharacter(source, shopMap.map.npcs.find(npc => npc.id === 233).id);
  let service;
  responses = ['answer:10'];
  await converse(source, bagga, game.events, {
    ...dialogue,
    async place(place) { service = place; return true; },
  });
  assert.equal(service.type, 'merchant');
  assert.equal(service.stock, 205);
  const stock = await party.merchantStock(source, game, service.stock);
  const slot = stock.findIndex(packet => packet.item === 57);
  await party.buy(source, game, service.stock, service.price, slot, 1);
  assert.equal(stock[slot].count, 21);
  assert.equal(party.partyTotal(game, 'gold'), 426);
  const fighter = game.party[1];
  assert.equal((await party.effectiveStats(source, fighter)).protection, 18);
  await party.equip(source, game, fighter, party.backpack(game.events).find(packet => packet.item === 57));
  assert.equal((await party.effectiveStats(source, fighter)).protection, 16);
  assert.equal(party.equippedCount(game, 57), 1);
  assert.equal(game.events.inventory.has(57), false);
  assert.equal(game.events.inventory.get(58), 1);

  const sale = structuredClone(game);
  const oldHelmet = party.backpack(sale.events).find(packet => packet.item === 58);
  await party.sell(source, sale, service.stock, service.price, oldHelmet);
  assert.equal(party.partyTotal(sale, 'gold'), 776);
  assert.equal(sale.events.inventory.has(58), false);
  assert.equal((await party.merchantStock(source, sale, service.stock)).find(packet => packet.item === 58).count, 9);

  const restored = structuredClone(game);
  assert.deepEqual(restored.party, game.party);
  assert.equal((await party.merchantStock(source, restored, service.stock))[slot].count, 21);
  const openAfterRestore = adventure(street, restored.events);
  await openAfterRestore.act(11, 41, events.STEP);
  assert.deepEqual(openAfterRestore.exit, afterOpen.exit);

  const innMap = await map.loadWorld(source, 260);
  const worker = innMap.map.npcs.find(npc => npc.event === 63);
  const { x, y } = npcs.npcPosition(worker, restored.events.hour, 0);
  const inn = adventure(innMap, restored.events);
  const tom = restored.party[0];
  tom.stats.health.value = 5;
  const effects = {
    async confirm(id) {
      assert.match(events.readMapText(await source.mapText(260), id), /pokoj/);
      return true;
    },
    async place(place) {
      assert.equal(place.type, 'inn');
      assert.equal(place.price, 11);
      assert.ok(party.alterResources(restored, 'gold', -2 * place.price));
      assert.equal((await party.restParty(source, restored, { mapType: 3, inn: place.recovery })).hours, 8);
      return true;
    },
  };
  await inn.act(x, y, events.SPEAK, { start: worker.event, effects });
  assert.deepEqual([inn.exit.id, inn.exit.x, inn.exit.y], [260, 10, 16]);
  assert.equal(tom.stats.health.value, 12);
  assert.equal(party.partyTotal(restored, 'gold'), 404);
  assert.equal(party.partyTotal(restored, 'rations'), 15);
  assert.equal(party.timeLabel(restored.events), '16:00');
});

async function gratogel() {
  const game = await startOriginalGame(source);
  await party.recruit(source, game, 3);
  await party.recruit(source, game, 4);
  return game;
}

test('original place services train, heal, cure, teach, examine, recharge and repair for gold', async () => {
  const [{ runPlace }, magic] = await Promise.all(['places', 'magic'].map(moduleFrom));
  const game = await gratogel();
  const [tom, drirr, sira] = game.party;
  party.alterResources(game, 'gold', 5000);
  const answers = [];
  const said = [];
  const ui = {
    async text(id, fallback, subject) { return `${id}:${subject ?? ''}`; },
    block: index => `blok ${index}`,
    async say(text) { said.push(text); },
    async choose(title, options) { const pick = answers.shift(); return pick === undefined ? options[0]?.value : pick; },
    async amount(text, max) { return max; },
    async confirm() { return true; },
  };
  const place = (type, price, value = 0) => runPlace(source, game, { type, price, stock: 0, recovery: value }, ui);
  const gold = () => party.partyTotal(game, 'gold');

  tom.stats.training = 3;
  const close = tom.stats.skills[0].value;
  let before = gold();
  assert.equal(await place('train', 10, 0), true);
  assert.equal(tom.stats.skills[0].value, close + 3);
  assert.equal(tom.stats.training, 0);
  assert.equal(before - gold(), 30);
  assert.equal(await place('train', 10, 0), false);
  assert.equal(said.at(-1), '553:');

  drirr.stats.health.value -= 5;
  const missing = (await party.effectiveStats(source, drirr)).health.max - drirr.stats.health.value;
  answers.push(String(drirr.id));
  before = gold();
  assert.equal(await place('heal', 2), true);
  assert.equal(before - gold(), missing * 2);
  assert.equal(said.at(-1), `561:${drirr.name}`);

  sira.stats.conditions |= 2 | 128;
  answers.push(String(sira.id), '1');
  before = gold();
  assert.equal(await place('cure', 100), true);
  assert.equal(sira.stats.conditions & 2, 0);
  assert.equal(sira.stats.conditions & 128, 128);
  assert.equal(before - gold(), 75);

  answers.push('10');
  before = gold();
  assert.equal(await place('learn', 50, 0), true);
  assert.notEqual(sira.stats.spells[10], undefined);
  assert.equal(before - gold(), 150);
  assert.equal(await place('learn', 50, 3), false);

  const armour = () => tom.equipment.find(packet => packet.slot === 4);
  armour().flags = 2;
  before = gold();
  assert.equal(await place('repair', 50), true);
  assert.equal(armour().flags & 2, 0);
  assert.ok(before >= gold());

  party.storePacket(game.events, { item: 371, count: 1, charges: 5 });
  await party.arrangeBackpacks(source, game);
  const wand = () => party.memberItems(game, tom.id).find(entry => entry.packet.item === 371);
  answers.push('0');
  assert.equal(await place('recharge', 3), true);
  assert.equal(wand().packet.charges, 20);
  assert.equal(wand().packet.enchantments, 1);
  assert.equal(await place('recharge', 3), false);
  assert.equal(said.at(-1), '567:');

  answers.push(String(party.memberItems(game, tom.id).filter(entry => !(entry.packet.flags & 1))
    .findIndex(entry => entry.packet.item === 371)));
  assert.equal(await place('examine', 10), true);
  assert.ok(magic.examined(wand().packet));

  armour().flags = 4;
  answers.push(String(tom.id));
  assert.equal(await place('uncurse', 100), true);
  assert.equal(armour(), undefined);

  const area = magic.spellArea(0);
  const book = await magic.spellBook(source, sira, area);
  assert.ok(book.some(entry => entry.spell.id === 9 && entry.usable));
  sira.stats.health.value = 1;
  const magicBefore = sira.stats.magic.value;
  const lines = await magic.castField(source, game, sira, 9, area,
    { is3D: false, text: async (id, fallback) => fallback, chooseMember: async () => sira, showMap: async () => {} });
  assert.equal(sira.stats.magic.value, magicBefore - 5);
  assert.ok(sira.stats.health.value > 1, lines.join('\n'));
  // MAGIC.C: without enough magic points the rest is paid in life points (pain symbol and text 725 in the text
  // area); the healing then shows its own symbol, the latest change winning.
  sira.stats.health.value = sira.stats.health.max;
  sira.stats.magic.value = 0;
  const changes = [], lines725 = [];
  const paid = await magic.castField(source, game, sira, 9, area, { is3D: false, text: async (id, fallback) => fallback,
    chooseMember: async () => sira, showMap: async () => {}, hud: (member, change) => changes.push(change), say: text => lines725.push(text) });
  const stamina = (await party.effectiveStats(source, sira)).attributes[4].value;
  const life = Math.floor(5 * Math.max(Math.floor((100 - stamina) * 3 / 2) + 50, 1) / 100);
  assert.deepEqual(paid, []);
  assert.equal(changes[0], -life);
  assert.equal(sira.stats.magic.value, 0);
  assert.match(lines725[0], /Sira použil životní body na kouzlení!/);
  assert.equal(await magic.castField(source, game, sira, 6, area,
    { is3D: false, text: async id => String(id), chooseMember: async () => sira, showMap: async () => {} }).then(out => out[0]), '423');

  party.storePacket(game.events, { item: 408, count: 1 });
  party.storePacket(game.events, { item: 399, count: 1 });
  await party.arrangeBackpacks(source, game);
  const scroll = item => party.memberItems(game, tom.id).find(entry => entry.packet.item === item);
  await party.giveItem(source, game, scroll(408).at, sira.id);
  await party.giveItem(source, game, scroll(399).at, sira.id);
  const own = item => party.memberItems(game, sira.id).find(entry => entry.packet.item === item);
  assert.equal(await magic.learnFromScroll(source, game, own(399).at), 189);
  delete sira.stats.spells[10];
  assert.equal(await magic.learnFromScroll(source, game, own(408).at), 190);
  assert.notEqual(sira.stats.spells[10], undefined);
  assert.equal(own(408), undefined);
  assert.equal(game.events.inventory.get(408), undefined);
});

// Long campaign runs pass chance events, traps and lucky escapes through a seeded generator, so they replay exactly.
const nativeRandom = Math.random;
after(() => { Math.random = nativeRandom; });
function seedRandom(seed) {
  Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

function flee(battle) {
  for (let round = 0; round < 10 && !battle.result; round++) {
    for (const fighter of battle.party()) {
      if (battle.living(fighter) && !battle.orders.has(fighter.key)) battle.queue(fighter, { kind: 'flee' });
    }
    battle.resolveRound();
  }
}

function playOffensively(battle, limit = 20, useRanged = false) {
  for (let i = 0; i < limit && !battle.result; i++) {
    for (const fighter of battle.party()) {
      if (battle.orders.has(fighter.key) || !battle.living(fighter)) continue;
      const enemies = battle.standing().filter(other => other.side === 'monster')
        .sort((a, b) => a.character.stats.health.value - b.character.stats.health.value);
      const inReach = enemies.find(other => battle.valid(fighter, { kind: 'melee', cell: other.cell }));
      const ranged = useRanged && enemies.find(other => battle.valid(fighter, { kind: 'ranged', cell: other.cell }));
      if (inReach) battle.queue(fighter, { kind: 'melee', cell: inReach.cell });
      else if (ranged) battle.queue(fighter, { kind: 'ranged', cell: ranged.cell });
      else {
        const front = battle.moveCells(fighter).filter(cell => cell >= 18 && cell < 24).sort((a, b) => a - b);
        const cell = front.find(cell => enemies.some(other => Math.abs(other.cell % 6 - cell % 6) <= 1));
        if (cell !== undefined) battle.queue(fighter, { kind: 'move', cell });
      }
    }
    battle.resolveRound();
  }
}

// Wins a story fight outright to check what follows the enemies' death; only the battle copies of the stats change.
function overpower(battle, useRanged = false) {
  for (const fighter of battle.party()) {
    // Final monsters ignore critical hits, so give the party enough damage to win through regular attacks.
    fighter.stats.damage = 1000;
    for (const skill of [0, 1, 2]) fighter.stats.skills[skill].value = 100;
  }
  // Monsters still come forward as MONLOGIC.C makes them, but never hit; Try_close_range_attack leaves a monster
  // without damage standing, so pure casters get one point to walk into reach.
  for (const monster of battle.standing().filter(other => other.side === 'monster')) {
    for (const skill of [0, 1, 2]) monster.stats.skills[skill].value = 0;
    monster.stats.damage = Math.max(1, monster.stats.damage);
    // Without spells or SP a Mage_decider monster follows the default tactic instead of keeping its distance.
    monster.spells.length = 0;
    monster.character.stats.magic.value = 0;
  }
  playOffensively(battle, 40, useRanged);
}

test('the original Skrinn map group uses its own formation and an attack and freeze persist after victory', async () => {
  const game = await gratogel();
  const wild = await map.loadWorld(source, 200);
  const monster = wild.map.npcs.find(npc => npc.type === 2 && npc.path[0] === 86 && npc.path[1] === 151);
  assert.equal(monster.id, 100);
  assert.ok(tiles.canStep2D(wild, 85, 152, 0));
  assert.deepEqual(await combat.readMonsterGroup(source, monster.id), [{ cell: 14, id: 3 }, { cell: 15, id: 3 }]);

  const battle = await combat.createCombat(source, game, monster.id, () => .5);
  const [tom, drirr, sira] = battle.party();
  assert.equal(battle.at(15).stats.health.max, 8);
  assert.equal(battle.valid(drirr, { kind: 'melee', cell: 14 }), false);
  assert.ok(battle.arrange(drirr, 20));
  assert.equal(battle.queue(drirr, { kind: 'move', cell: 13 }), false);
  assert.equal(battle.queue(sira, { kind: 'cast', spell: 6, cell: drirr.cell }), false);
  assert.ok(battle.queue(sira, { kind: 'cast', spell: 6, cell: 15 }));
  playOffensively(battle, 1);
  assert.equal(sira.character.stats.magic.value, 2);
  assert.match(battle.log.join('\n'), /Zmrzlá štěpina[\s\S]*−2 zdraví[\s\S]*zamrzá/);
  assert.equal(battle.at(15).frozen, 2);
  assert.ok(battle.log.findIndex(line => line.startsWith('Skrinn')) < battle.log.findIndex(line => line.startsWith('Drirr')));
  assert.equal(game.party[2].stats.magic.value, 16);

  playOffensively(battle);
  assert.equal(battle.result, 'victory');
  assert.equal(battle.spoils().experience, 80);
  const before = tom.character.stats.experience;
  await battle.settle(source, game, false, { map: wild.map.id, slot: monster.slot });
  assert.ok(game.party[0].stats.experience > before);
  assert.equal(game.party[2].stats.magic.value, 2);
  assert.ok(game.party[2].stats.spells[6] > 1000);
  const saved = structuredClone(game);
  assert.ok(saved.events.disabledNpcs.has(`200:${monster.slot}`));
  await battle.settle(source, game, true, { map: 200, slot: monster.slot });
  assert.deepEqual(game, saved);
});

test('game-settings hold the values of the original game files', async () => {
  for (const [family, monster] of [['INITIAL/PRTCHAR', false], ['MONCHAR', true]]) {
    for (const id of await source.ids(family)) {
      let original;
      try { original = party.parseFighter(await source.entry(family, id), family, id, monster); } catch { continue; }
      assert.deepEqual(await party.readFighter(source, id, monster), original, `${family} ${id}`);
    }
  }
  for (const { id } of await source.itemsList()) assert.deepEqual(await source.item(id), await source.originalItem(id), `item ${id}`);
  // GAME.H Item_data.Nr_frames (byte 29): animated icons such as burning torch (8 frames) and lit light staff (2 frames).
  assert.equal((await source.item(101)).iconFrames, 1);
  assert.equal((await source.item(102)).iconFrames, 8);
  assert.equal((await source.item(269)).iconFrames, 3);
  assert.equal((await source.item(344)).iconFrames, 6);
  assert.equal((await source.item(385)).iconFrames, 3);
  assert.equal((await source.item(394)).iconFrames, 2);
  for (const { id } of await source.spellsList()) assert.deepEqual(await source.spell(id), await source.originalSpell(id), `spell ${id}`);
  // The green healing potion's event adds 25 % of the maximum life points, as potions.json says.
  const potion = Uint8Array.of(8, 2, 6, 7, 0, 0, 0, 0, 25, 0);
  assert.deepEqual(party.potionChange(76, potion), potion);
});

test('game-texts hold the texts of the original game files and only apply to their installation', async () => {
  const { gameTextFile, TEXT_CHARACTERS } = await moduleFrom('game-texts');
  const { readStringTable } = await moduleFrom('assets');
  const edition = await source.edition();
  const [system, words, items, maps, eventTexts] = await Promise.all(['system', 'words', 'items', 'maps', 'events'].map(gameTextFile));
  const exported = Boolean(system?.edition);
  if (exported) {
    for (const file of [system, words, items, maps, eventTexts]) assert.equal(file.edition, edition);
    assert.deepEqual(new Map(Object.entries(system.texts).map(([id, text]) => [Number(id), text])), await source.originalSystemTexts());
    const wordList = await source.originalWordList();
    assert.deepEqual(Object.entries(words.texts), wordList.flatMap((word, id) => word ? [[String(id), word]] : []));
    for (const { id } of await source.itemsList()) assert.equal(items.texts[id], (await source.originalItem(id)).name, `item ${id}`);
    for (const [family, file] of [['ENGLISH/MAPTEXT', maps], ['ENGLISH/EVNTTXT', eventTexts]]) {
      for (const id of await source.ids(family)) {
        let original;
        try { original = readStringTable(await source.entry(family, id)); } catch { continue; }
        assert.deepEqual(file.texts[id], original, `${family} ${id}`);
      }
    }
    // Only what the fonts can draw; the original's own stray bytes (NUL padding, the German leftovers of map 390) stay.
    for (const file of [system, words, items, maps, eventTexts]) {
      for (const text of Object.values(file.texts).flat()) assert.match(text.replace(/[\0\ufffd]/g, ''), TEXT_CHARACTERS);
    }
  }
  // The game reads them: a changed text shows, but not for another installation.
  const texts = await source.mapTexts(123);
  const previousEdition = maps.edition;
  const previousEntry = maps.texts[123];
  maps.edition = edition;
  maps.texts[123] = ['Upravený text.', ...texts.slice(1)];
  try {
    assert.equal(events.readMapText(await source.mapTexts(123), 0), 'Upravený text.');
    const other = new Installation(files);
    other.edition = async () => 'jiná instalace';
    assert.deepEqual(await other.mapTexts(123), texts);
  } finally {
    maps.edition = previousEdition;
    if (previousEntry === undefined) delete maps.texts[123];
    else maps.texts[123] = previousEntry;
  }
});

test('a settings override (such as a difficulty) changes the rules until the settings are reset', async () => {
  const { applySettingsOverride, resetSettings, settings } = await moduleFrom('game-settings');
  try {
    applySettingsOverride({
      leveling: { professions: { 0: { levelStartExperience: 50 } } },
      potions: { 76: { healthPercent: 40 } },
      monsters: { 1: { health: { value: 10, max: 10 } } },
      items: { 76: { price: 1 } },
      spells: { spells: { 9: { cost: 1, combat: { heal: 50 } } } },
    });
    assert.equal(party.experienceForLevel(0, 1), 50);
    assert.equal(party.experienceForLevel(1, 1), 35);
    assert.deepEqual([...party.potionChange(76, Uint8Array.of(8, 2, 6, 7, 0, 0, 0, 0, 25, 0))], [8, 2, 6, 7, 0, 0, 0, 0, 40, 0]);
    assert.deepEqual((await party.readFighter(source, 1, true)).character.stats.health, { value: 10, max: 10 });
    assert.equal((await source.item(76)).price, 1);
    assert.equal((await source.spell(9)).cost, 1);
    assert.equal(combat.combatSpellEffect(9).heal, 50);
    // Merged key by key: the rest of the spell and of the file stays.
    assert.deepEqual(settings.spells.spells[9].field, { heal: 25 });
    assert.equal(settings.leveling.professions[1].levelStartExperience, 35);
  } finally {
    resetSettings();
  }
  assert.equal(party.experienceForLevel(0, 1), 25);
  assert.equal(combat.combatSpellEffect(9).heal, 25);
  assert.equal((await source.spell(9)).cost, 5);
});

test('difficulties soften monsters, raise experience, potions and spells, and default to the rules', async () => {
  const { setDifficulty, currentDifficulty, settings, DIFFICULTIES } = await moduleFrom('game-settings');
  const magic = await moduleFrom('magic');
  assert.deepEqual(DIFFICULTIES.map(entry => entry.id), ['easy', 'normal', 'rules']);
  const game = await gratogel();
  const drink = Uint8Array.of(8, 2, 6, 7, 0, 0, 0, 0, 25, 0);
  const sample = async () => {
    const battle = await combat.createCombat(source, game, 100, () => .5);
    const [hero] = battle.party();
    const monster = battle.fighters.find(fighter => fighter.side === 'monster');
    const harm = battle.monsterHarm(monster, hero, 10), back = battle.monsterHarm(hero, monster, 10);
    const monsters = battle.fighters.filter(fighter => fighter.side === 'monster');
    for (const fighter of monsters) fighter.character.stats.health.value = 0;
    return { harm, back, experience: battle.spoils().experience, rewards: monsters.reduce((sum, fighter) => sum + fighter.reward, 0) };
  };
  try {
    setDifficulty('easy');
    assert.equal(currentDifficulty(), 'easy');
    const easy = await sample();
    assert.equal(easy.harm, 5);
    assert.equal(easy.back, 10);
    assert.equal(easy.experience, Math.floor(easy.rewards * 250 / 100));
    assert.equal(party.potionChange(76, drink)[8], 60);
    assert.equal(magic.spellHealing(100, 25, 100), 50);
    assert.equal(settings.spells.rules.partyDamagePercent, 150);
    setDifficulty('normal');
    const normal = await sample();
    assert.equal(normal.harm, 7);
    assert.equal(normal.experience, Math.floor(normal.rewards * 150 / 100));
    assert.equal(party.potionChange(76, drink)[8], 40);
    assert.equal(magic.spellHealing(100, 25, 100), 37);
    setDifficulty(undefined);
    assert.equal(currentDifficulty(), 'rules');
    const rules = await sample();
    assert.equal(rules.harm, 10);
    assert.equal(rules.experience, rules.rewards);
    assert.ok(rules.rewards > 0);
    assert.deepEqual(party.potionChange(76, drink), drink);
    assert.equal(magic.spellHealing(100, 25, 100), 25);
  } finally {
    setDifficulty('rules');
  }
});

test('experience raises levels by the PRTLOGIC.C table and original combat spells resolve', async () => {
  // Tom (pilot, 25 EP): level 11 at 3614 EP, 14 at 5800 and 21 at 13169 in the released game.
  assert.equal(party.experienceForLevel(0, 1), 25);
  assert.equal(party.experienceForLevel(0, 10), 3025);
  assert.equal(party.experienceForLevel(0, 11), 3700);
  assert.equal(party.experienceForLevel(0, 20), 12650);
  assert.equal(party.experienceForLevel(0, 21), 13950);
  assert.equal(party.experienceForLevel(7, 5), 0);
  const game = await gratogel();
  const tom = game.party[0].stats;
  assert.ok(tom.growth);
  const before = structuredClone(tom);
  tom.experience = party.experienceForLevel(tom.profession, tom.level);
  const [report] = party.checkLevels(game);
  assert.equal(report.name, game.party[0].name);
  assert.equal(tom.level, before.level + 1);
  assert.equal(tom.health.max, tom.level * tom.growth.health);
  assert.equal(tom.health.value, before.health.value);
  assert.equal(tom.training, before.training + tom.growth.training);
  assert.equal(report.training, tom.growth.training);
  // Sira at level 20: (4 + INT 55 / 30) × 20 = 100 magic points, 4 × 20 = 80 life points, two attacks (every 8 levels).
  const mage = structuredClone(game.party.find(member => member.name === 'Sira'));
  mage.stats.experience = 12608;
  party.checkLevels({ ...game, party: [mage] });
  assert.deepEqual([mage.stats.level, mage.stats.health.max, mage.stats.magic.max, mage.stats.attacks], [20, 80, 100, 2]);
  assert.deepEqual(party.checkLevels(game), []);

  const battle = await combat.createCombat(source, game, 100, () => .5);
  const sira = battle.party()[2];
  const gaze = await source.spell(104);
  sira.spells.push(gaze);
  sira.character.stats.spells[104] = 10000;
  sira.stats.level = 30;
  sira.character.stats.magic.value = gaze.cost - 2;
  const life = battle.lifeCost(sira, gaze);
  assert.ok(life > 0);
  assert.ok(battle.queue(sira, { kind: 'cast', spell: 104, cell: 14 }));
  const health = sira.character.stats.health.value;
  battle.resolveRound();
  assert.ok(battle.events.some(event => event.kind === 'cast' && event.cells.includes(14)), JSON.stringify(battle.events));
  assert.ok(battle.events.some(event => event.kind === 'die' && event.target === 'monster:14'));
  assert.ok(sira.character.stats.health.value <= health - life);

  const second = await combat.createCombat(source, structuredClone(game), 100, () => .5);
  const [tom2, drirr2, sira2] = second.party();
  const teleport = await source.spell(34);
  sira2.spells.push(teleport, await source.spell(61));
  sira2.character.stats.spells[34] = 10000;
  sira2.character.stats.spells[61] = 10000;
  sira2.stats.level = 30;
  sira2.character.stats.magic.value = 200;
  assert.equal(second.valid(sira2, { kind: 'cast', spell: 34, cell: 14 }), false);
  assert.ok(second.validTarget(sira2, { spell: teleport }, 14));
  const free = second.blinkDestinations(14);
  assert.ok(free.every(cell => cell < 18) && !free.includes(15));
  assert.ok(second.queue(sira2, { kind: 'cast', spell: 34, cell: 14, destination: 2 }));
  const strength = drirr2.stats.attributes[0].value;
  assert.ok(second.queue(drirr2, { kind: 'wait' }));
  second.resolveRound();
  assert.ok(second.events.some(event => event.kind === 'move' && event.actor === 'monster:14' && event.to === 2),
    JSON.stringify(second.events));
  assert.ok(second.queue(sira2, { kind: 'cast', spell: 61, cell: drirr2.cell }));
  second.resolveRound();
  assert.equal(drirr2.stats.attributes[0].value, Math.floor(strength * 150 / 100));
  assert.ok(drirr2.berserk >= second.round - 1);

  tom2.equipment.push({ item: 371, count: 1, charges: 1, slot: 3, data: await source.item(371) });
  tom2.itemSpells.push({ slot: 3, spell: await source.spell(91) });
  const options = second.castOptions(tom2);
  assert.ok(options.some(option => option.item === 3 && option.spell.id === 91));
  const target = second.standing().find(other => other.side === 'monster');
  assert.ok(second.queue(tom2, { kind: 'cast', spell: 91, cell: target.cell, item: 3 }));
  second.resolveRound();
  assert.equal(tom2.equipment.find(entry => entry.slot === 3).charges, 0);
  assert.equal(second.castOptions(tom2).some(option => option.item === 3), false);
});

test('monster spells use class 5 and trap spells lay traps that go off as COMBAT.C does', async () => {
  // MAGIC.C: class 5 holds the monster spells; monster 37 knows all four.
  const game = await gratogel();
  const spirits = await combat.createCombat(source, structuredClone(game), 228, () => .5);
  assert.deepEqual(spirits.at(17).spells.map(spell => spell.id).sort(), [151, 152, 153, 154]);

  const battle = await combat.createCombat(source, game, 100, () => .5);
  const sira = battle.party()[2];
  for (const id of [14, 97, 105]) {
    sira.spells.push(await source.spell(id));
    sira.character.stats.spells[id] = 10000;
  }
  sira.stats.level = 30;
  sira.character.stats.magic.value = 500;
  const skrinn = battle.at(14);
  skrinn.character.stats.health.value = skrinn.stats.health.max = 500;
  battle.at(15).character.stats.health.value = battle.at(15).stats.health.max = 500;
  // Frozen monsters keep their squares, so the traps under them are predictable.
  for (const monster of battle.standing().filter(fighter => fighter.side === 'monster')) monster.frozen = 99;

  // Trap squares are the monster half of the board (COMBAT_MONSTER_MASK), occupied or not.
  assert.ok(battle.validTarget(sira, { spell: await source.spell(97) }, 2));
  assert.equal(battle.validTarget(sira, { spell: await source.spell(97) }, 25), false);
  // A lightning trap stays and hurts whoever stands on it once a round.
  assert.ok(battle.queue(sira, { kind: 'cast', spell: 97, cell: 14 }));
  battle.resolveRound();
  if (!battle.log.some(line => line.endsWith('spustil past!'))) battle.resolveRound();
  assert.ok(battle.log.includes(`${skrinn.character.name} spustil past!`), battle.log.join('\n'));
  assert.ok(skrinn.character.stats.health.value < 500);
  assert.ok(battle.traps.has(14));
  // Remove trap clears the square.
  assert.ok(battle.queue(sira, { kind: 'cast', spell: 105, cell: 14 }));
  battle.resolveRound();
  assert.equal(battle.traps.has(14), false);
  // A thorn trap goes off once and is gone.
  const before = battle.at(15).character.stats.health.value;
  assert.ok(battle.queue(sira, { kind: 'cast', spell: 14, cell: 15 }));
  battle.resolveRound();
  if (battle.traps.has(15)) battle.resolveRound();
  assert.equal(battle.traps.has(15), false);
  assert.ok(battle.at(15).character.stats.health.value < before);
});

test('spell strength, magic resistance and temporary spells follow COMMAG0-3.C', async () => {
  const game = await gratogel();
  const setUp = async () => {
    const battle = await combat.createCombat(source, structuredClone(game), 100, () => .5);
    const sira = battle.party()[2];
    for (const id of [7, 11, 66, 91, 92]) {
      sira.spells.push(await source.spell(id));
      sira.character.stats.spells[id] = 10000;
    }
    sira.stats.level = 30;
    sira.character.stats.magic.value = 500;
    for (const monster of battle.standing().filter(fighter => fighter.side === 'monster')) {
      monster.frozen = 99;
      monster.character.stats.health.value = monster.stats.health.max = 500;
      monster.stats.attributes[6].value = 50;
    }
    return { battle, sira, skrinn: battle.at(14) };
  };
  const cast = (battle, sira, spell, cell) => {
    assert.ok(battle.queue(sira, { kind: 'cast', spell, ...(cell === undefined ? {} : { cell }) }));
    battle.resolveRound();
  };
  // Fire ball loses the resistance; Lightning strike (Do_C3_Spell_2) never checks it.
  let { battle, sira, skrinn } = await setUp();
  cast(battle, sira, 91, 14);
  assert.equal(500 - skrinn.character.stats.health.value, Math.floor(22 * 50 / 100));
  ({ battle, sira, skrinn } = await setUp());
  cast(battle, sira, 92, 14);
  assert.equal(500 - skrinn.character.stats.health.value, 33);
  // Frost crystal and blinding ray pass the resistance check and then act at full strength.
  ({ battle, sira, skrinn } = await setUp());
  skrinn.frozen = 0;
  const round = battle.round;
  cast(battle, sira, 7, 14);
  assert.equal(500 - skrinn.character.stats.health.value, 18);
  assert.equal(skrinn.frozen, round + 3);
  ({ battle, sira, skrinn } = await setUp());
  cast(battle, sira, 11, 14);
  assert.equal(skrinn.blinded, round + 10);
  // Magic shield gives temporary spells that outlast the battle and are not renewed while active.
  ({ battle, sira } = await setUp());
  const tom = battle.party()[0];
  cast(battle, sira, 66, tom.cell);
  assert.deepEqual(tom.temporary.map(spell => [spell.type, spell.strength, spell.steps]), [[1, 100, 480], [2, 100, 480]]);
  tom.temporary[0].strength = 40;
  cast(battle, sira, 66, tom.cell);
  assert.equal(tom.temporary[0].strength, 40);
  battle.result = 'retreat';
  const saved = structuredClone(game);
  await battle.settle(source, saved, false);
  assert.deepEqual(saved.temporarySpells.get(tom.character.id).map(spell => spell.type), [1, 2]);
  const next = await combat.createCombat(source, saved, 100, () => .5);
  assert.equal(next.party()[0].temporary.length, 2);
});

test('attacks, berserk and cursed items follow COMACTS.C, COMBAT.C and PRTLOGIC.C', async () => {
  const game = await gratogel();
  // A cursed item takes its attribute bonus away instead of adding it.
  const tom = game.party[0];
  const ring = { item: 0, count: 1, slot: 0 };
  for (let id = 1; id < 400 && !ring.item; id++) {
    const data = await source.item(id);
    if (data.attributeBonus > 0 && data.attribute === 0) Object.assign(ring, { item: id, bonus: data.attributeBonus });
  }
  const base = (await party.effectiveStats(source, tom)).attributes[0].value;
  const plain = { ...tom, equipment: [...tom.equipment, { item: ring.item, count: 1, slot: 15 }] };
  const cursed = { ...tom, equipment: [...tom.equipment, { item: ring.item, count: 1, slot: 15, flags: 4 }] };
  assert.equal((await party.effectiveStats(source, plain)).attributes[0].value, base + ring.bonus);
  assert.equal((await party.effectiveStats(source, cursed)).attributes[0].value, base - ring.bonus);

  // Berserk scales the character's own values by 150 % and back by 100/150; an odd strength loses a point.
  const battle = await combat.createCombat(source, structuredClone(game), 100, () => .5);
  const [, drirr, sira] = battle.party();
  sira.spells.push(await source.spell(61));
  sira.character.stats.spells[61] = 10000;
  sira.stats.level = 30;
  sira.character.stats.magic.value = 500;
  const own = drirr.character.stats.attributes[0];
  drirr.stats.attributes[0].value += 51 - own.value;
  own.value = 51;
  assert.ok(battle.queue(sira, { kind: 'cast', spell: 61, cell: drirr.cell }));
  battle.resolveRound();
  assert.equal(own.value, 76);
  battle.result = 'retreat';
  const after = structuredClone(game);
  await battle.settle(source, after, false);
  assert.equal(after.party.find(member => member.id === drirr.character.id).stats.attributes[0].value, 50);

  // Blindness from before the battle halves the attack skill like the spell does.
  const blind = await combat.createCombat(source, structuredClone(game), 100, () => .7);
  const fighter = blind.party()[0];
  fighter.stats.skills[0].value = 100;
  fighter.character.stats.conditions |= 1 << 7;
  for (const monster of blind.standing().filter(other => other.side === 'monster')) monster.frozen = 99;
  const target = blind.standing().find(other => other.side === 'monster');
  fighter.cell = target.cell + 6;
  assert.ok(blind.queue(fighter, { kind: 'melee', cell: target.cell }));
  blind.resolveRound();
  assert.ok(blind.log.includes('Minul cíl.'), blind.log.join('\n'));
});

test('monsters decide as MONLOGIC.C: courage, retreat, flight, advance and class 5 spells', async () => {
  const game = await gratogel();
  const fresh = async (random = () => .5) => {
    const battle = await combat.createCombat(source, structuredClone(game), 100, random);
    for (const fighter of battle.party()) battle.queue(fighter, { kind: 'wait' });
    return { battle, skrinn: battle.at(14), other: battle.at(15) };
  };
  const moves = (battle, fighter) => battle.events.filter(event => event.kind === 'move' && event.actor === fighter.key);

  // Default_decider: danger (fallen monsters and lost LP) at or above courage means a defensive step back.
  let { battle, skrinn, other } = await fresh();
  other.frozen = 99;
  skrinn.morale = 0;
  battle.resolveRound();
  assert.ok(moves(battle, skrinn).some(event => Math.floor(event.to / 6) < 2), JSON.stringify(battle.events));
  // From the top row a frightened monster flees.
  ({ battle, skrinn, other } = await fresh());
  other.frozen = 99;
  skrinn.morale = 0;
  skrinn.cell = 2;
  battle.resolveRound();
  assert.ok(battle.events.some(event => event.kind === 'flee' && event.actor === skrinn.key));
  // A brave monster without an enemy in reach walks towards the party, into row 3 if needed.
  ({ battle, skrinn, other } = await fresh());
  battle.party().forEach((fighter, index) => { fighter.cell = 24 + index; });
  other.frozen = 99;
  skrinn.morale = 100;
  battle.resolveRound();
  assert.ok(moves(battle, skrinn).some(event => Math.floor(event.to / 6) === 3), JSON.stringify(battle.events));

  // Monster 37 casts from its first spell class, class 5 (MAGIC.C Spells_per_class).
  const spirits = await combat.createCombat(source, structuredClone(game), 228, () => 0);
  for (const fighter of spirits.party()) spirits.queue(fighter, { kind: 'wait' });
  spirits.resolveRound();
  const cast = spirits.events.find(event => event.kind === 'cast');
  assert.ok(cast && ['Panika', 'Jedovatý vánek', 'Dráždění', 'Morový vánek'].includes(cast.spell), JSON.stringify(spirits.events));
});

test('Argim’s original event transitions only after victory; fleeing and defeat leave the story branch closed', async () => {
  const temple = await map.loadWorld(source, 122);
  const target = { x: 80, y: 11, yaw: Math.PI / 2 };
  const position = { ...target, x: 81 };
  assert.ok(map.canStand(temple, 80.5, 10.5, .16));
  for (const expected of ['victory', 'retreat', 'defeat']) {
    const game = expected === 'defeat' ? await startOriginalGame(source) : await gratogel();
    game.events.disabledNpcs = new Set(['122:15']);
    const adventureInTemple = adventure(temple, game.events);
    let battle;
    const confirmations = [];
    await adventureInTemple.act(target.x, target.y, events.MANIPULATE, { position, effects: {
      activeMember: id => game.party[0].id === id,
      changeCharacter: data => party.applyCharacterChange(source, game, data),
      async confirm(id) {
        confirmations.push(id);
        return true;
      },
      async encounter(group, background) {
        assert.deepEqual([group, background], [181, 11]);
        assert.equal(game.party[0].stats.health.value, 4);
        battle = await combat.createCombat(source, game, group, () => .15);
        const [tom, drirr, sira] = battle.party();
        assert.equal(battle.at(14).character.name, 'Argim');
        if (expected === 'victory') {
          assert.ok(battle.arrange(drirr, 20));
          assert.ok(battle.arrange(tom, 24));
          assert.ok(battle.queue(sira, { kind: 'cast', spell: 6, cell: 14 }));
          playOffensively(battle);
        } else if (expected === 'retreat') {
          assert.ok(battle.arrange(tom, 24));
          for (const fighter of battle.party()) assert.ok(battle.queue(fighter, { kind: 'flee' }));
          battle.resolveRound();
        } else for (let round = 0; round < 20 && !battle.result; round++) battle.resolveRound();
        assert.equal(battle.result, expected);
        await battle.settle(source, game, true);
        return battle.result;
      },
    } });
    assert.deepEqual(confirmations, [47]);
    if (expected === 'victory') {
      assert.deepEqual(adventureInTemple.exit, { id: 164, ...position });
      assert.ok(game.events.switches.has(564));
      assert.ok(game.events.disabledNpcs.has('164:15'));
      assert.equal(game.party[2].stats.magic.value, 2);
    } else {
      assert.equal(adventureInTemple.exit, undefined);
      assert.equal(game.events.switches.has(564), false);
      assert.equal(game.events.disabledNpcs.has('164:15'), false);
      assert.equal(game.party[0].stats.health.value, expected === 'defeat' ? 0 : 4);
      assert.equal(game.party[0].stats.conditions & 1, expected === 'defeat' ? 1 : 0);
    }
  }
});

test('a defeated original monster can award items and resources from its sheet', async () => {
  const game = await gratogel();
  await party.recruit(source, game, 10);
  const gold = party.partyTotal(game, 'gold'), rations = party.partyTotal(game, 'rations');
  const battle = await combat.createCombat(source, game, 183, () => .001);
  const siobhan = battle.party().find(fighter => fighter.character.id === 10);
  const foe = battle.standing().find(fighter => fighter.side === 'monster');
  assert.ok(battle.arrange(siobhan, 18 + foe.cell % 6));
  playOffensively(battle);
  assert.equal(battle.result, 'victory');
  assert.equal(battle.spoils().loot.gold, 20);
  assert.equal(battle.spoils().loot.rations, 1);
  assert.equal(await battle.settle(source, game, true), true);
  assert.equal(game.events.inventory.get(35), 1);
  assert.equal(game.events.inventory.get(69), 1);
  assert.equal(party.partyTotal(game, 'gold'), gold + 20);
  assert.equal(party.partyTotal(game, 'rations'), rations + 1);
});

test('a real bow consumes compatible equipped arrows even on a miss, and the expenditure survives retreat', async () => {
  const game = await startOriginalGame(source);
  const tom = game.party[0];
  party.storePacket(game.events, { item: 37, count: 1 });
  party.storePacket(game.events, { item: 40, count: 2 });
  await party.equip(source, game, tom, { item: 37, count: 1 });
  let battle = await combat.createCombat(source, game, 100, () => .99);
  assert.equal(battle.valid(battle.party()[0], { kind: 'ranged', cell: 14 }), false);
  await party.equip(source, game, tom, { item: 40, count: 2 });
  battle = await combat.createCombat(source, game, 100, () => .99);
  const archer = battle.party()[0];
  // The Skrinns may step into row 3 (COMBAT_MONSTER_MASK); frozen they stay targets for the arrows.
  for (const monster of battle.standing().filter(fighter => fighter.side === 'monster')) monster.frozen = 99;
  assert.ok(battle.arrange(archer, 24));
  assert.ok(battle.queue(archer, { kind: 'ranged', cell: 14 }));
  battle.resolveRound();
  assert.match(battle.log.join('\n'), /malý luk[\s\S]*Minul cíl/);
  assert.ok(battle.queue(archer, { kind: 'flee' }));
  battle.resolveRound();
  assert.equal(battle.result, 'retreat');
  await battle.settle(source, game, true);
  assert.equal(tom.equipment.find(packet => packet.item === 40).count, 1);
  assert.equal(game.events.inventory.has(40), false);
});

test('personal backpacks keep their layout over the shared item pool through equip, transfer and discard', async () => {
  const game = await startOriginalGame(source);
  await party.recruit(source, game, 3);
  const [tom, drirr] = game.party;
  const layout = await party.arrangeBackpacks(source, game);
  assert.equal(layout.get(tom.id).length, 24);
  const own = layout.get(drirr.id).filter(packet => packet.item).length;
  assert.ok(own > 0, 'Drirr keeps his original backpack');
  assert.equal(layout.get(tom.id).filter(packet => packet.item).length, 0);

  const clothes = tom.equipment.find(packet => packet.slot === 4).item;
  await party.unequipTo(source, game, tom, 4, { member: tom.id, slot: 5 });
  assert.equal(game.events.backpacks.get(tom.id)[5].item, clothes);
  assert.equal(game.events.inventory.get(clothes), 1);

  await party.giveItem(source, game, { member: tom.id, slot: 5 }, drirr.id);
  assert.equal(game.events.backpacks.get(tom.id)[5].item, 0);
  const given = game.events.backpacks.get(drirr.id).findIndex(packet => packet.item === clothes);
  assert.ok(given >= 0);
  await party.moveItem(source, game, { member: drirr.id, slot: given }, { member: tom.id, slot: 0 });
  await party.equipFromBackpack(source, game, tom, { member: tom.id, slot: 0 });
  assert.equal(tom.equipment.find(packet => packet.slot === 4).item, clothes);
  assert.equal(game.events.inventory.has(clothes), false);
  assert.equal(game.events.backpacks.get(tom.id)[0].item, 0);

  party.storePacket(game.events, { item: 82, count: 1 });
  await party.arrangeBackpacks(source, game);
  assert.equal(game.events.backpacks.get(tom.id)[0].item, 82, 'new items go to the leader first');
  const restored = structuredClone(game);
  assert.deepEqual(restored.events.backpacks, game.events.backpacks);
  await party.discardItem(source, game, { member: tom.id, slot: 0 });
  assert.equal(game.events.inventory.has(82), false);
  assert.equal(game.events.backpacks.get(drirr.id).filter(packet => packet.item).length, own);
});

test('part of a stack moves between backpack slots, members and a chest, leaving the rest in place', async () => {
  const game = await startOriginalGame(source);
  await party.recruit(source, game, 3);
  const [tom, drirr] = game.party;
  assert.ok((await source.item(40)).stackable);
  party.storePacket(game.events, { item: 40, count: 10 });
  await party.arrangeBackpacks(source, game);
  const pack = () => game.events.backpacks.get(tom.id);
  const from = pack().findIndex(packet => packet.item === 40);
  const free = pack().findIndex(packet => !packet.item);
  await party.moveItem(source, game, { member: tom.id, slot: from }, { member: tom.id, slot: free }, 3);
  assert.deepEqual([pack()[from].count, pack()[free].count], [7, 3]);
  await party.giveItem(source, game, { member: tom.id, slot: from }, drirr.id, 2);
  assert.equal(pack()[from].count, 5);
  assert.equal(game.events.backpacks.get(drirr.id).find(packet => packet.item === 40).count, 2);

  const chest = { slots: party.backpackSlots([]), gold: 0, rations: 0 };
  await party.putInChest(source, game, chest, { member: tom.id, slot: from }, 0, 4);
  assert.deepEqual([pack()[from].count, chest.slots[0].count], [1, 4]);
  await party.moveInChest(source, chest, 0, 1, 1);
  await party.takeFromChestTo(source, game, chest, 0, tom.id, 2);
  assert.deepEqual(chest.slots.slice(0, 2).map(packet => packet.count), [1, 1]);
  assert.equal(game.events.inventory.get(40), 8);
  const occupied = game.events.backpacks.get(drirr.id).findIndex(packet => packet.item && packet.item !== 40);
  assert.ok(occupied >= 0);
  await assert.rejects(party.moveItem(source, game, { member: tom.id, slot: free }, { member: drirr.id, slot: occupied }, 1),
    /nic nevejde/);
});

test('locks, traps, triggering NPCs and departing members follow the DOS event handlers', async () => {
  const block = (bytes, next = 0xffff) => ({ data: Uint8Array.from(bytes), next });
  const door = { id: 999, events: { zones: [], chains: [0, 3], blocks: [
    block([2, 50, 85, 0, 255, 255, 103, 0, 2, 0], 1),
    block([13, 0, 1, 0, 0, 0, 10, 0, 0, 0]),
    block([13, 0, 1, 0, 0, 0, 11, 0, 0, 0]),
    block([12, 14, 0, 0, 0, 0, 5, 0, 0xff, 0xff], 4),
    block([13, 0, 1, 0, 0, 0, 20, 0, 0, 0]),
  ] } };
  const open = async (outcome, given) => {
    const progress = given ?? (await startOriginalGame(source)).events;
    const calls = [];
    await new events.MapEventState(progress).run(door, 0, { x: 1, y: 1, yaw: 0 }, {
      async lock(lock) { calls.push(lock); return outcome; }, async text() {}, sound() {},
    });
    return { progress, calls };
  };
  const trapped = await open('trap');
  assert.deepEqual(trapped.calls, [{ kind: 'door', percentage: 50, key: 85, trap: true, text: undefined }]);
  assert.ok(trapped.progress.switches.has(11));
  assert.equal(trapped.progress.openDoors.has(103), false);
  const picked = await open('picked');
  assert.ok(picked.progress.switches.has(10) && picked.progress.openDoors.has(103));
  const again = await open('trap', picked.progress);
  assert.deepEqual(again.calls, [], 'an opened door does not ask again');

  for (const [npc, expected] of [[5, true], [4, false]]) {
    const progress = (await startOriginalGame(source)).events;
    await new events.MapEventState(progress).run(door, 3, { x: 1, y: 1, yaw: 0 }, { async text() {}, sound() {} },
      { x: 1, y: 1, trigger: events.NPC_STEP, npc });
    assert.equal(progress.switches.has(20), expected);
  }

  const game = await startOriginalGame(source);
  await party.recruit(source, game, 3);
  const [tom, drirr] = game.party;
  const health = tom.stats.health.value;
  const unlucky = await party.springTrap(source, game, Uint8Array.from([6, 1, 0xff, 1, 0, 0, 10, 0, 0xff, 0xff]), () => .99);
  assert.equal(unlucky.success, true);
  assert.ok(tom.stats.conditions & 2 && drirr.stats.conditions & 2);
  assert.ok(health - tom.stats.health.value >= 5 && health - tom.stats.health.value <= 10);
  const lucky = await party.springTrap(source, game, Uint8Array.from([6, 2, 0xff, 0, 0, 0, 10, 0, 0xff, 0xff]), () => 0);
  assert.deepEqual(lucky.lucky, ['Tom']);

  await party.arrangeBackpacks(source, game);
  const carried = game.events.backpacks.get(drirr.id).filter(packet => packet.item);
  (game.events.disabledNpcs ??= new Set()).add('219:31');
  assert.ok(await party.dismissMember(source, game, drirr.id, 1, 20959));
  assert.deepEqual(game.party.map(member => member.id), [tom.id]);
  for (const packet of carried) assert.equal(game.events.inventory.has(packet.item), false);
  assert.equal(game.events.disabledNpcs.has('219:31'), false);
  assert.equal(await party.dismissMember(source, game, tom.id, 0, 0xffff), false, 'the last member stays');

  // PRTLOGIC.C Remove_party_member: a leaving leader is replaced before the items window opens on the new one.
  const steps = [];
  const distribute = async () => { steps.push(['items', party.partyLeader(departure).id]); };
  const chooseLeader = async () => { steps.push(['leader']); };
  const departure = await startOriginalGame(source);
  await party.recruit(source, departure, 3);
  const [first, second] = departure.party;
  departure.activeMember = second.id;
  assert.ok(await party.dismissMember(source, departure, second.id, 0, 0xffff, distribute, chooseLeader));
  assert.deepEqual(steps, [['leader'], ['items', first.id]]);
  steps.length = 0;
  await party.recruit(source, departure, 3);
  assert.ok(await party.dismissMember(source, departure, second.id, 0, 0xffff, distribute, chooseLeader));
  assert.deepEqual(steps.map(([step]) => step), ['items'], 'another member leaving keeps the leader');
});

test('a DOS save header, bit arrays, map changes and embedded party sheets convert to the web state', async () => {
  const { importDosSave } = await moduleFrom('dos-save');
  const u16 = value => Buffer.from([value & 255, value >> 8]);
  const u32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
  // Each embedded archive starts with its size, category and range.
  const xld = (category, range, entries = []) => {
    const archive = Buffer.concat([Buffer.from('XLD0I\0', 'latin1'), u16(entries.length),
      ...entries.map(entry => u32(entry.length)), ...entries]);
    return Buffer.concat([u32(archive.length), u16(category), u16(range), archive]);
  };
  const flag = (offset, bit) => { header[offset + (bit >> 3)] |= 1 << (bit & 7); };
  const header = Buffer.alloc(0x5b8c);
  header.writeUInt16LE(2, 4);
  header.writeUInt16LE(13, 6);
  header.writeUInt16LE(30, 8);
  header.writeUInt16LE(300, 0xa);
  header.writeUInt16LE(31, 0xc);
  header.writeUInt16LE(76, 0xe);
  header[0x10] = 1;
  header[0x196] = 1;
  header.writeUInt16LE(5, 0x1aa);
  flag(0x272, 19);
  flag(0x2f2, (300 - 1) * 250 + 4);
  flag(0x4172, (300 - 1) * 96 + 7);
  flag(0x5a0f, 103);
  header[0x5a8c + 143] = 39;
  const name = Buffer.from('TORONTO', 'latin1');
  const save = Buffer.concat([
    u16(name.length), u16(0), name, u32(0x25051971), u32(138), header,
    Buffer.alloc(0x2c + 96 * 128 + 0x8c0),
    u32(10), u16(1), Buffer.from([10, 12, 1, 0, ...u16(5), ...u16(300)]),
    u32(2), u16(0), u32(2), u16(0),
    xld(0x11, 0, [Buffer.from(await source.entry('INITIAL/PRTCHAR', 1))]), xld(0x11, 1), xld(0x11, 2),
    xld(0x1b, 1), xld(0x1b, 2), xld(0x1b, 3),
    xld(0x21, 0), xld(0x21, 1), xld(0x21, 2), xld(0x21, 5),
    xld(0x22, 0), xld(0x22, 1), xld(0x22, 2),
    xld(0x23, 0), xld(0x23, 1), xld(0x23, 2),
  ]);
  const { name: title, state } = await importDosSave(source, new Uint8Array(save));
  assert.equal(title, 'TORONTO');
  assert.deepEqual(state.location, { mapId: 300, x: 30.5, z: 75.5, yaw: -Math.PI / 2, pitch: 0 });
  assert.deepEqual([state.events.day, state.events.hour, state.events.clockStep, state.events.campHours], [3, 13, 24, 5]);
  assert.deepEqual(state.party.map(member => member.name), ['Tom']);
  assert.ok(state.events.switches.has(19) && state.events.disabledChains.has('300:4'));
  assert.ok(state.events.disabledNpcs.has('300:7') && state.events.openDoors.has(103));
  assert.equal(state.events.counters.get(143), 39);
  assert.equal(state.permanentChanges.get('300:10:12:1').value, 5);
  await assert.rejects(importDosSave(source, new Uint8Array(save.subarray(0, 40))));
});

test('real DOS saves from Toronto and Maini import with their party, flags, counters and map changes',
  { skip: !existsSync('tests/fixtures/dos-saves/save.003') && 'needs the DOS saves in tests/fixtures/dos-saves' }, async () => {
  const { importDosSave } = await moduleFrom('dos-save');
  const load = async name => importDosSave(source, new Uint8Array(readFileSync(`tests/fixtures/dos-saves/${name}`)));

  const toronto = await load('save.100');
  assert.equal(toronto.name, 'Temporary saved game');
  assert.deepEqual(toronto.state.location, { mapId: 300, x: 34.5, z: 74.5, yaw: -1.5 * Math.PI, pitch: 0 });
  assert.deepEqual(toronto.state.party.map(member => [member.name, member.stats.level, member.stats.health.max]), [['Tom', 3, 12]]);

  // Saved on day 20 in Beloveno after the shrine: the Maini chapter counter and the changed event sets agree.
  const maini = await load('save.003');
  assert.equal(maini.name, 'Maine');
  assert.equal(maini.state.location.mapId, 256);
  // In a 3D map the exact position and camera angle come from Party_data.Player_X/Z and Camera_angle.
  assert.deepEqual([maini.state.location.x, maini.state.location.z], [23.5, 9.5703125]);
  assert.ok(Math.abs(maini.state.location.yaw - 2.8014) < 1e-4);
  assert.deepEqual([maini.state.events.day, maini.state.events.hour], [20, 17]);
  assert.deepEqual(maini.state.party.map(member => member.name), ['Tom', 'Rainer', 'Drirr', 'Sira', 'Mellthas', 'Khunag']);
  assert.deepEqual([...maini.state.formation], [[1, 2], [2, 8], [3, 3], [4, 9], [5, 10], [9, 7]]);
  assert.equal(maini.state.events.counters.get(225), 8);
  assert.ok([412, 413, 414, 415, 416, 417].every(id => maini.state.events.switches.has(id)));
  assert.equal(maini.state.events.npcEventSets.get('115:0'), 117);
  assert.equal(maini.state.events.npcEventSets.get('220:0'), 228);
  assert.ok(maini.state.permanentChanges.size > 0 && maini.state.events.lootedChests.size > 0);
  // A block change (Type 9, Sub_type = layers) is kept: the opened Jirinaar door on map 111 gets its frame overlays.
  assert.equal(maini.state.permanentChanges.get('111:29:58:1')?.value, 2139);

  // The saved horizon is ignored: DOS 1.38 shows a loaded game at the labyrinth's horizon.
  const tilted = readFileSync('tests/fixtures/dos-saves/save.003');
  const header = 12 + tilted.readUInt16LE(0);
  tilted.writeUInt16LE(165, header + 0xbc);
  tilted.writeInt16LE(-48, header + 0xbe);
  tilted.writeInt16LE(18, header + 0x16);
  tilted.writeInt16LE(25, header + 0x18);
  const imported = await importDosSave(source, tilted);
  assert.deepEqual(imported.state.location, maini.state.location);
  // MAGIC.C Update_temporary_spells counts the saved duration in hours.
  assert.deepEqual(imported.state.temporarySpells.get(1)[0], { type: 0, steps: 18 * party.STEPS_PER_HOUR, strength: 25 });
  // GAMETIME.C Next_hour takes an hour off on every full hour: the spell ends on the 18th one.
  const toEighteenth = 18 * party.STEPS_PER_HOUR - (imported.state.events.clockStep ?? 0);
  party.advanceTime(imported.state, toEighteenth - 1);
  assert.equal(imported.state.temporarySpells.has(1), true);
  party.advanceTime(imported.state, 1);
  assert.equal(imported.state.temporarySpells.has(1), false);
  // DOS saves 12 and 13: a Magic shield of strength 3 (one hour) cast at 8:26 is gone at 9:00, not at 9:26.
  const shielded = structuredClone(imported.state);
  shielded.events.hour = 8;
  shielded.events.clockStep = 21;
  shielded.temporarySpells = new Map([[5, [{ type: 1, strength: 3, steps: party.STEPS_PER_HOUR }]]]);
  party.advanceTime(shielded, party.STEPS_PER_HOUR - 21 - 1);
  assert.equal(shielded.temporarySpells.has(5), true);
  party.advanceTime(shielded, 1);
  assert.deepEqual([shielded.events.hour, shielded.temporarySpells.has(5)], [9, false]);
});

test('custom battle formation follows character IDs after a leader change and fills free cells for recruits', async () => {
  const game = await gratogel();
  const [tom, drirr, sira] = game.party;
  game.formation = new Map([[tom.id, 11], [sira.id, 0]]);
  game.party = [sira, tom, drirr];
  const battle = await combat.createCombat(source, structuredClone(game), 100, () => .5);
  assert.deepEqual(battle.party().map(actor => [actor.character.id, actor.cell]), [
    [sira.id, 18], [tom.id, 29], [drirr.id, 28],
  ]);
});

function campaign(game, { accept = true, escort = true, ...options } = {}) {
  const wrinn = ['answer:10', 'answer:10', accept ? 'answer:10' : 'answer:11', ...(accept ? ['answer:10', 'answer:10'] : [])];
  return createCampaign({ source, events, map, npcs, party, tiles, movement, converse, runScript, readPicture, places }, game, {
    ...options, answers: { 104: wrinn, ...options.answers }, confirm: id => id === 27 ? escort : options.confirm?.(id) ?? true,
  });
}

async function departToronto() {
  const game = await startOriginalGame(source);
  const route = campaign(game);
  await route.enter(300, { x: 31, y: 76, yaw: -Math.PI / 2 });
  await route.wait(14, false);
  assert.equal(route.world.map.id, 300);
  assert.match(route.lines.at(-1), /výzvu ignorovat/);
  assert.ok(game.events.switches.has(587));
  await route.wait(2, true);
  return { game, route };
}

async function passWrinn(clan) {
  await clan.travel(66, 41);
  await clan.act(66, 42, events.MANIPULATE);
  await clan.travel(33, 40);
}

test('Toronto announcements can be declined and then accepted; the original flight brings Rainer into the saved party', async () => {
  const { game, route } = await departToronto();
  assert.deepEqual(route.chapters, [300, 165, 166, 111]);
  assert.deepEqual(route.scripts, [3, 4, 5, 6]);
  assert.match(route.lines.join('\n'), /se uzdravil a naučil se základům jazyka Iskai/);
  assert.deepEqual(route.position, { x: 69, y: 34, yaw: -Math.PI });
  assert.deepEqual(game.party.map(member => [member.name, member.stats.languages]), [['Tom', 3], ['Rainer', 3]]);
  assert.deepEqual([route.pictures[0].image.width, route.pictures[0].image.height], [360, 192]);
  assert.deepEqual(route.diagnostics, []);

  const restored = structuredClone(game);
  const resumed = campaign(restored);
  await resumed.enter(111, route.position, true);
  assert.deepEqual(resumed.scripts, []);
  assert.equal(restored.party[1].id, 2);
  assert.deepEqual(restored.location, game.location);
});

test('the shuttle wreck cellar yields the chronometer, ammunition, medicine, the wreck chests and food, and the party escapes the cave-in', async () => {
  seedRandom(27);
  const { game, route: landing } = await departToronto();
  const fights = [], fightLoot = [0, 0];
  const route = campaign(game, {
    async encounter(group, _background, npc) {
      assert.equal(npc.map, 123);
      const battle = await combat.createCombat(source, game, group, Math.random);
      overpower(battle);
      assert.equal(battle.result, 'victory');
      const loot = [party.partyTotal(game, 'gold'), party.partyTotal(game, 'rations')];
      await battle.settle(source, game, true, npc);
      fightLoot[0] += party.partyTotal(game, 'gold') - loot[0];
      fightLoot[1] += party.partyTotal(game, 'rations') - loot[1];
      fights.push(group);
      return battle.result;
    },
  });
  await route.enter(111, landing.position, true);
  await route.travel(34, 70);
  assert.equal(route.world.map.id, 123);
  assert.deepEqual([route.position.x, route.position.y], [8, 4]);

  await route.travel(9, 24);
  await route.act(9, 25, events.MANIPULATE);
  assert.equal(game.events.inventory.get(266), 1);
  assert.ok(game.events.switches.has(554));
  await route.act(9, 25, events.MANIPULATE);
  assert.equal(game.events.inventory.get(266), 1);

  await route.travel(18, 23);
  await route.act(18, 24, events.MANIPULATE);
  await route.travel(26, 19);
  await route.act(26, 20, events.MANIPULATE);
  assert.equal(game.events.inventory.get(289), 10);
  assert.equal(game.events.inventory.get(291), 4);

  await route.travel(28, 21);
  const found = /našel něco použitelného v této truhle/;
  const linesBefore = route.lines.length;
  await route.act(28, 22, events.MANIPULATE);
  assert.equal(game.events.inventory.get(267), 1);
  assert.match(route.lines.slice(linesBefore).join('\n'), found, 'the first chest of the wreck says something was found');
  assert.ok(game.events.switches.has(556) && game.events.switches.has(79));

  // The rest of the cellar: the wreck's chests (only the first one opened announces the find, switch 556), the junk
  // pile under the rubbish and the vases of preserved food; examining a chest only names it. The east part comes
  // first: the way back west leads over the cave-in.
  const reachNext = async (x, y) => {
    const near = [[0, 1], [0, -1], [-1, 0], [1, 0]].map(([dx, dy]) => [x + dx, y + dy])
      .filter(([nx, ny]) => map.canStand(route.world, nx - 0.5, ny - 0.5, 0.16))
      .sort((a, b) => Math.hypot(a[0] - route.position.x, a[1] - route.position.y) - Math.hypot(b[0] - route.position.x, b[1] - route.position.y));
    assert.ok(near.length, `no side of ${x},${y} to stand on`);
    await route.travel(...near[0]);
  };
  const totals = () => [party.partyTotal(game, 'gold') - fightLoot[0], party.partyTotal(game, 'rations') - fightLoot[1]];
  const [goldBefore, rationsBefore] = totals();
  const openAll = async (squares, check) => {
    for (const [x, y] of squares) {
      await reachNext(x, y);
      const mark = route.lines.length;
      await route.act(x, y, events.MANIPULATE);
      check(route.lines.slice(mark).join('\n'), `${x},${y}`);
    }
  };
  const afterFirstFind = (lines, at) => assert.doesNotMatch(lines, found, `${at} after the first find`);
  // A vase opens without a word; only examining it tells of the food.
  const vase = (lines, at) => assert.equal(lines, '', `vase ${at}`);
  await reachNext(24, 19);
  const arrows = game.events.inventory.get(40) ?? 0;
  let mark = route.lines.length;
  await route.act(24, 19, events.EXAMINE);
  assert.deepEqual(route.lines.slice(mark), ['Truhla.']);
  assert.equal(game.events.inventory.get(40) ?? 0, arrows, 'examining leaves the chest closed');
  await openAll([[24, 19], [28, 18], [17, 17]], afterFirstFind);
  await reachNext(26, 17);
  mark = route.lines.length;
  await route.act(26, 17, events.EXAMINE);
  assert.deepEqual(route.lines.slice(mark), ['V této váze bylo nalezeno trvanlivé jídlo.']);
  await openAll([[26, 17], [27, 17]], vase);

  await route.travel(15, 28);
  assert.ok(game.events.switches.has(557));
  assert.match(route.lines.join('\n'), /Zeď za skupinou spadla/);
  assert.equal(map.canStand(route.world, 13.5, 28.5, 0.16), false);
  await route.travel(25, 40);
  assert.deepEqual([route.position.x, route.position.y], [25, 40]);
  await route.travel(15, 29);
  await route.act(14, 29, events.USE_ITEM, 267);
  assert.match(route.lines.at(-1), /Zeď se sesunula a vytvořila průchod/);
  assert.equal(map.canStand(route.world, 13.5, 28.5, 0.16), true);
  assert.ok(fights.length > 0);

  await openAll([[19, 7], [17, 9]], afterFirstFind);
  for (const [item, count] of [[16, 1], [26, 1], [101, 1], [40, 10], [55, 1], [76, 4], [14, 1], [10, 1], [69, 1], [77, 6]]) {
    assert.ok((game.events.inventory.get(item) ?? 0) >= count, `item ${item} ×${count}`);
  }
  await openAll([[14, 4]], lines => assert.equal(lines, 'Pod starými věcmi je něco zajímavého!'));
  for (const item of [144, 130, 151]) assert.ok((game.events.inventory.get(item) ?? 0) >= 1, `junk pile item ${item}`);
  await openAll([[11, 3], [10, 11], [15, 23]], vase);
  const [goldAfter, rationsAfter] = totals();
  assert.equal(goldAfter - goldBefore, 85 + 160 + 530, 'gold of chests 107–109');
  assert.equal(rationsAfter - rationsBefore, 14 + 20 + 16 + 22 + 10, 'rations of vases 116–120');
  // An emptied chest gives nothing again.
  const before = game.events.inventory.get(16);
  await openAll([[17, 9]], () => {});
  assert.deepEqual(totals(), [goldAfter, rationsAfter]);
  assert.equal(game.events.inventory.get(16), before);

  await route.travel(8, 3);
  assert.deepEqual(route.chapters.slice(-3), [111, 123, 111]);
  assert.deepEqual([route.position.x, route.position.y], [33, 66]);
  assert.deepEqual(route.diagnostics, []);
});

test('a party member cuts into a conversation in his own window and known words are listed once, in order', async () => {
  const wrinn = await npcs.readNpcCharacter(source, 104);
  assert.equal(wrinn.name, 'Sebai-Li Wrinn');
  const { events: progress } = await startOriginalGame(source);
  const interjections = [];
  let topics;
  await converse(source, wrinn, progress, {
    async present(_text, choices) {
      if (!choices.length) return '';
      // The first answer each time until the standard entries come; then the word window once, then goodbye.
      if (choices.some(choice => choice.value === 'default:0')) {
        if (!topics) return 'default:0';
        return 'default:4';
      }
      return choices[0].value;
    },
    async interject(text, speaker) { interjections.push({ text: textOf(text), speaker }); },
    async topics(words) { topics = words.map(word => word.label); return ''; },
    async items() { return ''; },
    hasMember: id => id === 1 || id === 2,
  });
  assert.deepEqual(interjections.map(entry => entry.speaker), [{ member: 2 }, { member: 1 }]);
  assert.match(interjections[0].text, /^"Můj bože, Driscoll!/);
  assert.match(interjections[1].text, /^"Já vím!/);
  assert.deepEqual(topics, [...new Set(topics)]);
  assert.deepEqual(topics, [...topics].sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  assert.ok(topics.includes('council') && topics.includes('Chosen'));
});

test('Zirr in the House of the Winds pours zoomi: the trap of his conversation makes the active member drunk', async () => {
  const { events: progress } = await startOriginalGame(source);
  const zirr = await npcs.readNpcCharacter(source, 144, progress);
  assert.equal(zirr.name, 'Zirr');
  const traps = [];
  // Co víš o...? → "drink" → the first answer (try it) → goodbye.
  const steps = ['default:0', 'first', 'first'];
  await converse(source, zirr, progress, {
    async present(_text, choices) {
      const step = steps.shift();
      return step === 'first' ? choices[0]?.value ?? '' : step ?? (choices.some(choice => choice.value === 'default:4') ? 'default:4' : '');
    },
    async topics(_words, lookup) { return String(lookup('drink')); },
    async items() { return ''; },
    async trap(data) { traps.push([...data]); return true; },
    mapId: () => 121,
  });
  // EVENTS.C Trap_event: condition 6 (drunk), both sexes, the active member.
  assert.deepEqual(traps, [[6, 6, 3, 0, 0, 0, 0, 0, 0, 0]]);
});

test('a conversation turns NPCs and chains off on the current map (number 0) and runs on past an action block', async () => {
  // A made-up event set 9999: start → NPC 3 off and chain 2 off on the current map → a nested action → a text.
  const block = (bytes, next) => [...bytes, next & 255, next >> 8];
  const blocks = [
    block([14, 6, 1, 0, 0, 0, 0, 0, 0, 0], 1),
    block([13, 4, 1, 3, 0, 0, 0, 0, 0, 0], 2),
    block([13, 1, 1, 2, 0, 0, 0, 0, 0, 0], 3),
    block([14, 0, 1, 0, 0, 0, 200, 0, 0, 0], 4),
    block([4, 0, 0, 0, 0, 0, 0, 0, 0, 0], 0xffff),
  ];
  const set = Uint8Array.from([1, 0, blocks.length, 0, 0, 0, ...blocks.flat()]);
  const text = [...Buffer.from('"Hotovo."', 'latin1')];
  const texts = Uint8Array.from([1, 0, text.length, 0, ...text]);
  const fake = Object.create(source);
  fake.entry = (archive, id) => id === 9999 && archive === 'EVNTSET' ? Promise.resolve(set)
    : id === 9999 && archive === 'ENGLISH/EVNTTXT' ? Promise.resolve(texts) : source.entry(archive, id);
  const { events: progress } = await startOriginalGame(source);
  const said = [], diagnostics = [];
  await converse(fake, { id: 9999, sets: [9999], name: 'Test' }, progress, {
    async present(spoken) { said.push(textOf(spoken)); return ''; },
    async topics() { return ''; }, async items() { return ''; },
    mapId: () => 121,
    diagnostic: message => diagnostics.push(message),
  });
  assert.deepEqual(diagnostics, []);
  assert.ok(progress.disabledNpcs?.has('121:3'));
  assert.ok(progress.disabledChains.has('121:2'));
  assert.ok(said.includes('"Hotovo."'), JSON.stringify(said));
});

test('Giria guides the party to Wrinn and the original dialogue branches reach Jirinaar with or without a key', async () => {
  const { game, route } = await departToronto();
  for (const accept of [true, false]) {
    const restored = structuredClone(game);
    const clan = campaign(restored, { accept });
    await clan.enter(111, route.position, true);
    await passWrinn(clan);
    assert.deepEqual(clan.scripts, [7, 8]);
    if (accept) {
      assert.deepEqual([clan.position.x, clan.position.y], [30, 15]);
      assert.ok(restored.events.switches.has(589));
      assert.equal(restored.events.inventory.get(82), 1);
      // A big guy stands on two squares, so he reaches the gate in the wall from the second square before it.
      await clan.travel(72, 65);
      await clan.act(74, 65, events.MANIPULATE);
      assert.deepEqual([clan.position.x, clan.position.y], [56, 16]);
      assert.match(clan.lines.join('\n'), /Wrinnovým klíčem/);
    } else {
      assert.equal(restored.events.inventory.has(82), false);
      assert.ok(restored.events.switches.has(504));
      assert.deepEqual([clan.position.x, clan.position.y], [58, 16]);
      assert.match(clan.lines.join('\n'), /perfektně diplomatické akci/);
    }
    assert.equal(clan.world.map.id, 110);
    assert.deepEqual(clan.diagnostics, []);
  }
});

async function awaitFestival() {
  const { game, route } = await departToronto();
  const council = campaign(game, { accept: false });
  await council.enter(111, route.position, true);
  await passWrinn(council);
  await council.walk('d');
  await council.talk(59, 17);
  assert.equal(council.world.map.id, 113);
  assert.deepEqual([council.position.x, council.position.y], [57, 33]);
  assert.deepEqual(council.scripts, [7, 8, 9]);
  const gold = party.partyTotal(game, 'gold');
  await council.walk('ww');
  await council.act(57, 30, events.MANIPULATE);
  await council.walk('wwwwwwwww');
  await council.talk(57, 20);
  assert.match(council.lines.join('\n'), /Ve dvou dnech zde bude malá slavnost/);
  assert.equal(party.partyTotal(game, 'gold'), gold + 350);
  assert.ok(game.events.switches.has(577));
  await council.wait(39);
  return { game, council };
}

test('the invitation survives saving and the original festival recruits Drirr and leads to Frill', async () => {
  const { game, council } = await awaitFestival();
  assert.equal(game.events.counters.get(143), 39);
  assert.deepEqual(game.party.map(member => member.id), [1, 2]);
  assert.deepEqual(council.diagnostics, []);

  const restored = structuredClone(game);
  const festival = campaign(restored);
  await festival.enter(113, council.position, true);
  await festival.wait(1);
  assert.deepEqual(festival.scripts, [10]);
  assert.deepEqual([festival.position.x, festival.position.y], [166, 8]);
  assert.deepEqual(restored.party.map(member => member.name), ['Tom', 'Rainer', 'Drirr']);
  assert.match(festival.lines.join('\n'), /Akkir padl k zemi/);
  assert.match(festival.lines.join('\n'), /Moje jméno je Frill/);
  assert.equal(restored.events.switches.has(577), false);
  assert.deepEqual((await npcs.readNpcCharacter(source, 115, restored.events)).sets, [116, 100]);
  assert.deepEqual(festival.diagnostics, []);
});

// Each campaign section plays once; the next test continues from where it ended.
const once = play => { let run; return () => run ??= play(); };

const investigateMurder = once(async () => {
  seedRandom(5);
  const { game, council } = await awaitFestival();
  const fights = [];
  const route = campaign(game, {
    // The story fights and one Krondir hunted for its meat are won outright; the party flees from other monsters.
    async encounter(group, _background, npc) {
      let seed = group === 102 ? 42 : 7;
      const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      const battle = await combat.createCombat(source, game, group, random);
      if ([102, 183].includes(group)) overpower(battle);
      else flee(battle);
      fights.push([group, battle.result]);
      await battle.settle(source, game, true, npc);
      return battle.result;
    },
  });
  await route.enter(113, council.position, true);
  await route.wait(1);
  const lead = id => game.party.unshift(game.party.splice(game.party.findIndex(member => member.id === id), 1)[0]);

  // Frill's door opens by hand; the murderer's trail leads through the Dji-Kas guild to a Stiriik in the street.
  await route.travel(165, 16);
  assert.deepEqual(route.scripts, [10, 11, 12]);
  await route.travel(62, 6);
  await route.meet(40);
  assert.equal(route.world.map.id, 110);

  // Drirr touches Argim's structure and talks with his consciousness instead of fighting it.
  // The jaws in the old Formers' building only let go of a piece of meat, so the party hunts a Krondir first.
  await route.travel(45, 55);
  await route.hunt(84);
  assert.deepEqual(fights[0], [102, 'victory']);
  assert.equal(game.events.inventory.get(284), 1);
  await route.travel(109, 77);
  assert.equal(route.world.map.id, 122);
  await route.travel(81, 11);
  assert.match(route.lines.join('\n'), /vhodil do rozevřeného chřtánu kus masa/);
  lead(3);
  route.pending[195] = ['answer:10', 'answer:10', 'answer:10', 'answer:12', 'answer:10', 'answer:13', 'answer:10'];
  await route.act(80, 11, events.MANIPULATE);
  lead(1);
  assert.match(route.lines.join('\n'), /Po našem spojení tuto strukturu odstraním/);
  assert.match(route.lines.join('\n'), /Drirr vydal krátký příkaz ostatním[\s\S]*Poté on se znovu soustředil/);
  assert.ok(game.events.switches.has(559));
  await route.travel(77, 11);
  await route.act(76, 11, events.EXAMINE);
  assert.match(route.lines.join('\n'), /mrtvolu druhého vraha/);
  assert.equal(game.events.inventory.get(270), 1);

  // Frill recognises the dagger, Bradir attacks when he sees it, and Sira joins after the hearing.
  // On the way the healer Rejira of the Dji-Kas guild restores whoever the Krondir knocked out.
  await route.travel(11, 7);
  await route.travel(87, 129);
  await route.travel(26, 57);
  for (const member of game.party) {
    route.pending[127] = ['answer:10', 'answer:10'];
    await route.meet(127);
  }
  assert.ok(game.party.every(member => member.stats.health.value === member.stats.health.max));
  // A knocked-out leader hands over to the next member; Tom leads again once healed.
  lead(1);
  await route.travel(62, 6);
  await route.travel(45, 35);
  route.pending[111] = ['item:270'];
  await route.meet(111);
  assert.match(route.lines.join('\n'), /Rodina Bradiru/);
  await route.travel(107, 31);
  await route.travel(24, 8);
  assert.equal(route.world.map.id, 116);
  route.pending[128] = ['item:270'];
  await route.meet(128);
  assert.deepEqual(fights.filter(([group]) => group === 183), [[183, 'victory']]);
  assert.ok(fights.every(([group, result]) => result === (group === 102 || group === 183 ? 'victory' : 'retreat')));
  assert.deepEqual(route.scripts, [10, 11, 12, 14]);
  assert.deepEqual(game.party.map(member => member.name).sort(), ['Drirr', 'Rainer', 'Sira', 'Tom']);
  assert.deepEqual((await npcs.readNpcCharacter(source, 115, game.events)).sets, [117, 100]);

  // Sebainah's new event set: Drirr recalls the promise to Argim, then the ship leaves for Gratogel.
  route.pending[115] = ['answer:10', 'answer:11', 'answer:10'];
  await route.meet(115);
  assert.match(route.lines.join('\n'), /Neslíbili jsme Argimovi/);
  assert.equal(route.world.map.id, 201);
  assert.deepEqual(route.scripts, [10, 11, 12, 14, 16, 17]);
  assert.ok(game.party.every(member => member.stats.languages & 4));
  assert.match(route.lines.join('\n'), /pevnou půdu pod nohama/);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('the murder investigation runs from Frill through Argim, the dagger and Bradir to the ship for Gratogel', investigateMurder);

const sailToMaini = once(async () => {
  const { game, route: voyage } = await investigateMurder();
  seedRandom(13);
  const fights = [], sold = [];
  let seed = 11;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const route = campaign(game, {
    async encounter(group, _background, npc) {
      const battle = await combat.createCombat(source, game, group, random);
      flee(battle);
      fights.push(battle.result);
      await battle.settle(source, game, true, npc);
      return battle.result;
    },
    async trade(shop) {
      // Sell the valuable loot, keeping the amulet and the permit.
      for (const [item, count] of [...game.events.inventory]) {
        const { price, flags } = await source.item(item);
        if (count > 0 && price >= 300 && !(flags & 2) && ![350, 369].includes(item)) {
          // Charged magic items are not plain packets of the pool; the player keeps those.
          if (await shop.sell(item, count).then(() => true, () => false)) sold.push(item);
        }
      }
    },
  });
  await route.enter(201, voyage.position, true);
  const solve = async (x, y, options) => (await route.solve(x, y, options)).length;

  // Tharnos laughs at the metal ship; the druids of Arjano need someone to bring back Bero, and Mellthas joins.
  await route.travel(34, 190);
  route.pending[155] = ['answer:10'];
  await route.meet(155);
  assert.match(route.lines.join('\n'), /obrátit na Druidy v Arjanu/);
  await route.travel(23, 24);
  await route.travel(130, 117);
  assert.deepEqual(route.scripts, [19, 20]);
  assert.ok(game.party.some(member => member.id === 5));
  await route.travel(41, 18);
  await route.travel(49, 12);
  assert.equal(route.world.map.id, 143);

  // The forgotten part: a bucket against the fires, the crossed plates, a switch and the lever for the broken switch.
  // Tom's right foot must keep off the stairs at (4..6, 13), so he takes the bucket from the corner.
  await route.travel(2, 13);
  await route.act(2, 12, events.TAKE);
  await route.travel(10, 12);
  await route.act(10, 11, events.USE_ITEM, 225);
  // Every square of the burning field touches a fire with one of Tom's two feet; from the south the bucket reaches.
  await route.travel(24, 37);
  await route.act(24, 35, events.USE_ITEM, 263);
  await route.travel(56, 22);
  await route.act(56, 21, events.TAKE);
  // The plates are two squares wide, so Tom covers one with both feet; the cross pattern skips the corner plates.
  await route.travel(56, 42);
  await route.walk('sssssww');
  await route.walk('aadddd');
  assert.equal(game.events.counters.get(100), 5);
  await route.travel(66, 45);
  await route.travel(66, 37);
  await route.act(65, 37, events.MANIPULATE);
  await route.travel(65, 32);
  await route.act(65, 30, events.USE_ITEM, 262);
  assert.match(route.lines.join('\n'), /vložil páku do poškozeného spínače/);
  await route.act(65, 30, events.MANIPULATE);
  // The roaming flames below move by chance; a fresh seed keeps them independent of the walk through the 2D mine.
  seedRandom(24);
  await route.travel(67, 26);
  assert.equal(route.world.map.id, 144);

  // The 3D levels: hidden buttons and doors, the moving gap, the hole, the door key and the blue plates.
  assert.ok(await solve(34, 30) > 0);
  assert.equal(route.world.map.id, 145);
  await route.travel(12, 14);
  await route.walk('sw'.repeat(8));
  await route.travel(5, 27);
  assert.match(route.lines.join('\n'), /spadli o patro níže/);
  // Burnt in the fire field and hurt by the fall, the party camps right after the fall, as a player would.
  assert.equal(await route.camp(), 8);
  assert.ok(game.party.every(member => member.stats.health.value > 0));
  // Tom fell unconscious and handed the lead over; he takes it back.
  game.party.unshift(game.party.splice(game.party.findIndex(member => member.id === 1), 1)[0]);
  await route.travel(19, 32);
  await route.act(19, 33, events.MANIPULATE);
  await route.travel(19, 19);
  await route.act(19, 18, events.MANIPULATE);
  assert.equal(game.events.inventory.get(85), 1);
  await route.travel(9, 25);
  await solve(25, 7);
  assert.equal(route.world.map.id, 146);
  await solve(8, 8);
  assert.equal(route.world.map.id, 147);
  assert.match(route.lines.join('\n'), /Drirr vstoupila na jednu z modrých desek/);

  // Pickaxes break the cracked walls and blue staffs put out the force fields on the way down to Bero.
  // Let the fireballs pass before crossing their corridors.
  await route.wait(10 / 48);
  await route.travel(23, 13);
  await route.act(23, 14, events.MANIPULATE);
  assert.equal(game.events.inventory.get(267), 3);
  await solve(8, 8);
  await solve(12, 19);
  assert.equal(route.world.map.id, 147);
  await route.wait(10 / 48);
  await solve(11, 37, { until: () => game.events.inventory.get(269) > 0 });
  assert.equal(game.events.inventory.get(269), 6);
  await solve(39, 43);
  assert.equal(route.world.map.id, 148);
  await solve(30, 5);
  assert.equal(route.world.map.id, 141);
  assert.deepEqual(route.scripts, [19, 20, 21, 22]);
  assert.ok(game.events.switches.has(174));
  assert.equal(game.events.inventory.get(350), 1);
  assert.match(route.lines.join('\n'), /Tady je Amulet Síly/);

  // The amulet buys Tharnos's permit; with the loot sold to Winion the party can pay Garris 200 gold.
  await route.travel(5, 6);
  await route.travel(17, 24);
  await route.travel(34, 190);
  route.pending[155] = ['item:350'];
  await route.meet(155);
  assert.equal(game.events.inventory.get(369), 1);
  await route.travel(23, 24);
  await route.travel(126, 147);
  route.pending[166] = ['answer:10'];
  await route.meet(166);
  assert.ok(sold.length);
  const gold = party.partyTotal(game, 'gold');
  assert.ok(gold >= 2000);
  await route.travel(17, 24);
  await route.travel(21, 191);
  route.pending[156] = ['answer:10', 'answer:10'];
  await route.meet(156);
  assert.equal(party.partyTotal(game, 'gold'), gold - 2000);
  assert.equal(route.world.map.id, 283);
  assert.deepEqual(route.scripts, [19, 20, 21, 22, 23]);
  assert.match(route.lines.join('\n'), /dorazili do Belovena/);
  assert.ok(game.party.some(member => member.stats.health.value > 0));
  assert.ok(fights.every(result => result === 'retreat'), `${JSON.stringify(fights)} campHours=${game.events.campHours}`);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Gratogel: Tharnos sends the party into the Drinno for Bero, whose amulet buys the permit and Garris sails to Maini', sailToMaini);

const exploreKounos = once(async () => {
  const { game, route: voyage } = await sailToMaini();
  seedRandom(21);
  const fights = [];
  let seed = 17;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const route = campaign(game, {
    async encounter(group, _background, npc) {
      const battle = await combat.createCombat(source, game, group, random);
      overpower(battle);
      fights.push([group, battle.result]);
      await battle.settle(source, game, true, npc);
      return battle.result;
    },
  });
  await route.enter(283, voyage.position, true);

  // Khunag reacts to the word "important" from his own greeting, which lies in the second word list slot.
  await route.travel(35, 21);
  route.pending[243] = ['topic:important', 'answer:11', 'answer:10', 'answer:10', 'answer:10', 'answer:10'];
  await route.meet(243);
  assert.ok(game.party.some(member => member.name === 'Khunag'));

  // Reporting to Herras in the council house starts the chapter counter, which the town gate checks.
  await route.travel(1, 5);
  await route.travel(20, 22);
  assert.equal(route.world.map.id, 265);
  await route.travel(26, 67);
  await route.meet(224);
  await route.travel(26, 4);
  assert.equal(game.events.counters.get(225), 1);
  await route.travel(30, 2);
  assert.equal(route.world.map.id, 205);
  await route.travel(133, 1);
  assert.equal(route.world.map.id, 203);

  // Nodd guards Kontos's house in Kounos; five replies talk the party past him.
  await route.travel(155, 126);
  route.pending[226] = ['answer:11', 'answer:11', 'answer:13', 'answer:11', 'answer:10'];
  await route.meet(226);
  assert.match(route.lines.join('\n'), /pustím vás dovnitř/);
  await route.travel(16, 32);
  assert.equal(route.world.map.id, 276);
  await route.travel(23, 25);
  await route.meet(220);
  assert.ok(game.events.switches.has(417));
  await route.travel(1, 9);
  assert.equal(route.world.map.id, 276);

  // Three plates toggle the door ahead: step on and off the first, then cross all three.
  await route.solve(17, 18);
  await route.walk('swssss');
  // Six coloured plates turn counters 201–206 round modulo 4; the walls open at 3, 3, 1, 2, 0, 2.
  await route.solve(9, 14);
  await route.walk('a' + 'sw'.repeat(3) + 'aaaa' + 'sw'.repeat(3) + 'w' + 'ws'.repeat(3) + 'dd' + 'ws'.repeat(2) + 'dd' + 'ws'.repeat(3));
  assert.deepEqual([201, 202, 203, 204, 205, 206].map(id => game.events.counters.get(id)), [3, 3, 1, 2, 0, 2]);
  assert.ok(game.events.switches.has(213));
  await route.travel(7, 5);
  assert.equal(route.world.map.id, 277);

  // The lower level: switches, Rinrii, Kizz and Broggs on the way to the chest with the document part.
  await route.solve(3, 24);
  assert.equal(game.events.inventory.get(363), undefined);
  // The Kounos labyrinth has 1024-unit squares, so the chest only opens from the next square.
  await route.hunt(18);
  await route.travel(3, 22);
  await route.act(3, 21, events.MANIPULATE);
  assert.equal(game.events.inventory.get(363), 1);
  assert.ok(fights.length && fights.every(([, result]) => result === 'victory'));
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Maini: Khunag joins, Herras opens the gate, Nodd lets the party into Kontos’s dungeon and its lower level yields a document part', exploreKounos);

const rescueHerras = once(async () => {
  const { game, route, fights } = await exploreKounos();
  const counter = () => game.events.counters.get(225);

  // Back up through the dungeon to Kounos, where Mellthas's old friend Darios shares his doubts about Kontos.
  await route.travel(6, 5);
  await route.travel(13, 23);
  await route.travel(16, 7);
  await route.walk('www');
  assert.equal(route.world.map.id, 203);
  await route.travel(158, 124);
  await route.meet(225);
  assert.match(route.lines.join("\n"), /MELLTHAS!/);
  await route.travel(19, 20);
  assert.equal(counter(), 2);

  // Over the mountain path to Srimalinar.
  await route.travel(81, 52);
  assert.equal(route.world.map.id, 284);

  // Arrim speaks of the rumours about Kontos; Edjirr sells what he heard about a plot in the Beloveno council.
  await route.travel(11, 10);
  await route.meet(228);
  assert.ok(game.events.switches.has(427));
  await route.travel(34, 36);
  await route.travel(20, 20);
  const gold = party.partyTotal(game, 'gold');
  route.pending[229] = ['answer:14'];
  await route.meet(229);
  // The reply asks for 80 gold but its MODIFY block keeps the amount in byte 3; QUERMOD.C takes Word_6, so it is free.
  assert.equal(party.partyTotal(game, 'gold'), gold);
  assert.match(route.lines.join('\n'), /Chtějí zavraždit prezidenta/);
  await route.travel(19, 6);
  assert.equal(counter(), 3);
  assert.match(route.lines.join('\n'), /navštívit mého kamaráda Dariose/);

  // Kariah names Gard and Riko; Herras believes the warning about the assassination.
  await route.travel(20, 43);
  await route.travel(133, 139);
  await route.walk('s');
  await route.travel(133, 102);
  assert.equal(route.world.map.id, 283);
  await route.travel(35, 21);
  route.pending[232] = ['topic:information', 'topic:assassination'];
  await route.meet(232);
  assert.ok(game.events.switches.has(460));
  await route.travel(1, 5);
  await route.travel(20, 22);
  await route.travel(26, 67);
  route.pending[224] = ['topic:assassination', 'answer:11', 'answer:10'];
  await route.meet(224);
  assert.ok(game.events.switches.has(432));

  // Darios in Kounos: the overheard talk of the attempt moves the chapter on, and Herras survives it.
  await route.travel(26, 4);
  await route.travel(30, 2);
  await route.travel(133, 1);
  await route.travel(158, 124);
  assert.equal(route.world.map.id, 274);
  await route.meet(225);
  await route.travel(19, 20);
  assert.equal(counter(), 4);
  assert.match(route.lines.join('\n'), /Musím vám říci něco velice důležitého/);
  assert.equal(game.events.switches.has(408), false);

  // Kryte, Perron and the rescued Herras, who hands over the treasury key; leaving town completes the step.
  await route.travel(133, 139);
  await route.walk('s');
  await route.travel(133, 102);
  await route.travel(51, 26);
  await route.meet(230);
  // The door at (50, 25) opens under Tom's right foot.
  await route.travel(49, 25);
  await route.travel(20, 22);
  await route.travel(26, 67);
  await route.meet(221);
  route.pending[224] = ['topic:reward'];
  await route.meet(224);
  assert.match(route.lines.join('\n'), /Zachránili jste mi život/);
  assert.equal(game.events.inventory.get(89), 1);
  assert.ok([428, 429, 430].every(id => game.events.switches.has(id)));
  await route.travel(26, 4);
  await route.travel(30, 2);
  assert.equal(route.world.map.id, 205);
  assert.equal(counter(), 5);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Maini: Arrim and Edjirr in Srimalinar reveal the plot, Kariah’s warning saves Herras and the chapter counter reaches 5', rescueHerras);

const leaveMaini = once(async () => {
  const { game, route, fights } = await rescueHerras();
  const counter = () => game.events.counters.get(225);

  // Edjirr hands over his copy of the other half; used from the inventory, the two halves form the document.
  await route.travel(133, 1);
  await route.travel(81, 52);
  await route.travel(20, 20);
  route.pending[229] = ['topic:evidence'];
  await route.meet(229);
  assert.equal(game.events.inventory.get(362), 1);
  await route.useItem(363);
  assert.match(route.lines.join('\n'), /Obě části listiny jdou přesně k sobě/);
  assert.equal(game.events.inventory.get(361), 1);
  assert.equal(counter(), 6);

  // Before the shrine the crowd hears the document; Kontos goes inside and the Mahinos see through him.
  await route.travel(19, 6);
  await route.travel(20, 43);
  await route.travel(53, 133);
  await route.travel(53, 136);
  await route.talk(53, 137);
  assert.ok(route.scripts.includes(210));
  assert.match(route.lines.join('\n'), /lid Kounoský byl podveden/);
  assert.equal(counter(), 8);

  // Kontos waits in the shrine once the party has seen the cellar below it.
  await route.travel(47, 136);
  await route.walk('w');
  assert.equal(route.world.map.id, 212);
  await route.travel(19, 8);
  await route.travel(30, 35);
  await route.travel(31, 33);
  assert.equal(route.world.map.id, 212);
  await route.hunt(0);
  assert.deepEqual(fights.at(-1), [251, 'victory']);

  // Back in Beloveno, Frill takes the party to the sea; Sira and Mellthas stay behind in Srimalinar.
  await route.travel(19, 20);
  await route.walk('s');
  await route.travel(133, 139);
  await route.walk('s');
  await route.travel(133, 102);
  await route.travel(51, 26);
  await route.travel(46, 28);
  await route.talk(45, 28);
  assert.match(route.lines.join('\n'), /starý známý z Jirinaaru/);
  route.pending[242] = ['answer:10', 'answer:10'];
  await route.talk(45, 28);
  assert.ok(game.events.switches.has(456));
  assert.deepEqual(game.party.map(member => member.name).filter(name => ['Sira', 'Mellthas'].includes(name)), []);
  assert.ok(route.scripts.includes(207));
  assert.equal(route.world.map.id, 322);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Maini: the joined document exposes Kontos at the shrine, the party defeats him and leaves with Frill for Dji Cantos', leaveMaini);

const reachUmajo = once(async () => {
  const { game, route, fights } = await leaveMaini();

  // At the cave Rainer decides to stay and leaves his equipment to Tom.
  await route.travel(82, 6);
  assert.match(route.lines.join('\n'), /Zkrátka řečeno, zůstanu zde/);
  assert.equal(game.party.some(member => member.name === 'Rainer'), false);
  assert.equal(route.world.map.id, 173);

  // The light offers every land the Animebona reach; the party chooses the hot desert of Umajo.
  route.pending[179] = ['answer:14'];
  await route.travel(18, 12);
  assert.ok(route.scripts.includes(45));
  assert.match(route.lines.join('\n'), /Cesta skrze moře světla začala a skončila/);
  assert.equal(route.world.map.id, 172);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Dji Cantos: Rainer stays with the scholars and the Animebona light carries the party to Umajo', reachUmajo);

const crossBoulderBelt = once(async () => {
  const { game, route, fights } = await reachUmajo();

  // Through the desert to the gate of Umajo-Kenta; the inn opens at six in the evening.
  await route.travel(19, 39);
  await route.travel(53, 201);
  assert.equal(route.world.map.id, 235);
  await route.wait(18 - game.events.hour);
  await route.travel(17, 11);
  assert.equal(route.world.map.id, 239);

  // Konny loves adventure stories; asked about the way south she trusts the party with Ohl's name.
  route.pending[207] = ['answer:12', 'answer:10', 'topic:experiences', 'answer:10',
    'topic:destinations', 'topic:southern part', 'topic:boulder belt', 'topic:guide', 'answer:10'];
  await route.meet(207);
  assert.ok(game.events.switches.has(234) && game.events.switches.has(233));

  // Ohl visits the miners' guild only around noon; for a jewel he will guide the party at six.
  // The door at (70, 25) opens under Tom's right foot.
  await route.travel(69, 25);
  await route.wait((35 - game.events.hour) % 24);
  await route.travel(4, 7);
  assert.equal(route.world.map.id, 233);
  await route.travel(36, 12);
  if (game.events.hour !== 12) await route.wait((36 - game.events.hour) % 24);
  route.pending[208] = ['answer:11', 'answer:10'];
  await route.meet(208);
  assert.ok(game.events.switches.has(236));

  // Outside the gate at six Ohl takes a jewel from the backpack and leads the way to a hidden door.
  await route.travel(10, 52);
  await route.wait(18 - game.events.hour);
  assert.equal(game.events.inventory.get(336), 1);
  await route.travel(24, 2);
  assert.deepEqual(route.scripts.slice(-3), [200, 201, 203]);
  assert.equal(game.events.inventory.get(336), undefined);
  assert.match(route.lines.join('\n'), /V tom velkém kameni nalevo můžete vidět dveře/);

  // The boulder opens by hand and the cave behind it leads south of the boulder belt.
  await route.walk('a');
  await route.act(121, 213, events.MANIPULATE);
  await route.walk('a');
  assert.equal(route.world.map.id, 242);
  await route.travel(30, 99);
  assert.equal(route.world.map.id, 219);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Umajo: Konny names Ohl, who takes a jewel and shows the way through the boulder belt to the south', crossBoulderBelt);

const escapeSickbay = once(async () => {
  const { game, route, fights } = await crossBoulderBelt();

  // Out of the tunnel a Toronto shuttle spots the party; the others are sent away and Tom wakes up locked in.
  await route.walk('aa');
  assert.match(route.lines.join('\n'), /Krouží tu loď z Toronta/);
  assert.ok(route.scripts.includes(57));
  assert.equal(route.world.map.id, 304);
  assert.deepEqual(game.party.map(member => member.name), ['Tom']);

  // In the morning Joe walks to the sickbay door; his arrival there lets him in and he joins Tom.
  await route.wait(10);
  assert.ok(route.scripts.includes(34));
  assert.deepEqual(game.party.map(member => member.name), ['Tom', 'Joe']);
  assert.match(route.lines.join('\n'), /Hurá na reaktor/);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Toronto: the security team captures Tom south of the boulder belt and Joe frees him from the sickbay', escapeSickbay);

const crossServiceDeck = once(async () => {
  const { game, route, fights } = await escapeSickbay();
  const until = async (open, hours) => {
    for (let step = 0; step < hours * 48 && !open(); step++) await route.wait(1 / 48);
    assert.ok(open());
  };

  // Joe's codes open the door and the service panel; the shaft leads down to the service deck.
  route.codes.push(1001, 1712);
  await route.solve(139, 33);
  assert.equal(route.world.map.id, 151);

  // The repaired robot roams until it sees the party, follows it onto the plate and the gate opens.
  await route.travel(13, 4);
  await route.act(14, 4, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /servisní stroj rozběhl/);
  await route.travel(13, 14);
  await until(() => route.route([[13, 20]]), 6);

  // The control light blinks every clock step; the switch works only while it is lit.
  await route.travel(13, 20);
  await until(() => game.events.switches.has(180), 1);
  await route.act(13, 21, events.MANIPULATE);

  // Two switches with a time limit: the second must follow within three clock steps.
  await route.travel(7, 31);
  await route.act(6, 31, events.MANIPULATE);
  await route.travel(19, 31);
  await route.act(20, 31, events.MANIPULATE);
  assert.ok(route.route([[19, 33]]));

  // The lit pattern behind the glass is copied onto the nine plates; only the right five count.
  await route.travel(29, 27);
  await route.walk('dd');
  await route.walk('aa');
  await route.walk('ss');
  await route.walk('ddd');
  assert.equal(game.events.counters.get(111), 5);
  await route.travel(28, 25);
  await route.act(28, 26, events.MANIPULATE);
  assert.equal(game.events.counters.get(111), 0);

  // The timer switch gives six clock steps for the four corridor switches, which open the door.
  await route.travel(32, 25);
  await route.act(33, 25, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /další časový spínač/);
  for (const x of [27, 25, 23, 21]) {
    await route.travel(x, 20);
    await route.act(x, 19, events.MANIPULATE);
  }
  assert.match(route.lines.join('\n'), /hudba do mých uší/);

  // Released robots wander onto the plates that only NPCs trigger, each opening a wall to the east.
  for (const y of [15, 19, 23, 27]) {
    await route.travel(59, y);
    await route.act(60, y, events.MANIPULATE);
  }
  await route.travel(52, 25);
  await until(() => route.route([[75, 22]]), 8);

  // A forgotten note in a wall cabinet reminds Joe of the code for the reactor hall.
  await route.travel(24, 13);
  await route.act(24, 12, events.MANIPULATE);
  assert.ok(game.events.switches.has(33));
  route.codes.push(4312);
  await route.travel(75, 22);
  await route.act(76, 22, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /co ty poznámky co jsme našli/);
  await route.travel(77, 21);
  assert.equal(route.world.map.id, 152);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Toronto: a robot, timed switches, the plate pattern and released robots open the service deck to the reactor hall', crossServiceDeck);

const sabotageReactor = once(async () => {
  const { game, route, fights } = await crossServiceDeck();

  // Across the reactor hall into the reactor room.
  await route.travel(16, 22);
  assert.equal(route.world.map.id, 301);

  // At the console Joe starts at once; the alarm drives Tom out alone and the friends are waiting in Umajo.
  await route.travel(26, 57);
  await route.act(25, 56, events.EXAMINE);
  assert.match(route.lines.join('\n'), /Joe se dal do práce/);
  assert.ok(game.events.switches.has(32));
  assert.deepEqual(route.scripts.slice(-5), [35, 36, 37, 58, 49]);
  assert.equal(game.party.some(member => member.name === 'Joe'), false);

  // Dji Cantos's council agrees on the plan and pays 1500 gold for the journey to the Goddess cave.
  assert.match(route.lines.join('\n'), /Dji Cantos předal 1500 zlatých/);
  assert.equal(route.world.map.id, 173);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Toronto: Joe cuts the computer off at the reactor console, Tom escapes and Dji Cantos’s council sends the party to the Goddess cave', sabotageReactor);

const enterKhamulon = once(async () => {
  const { game, route, fights } = await sabotageReactor();

  // The light of the Goddess cave carries the party to northern Maini; the gate of Khamulon lies to the east.
  route.pending[179] = ['answer:13'];
  await route.travel(18, 12);
  assert.equal(route.world.map.id, 171);
  await route.travel(20, 39);
  assert.equal(route.world.map.id, 204);
  await route.meet(49);
  assert.match(route.lines.at(-1), /neodpověděl/);
  route.pending[11] = ['answer:11'];
  await route.meet(11);
  assert.equal(route.world.map.id, 311);

  // Talks with four masters of Kenget Kamulos make Khunag impatient; eight hours later he leads to the novice's cell.
  for (const id of [3, 4, 2, 5]) await route.meet(id);
  assert.equal(game.events.counters.get(148), 4);
  for (let hour = 0; hour < 24 && !game.events.switches.has(23); hour++) await route.wait(1);
  assert.match(route.lines.join('\n'), /Khunag vede skupinu do obytné buňky/);
  assert.deepEqual([route.position.x, route.position.y], [34, 43]);

  // The novice is out at 8:16–9:50, 13:56–16:06 and 20:39–22:38; then the switch in the fire bowl opens a passage.
  const out = () => [[397, 472], [668, 773], [991, 1087]]
    .some(([from, to]) => from <= game.events.hour * 48 + game.events.clockStep && game.events.hour * 48 + game.events.clockStep <= to);
  for (let step = 0; step < 48 * 12 && !out(); step++) await route.wait(1 / 48);
  await route.walk('www');
  await route.act(34, 37, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /Ve stěně se objevil průchod/);
  await route.walk('ddd');
  await route.act(39, 37, events.MANIPULATE);
  await route.travel(7, 23);
  await route.act(8, 21, events.MANIPULATE);
  assert.ok([550, 523].every(chest => game.events.lootedChests.has(chest)));

  // The second passage is guarded: the party surrenders, loses its gold and lands in the prison cells.
  await route.travel(56, 22);
  assert.ok(route.scripts.includes(25));
  assert.equal(route.world.map.id, 310);
  assert.equal(game.party.reduce((sum, member) => sum + (member.gold ?? 0), 0), 0);

  // Khunag knows how to open the cell; the guards behind the next door attack and one of them kept the key.
  await route.travel(6, 35);
  await route.act(8, 33, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /Dveře už nejsou zavřené víc/);
  await route.travel(52, 16);
  await route.act(52, 14, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /vyrazili proti svým dřívějším zajatcům/);
  for (const slot of [0, 1, 2, 3, 4]) await route.hunt(slot);
  await route.travel(47, 9);
  await route.act(45, 9, events.MANIPULATE);
  assert.ok(game.events.lootedChests.has(502));
  await route.travel(29, 75);
  assert.equal(route.world.map.id, 154);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Kenget Kamulos: Khamulon receives the party, Khunag’s secret passage ends in the prison and the cellars lie open', enterKhamulon);

const crossKhamulonCellars = once(async () => {
  const { game, route, fights } = await enterKhamulon();
  const until = async (open, steps) => {
    for (let step = 0; step < steps && !open(); step++) await route.wait(1 / 48);
    assert.ok(open());
  };
  const npc = slot => route.npcPose(route.world.map.npcs.find(actor => actor.slot === slot));

  // Level 154: a flame follows the party once it steps on the glass plate and vanishes on the red structure.
  await route.travel(14, 18);
  assert.match(route.lines.join('\n'), /Plameny začaly pronásledovat/);
  await route.travel(17, 22);
  await until(() => route.route([[19, 22]]), 48);
  assert.match(route.lines.join('\n'), /dveře, které byly opodál zavřené, otevřely/);

  // Each glass plate sends a fireball along its path into a pillar; six lit pillars open the next door.
  for (const [plate, aside] of [[[20, 17], [23, 18]], [[21, 17], [23, 18]], [[22, 17], [23, 18]],
    [[20, 27], [23, 26]], [[21, 27], [23, 26]], [[22, 27], [23, 26]]]) {
    await route.travel(...plate);
    await route.travel(...aside);
  }
  await until(() => game.events.counters.get(119) === 6, 96);
  assert.ok(route.route([[25, 22]]));

  // The left stairs lead to two switches behind curtains; together they signal the map to open a door.
  await route.travel(3, 5);
  assert.equal(route.world.map.id, 155);
  await route.travel(6, 15);
  await route.act(5, 14, events.MANIPULATE);
  await route.travel(10, 15);
  await route.act(11, 14, events.MANIPULATE);
  assert.ok(route.route([[8, 28]]));
  await route.travel(8, 14);
  assert.equal(route.world.map.id, 154);

  // Level 155 by the right stairs: a hidden switch opens the bars of a coloured plate, a glass plate frees the
  // flames of that colour, and they follow the party up the corridor onto their plate, where they go out.
  await route.travel(5, 5);
  assert.equal(route.world.map.id, 155);
  const enclosures = [
    { button: [17, 19], from: [16, 19], glass: [24, 18], near: [25, 18], column: 20, flames: [0, 1, 2] },
    { button: [26, 29], from: [26, 30], glass: [25, 22], near: [25, 21], column: 22, flames: [3, 4, 5] },
    { button: [36, 17], from: [37, 17], glass: [29, 17], near: [28, 17], column: 24, flames: [6, 7, 8] },
  ];
  for (const { button, from, glass, near, column, flames } of enclosures) {
    await route.travel(...from);
    await route.act(...button, events.MANIPULATE);
    await route.travel(...near);
    await route.travel(...glass);
    await route.travel(column, 6);
    for (let step = 0; step < 24 && flames.some(npc); step++) await route.wait(1 / 48);
    // A flame that reaches the party burns it: the party waits below the corridor and runs up to the plate as soon
    // as a flame comes near; the stragglers lose sight of it, roam and are led up again.
    const close = slot => npc(slot) && Math.hypot(npc(slot).x - column, npc(slot).y - 13) <= 4;
    for (let attempt = 0; attempt < 6 && flames.some(npc); attempt++) {
      await route.travel(column, 13);
      for (let wait = 0; wait < 600 && flames.some(npc) && !flames.some(close); wait++) await route.idle(400);
      await route.travel(column, 6);
      for (let wait = 0; wait < 300 && flames.some(npc); wait++) await route.idle(400);
    }
    assert.ok(!flames.some(npc));
  }

  // Twelve levers inside the opened enclosures open the bars at the end of the hall; then down the stairs.
  for (const [x, y] of [[19, 17], [18, 18], [18, 19], [19, 20], [24, 27], [27, 27], [25, 28], [26, 28],
    [34, 16], [35, 17], [35, 18], [34, 19]]) {
    const spot = [[0, 1], [1, 0], [0, -1], [-1, 0]].map(([dx, dy]) => [x + dx, y + dy]).find(at => route.route([at]) !== undefined);
    await route.travel(...spot);
    await route.act(x, y, events.MANIPULATE);
  }
  assert.equal(game.events.counters.get(120), 12);
  await route.travel(72, 30);
  assert.equal(route.world.map.id, 156);
  // Burnt by the flames on level 155 and long on the road, the party camps before the hunters' quarters.
  assert.equal(await route.camp(), 8);

  // Level 156: standing on the glass plate lights the pillars one pair a clock step until the door opens.
  await route.travel(13, 14);
  await until(() => route.route([[13, 22]]), 24);

  // Doors lead through the hunters' quarters to the Monster Lord, who keeps the key to their exit.
  for (const [from, door] of [[[18, 23], [18, 22]], [[20, 16], [21, 16]], [[25, 17], [25, 18]], [[31, 21], [32, 22]],
    [[41, 17], [40, 17]]]) {
    await route.travel(...from);
    await route.act(...door, events.MANIPULATE);
  }
  await route.hunt(26);
  assert.match(route.lines.join('\n'), /Nakonec se dostavil i samotný Pán Monster/);
  assert.equal(game.events.inventory.get(91), 1);
  await route.travel(33, 28);
  await route.act(34, 28, events.MANIPULATE);
  await route.travel(41, 36);
  assert.equal(route.world.map.id, 157);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Kenget Kamulos: the cellars of Khamulon yield to the flames, fireballs, coloured plates and the Monster Lord’s key', crossKhamulonCellars);

const crossKhamulonFireChambers = once(async () => {
  const { game, route, fights } = await crossKhamulonCellars();
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [157, 4, 5]);
  const health = () => game.party.map(member => member.stats.health.value);
  const before = health();

  // Wait north of the first corridor until its three fireballs have gone.
  for (let step = 0; step < 24 && [17, 18, 19].some(slot => {
    const actor = route.world.map.npcs.find(npc => npc.slot === slot);
    return route.npcPose(actor);
  }); step++) await route.wait(1 / 48);
  await route.travel(7, 18);

  // Doors lead to the four switches that start the fireballs in the chambers.
  for (const [from, target] of [
    [[19, 14], [20, 14]], [[29, 10], [29, 9]], [[28, 15], [28, 16]],
    [[19, 24], [20, 24]], [[29, 21], [29, 20]], [[26, 21], [26, 20]],
  ]) {
    await route.travel(...from);
    await route.act(...target, events.MANIPULATE);
  }

  // Fireballs cool the tiles they cross, including those between their waypoints.
  const chambers = [
    { plate: [3, 26], barrier: [36, 18] }, { plate: [7, 3], barrier: [28, 18] },
    { plate: [19, 3], barrier: [32, 18] }, { plate: [29, 28], barrier: [24, 18] },
  ];
  const safe = plate => route.route([plate], new Map(), true);
  for (let step = 0; step < 24 && chambers.some(({ plate }) => safe(plate) === undefined); step++) {
    await route.wait(1 / 48);
  }
  for (const { plate, barrier: [x, y] } of chambers) {
    const path = safe(plate);
    assert.notEqual(path, undefined, `No safe route to plate ${plate}`);
    const tile = ((y - 1) * route.world.map.width + x - 1) * 3;
    assert.notEqual(route.world.map.cells[tile], 0);
    await route.walk(path);
    assert.equal(route.world.map.cells[tile], 0);
  }
  await route.travel(31, 20);
  await route.act(30, 20, events.MANIPULATE);
  await route.travel(38, 27);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [158, 6, 24]);
  assert.deepEqual(health(), before);
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Kenget Kamulos: the fourth cellar cools its lava chambers and the party reaches the fifth unhurt', crossKhamulonFireChambers);

const khamulonGates = [[35, 7], [35, 9], [34, 10], [34, 12], [34, 14], [32, 14], [31, 16], [33, 16]];

// The gates open and close with the clock. Recheck the route before each step.
async function crossChangingGates(route, goals) {
  for (const [x, y] of goals) {
    for (let attempt = 0; attempt < 100 && (route.position.x !== x || route.position.y !== y); attempt++) {
      const path = route.route([[x, y]], new Map(), true);
      if (path) await route.walk(path[0]);
      else await route.wait(1 / 48);
    }
    assert.deepEqual([route.position.x, route.position.y], [x, y]);
  }
}

const crossKhamulonGates = once(async () => {
  const { game, route, fights } = await crossKhamulonFireChambers();
  const health = () => game.party.map(member => member.stats.health.value);
  const before = health();

  // Hold each plate until its flame goes out. At the second plate step aside to let the fireball pass.
  await route.travel(5, 30);
  await route.wait(6 / 48);
  assert.equal(game.events.counters.get(135), 0);
  await route.travel(9, 25);
  await route.walk('d');
  const fireballGone = () => game.events.disabledNpcs.has('158:0');
  for (let step = 0; step < 12 && !fireballGone(); step++) await route.wait(1 / 48);
  assert.ok(fireballGone());
  await route.walk('a');
  await route.wait(6 / 48);
  assert.equal(game.events.counters.get(136), 0);
  assert.deepEqual(health(), before, 'while putting out the two flames');
  await route.travel(9, 17);
  await route.act(8, 17, events.MANIPULATE);
  assert.ok(game.events.switches.has(519));
  await route.travel(6, 23);
  assert.deepEqual(health(), before, 'on the way back to the fourth cellar');

  seedRandom(17);
  await route.travel(41, 10);
  await route.act(40, 10, events.MANIPULATE);
  await route.travel(37, 5);
  await crossChangingGates(route, khamulonGates);
  await route.act(34, 16, events.MANIPULATE);
  await route.travel(35, 16);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [158, 3, 8]);
  assert.deepEqual(health(), before, 'on the way through the gates');
  assert.deepEqual(route.diagnostics, []);
  return { game, route, fights };
});

test('Kenget Kamulos: two flames and the changing gates lead to the north stair of the fifth cellar', crossKhamulonGates);

const enterKhamulonSixthCellar = once(async () => {
  const checkpoint = await crossKhamulonGates();
  const game = structuredClone(checkpoint.game);
  const route = campaign(game, {});
  const health = () => game.party.map(member => member.stats.health.value);
  const before = health();

  // Resume at the north stair. Pass the roaming flames and press the switch on this side of the wall.
  seedRandom(2);
  await route.enter(158, checkpoint.route.position, true);
  await route.travel(5, 17);
  await route.act(6, 17, events.MANIPULATE);
  await route.travel(3, 9);
  assert.deepEqual(health(), before, 'on the way past the roaming flames');
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [157, 33, 16]);

  // Return through the gates to the central stairs, now that both switches have opened the wall.
  seedRandom(34);
  await crossChangingGates(route, [...khamulonGates.slice(0, -1).reverse(), [37, 5]]);
  await route.travel(39, 14);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [158, 7, 11]);
  await route.travel(4, 19);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [159, 7, 5]);
  assert.deepEqual(health(), before);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Kenget Kamulos: both wall switches open the stairs to the sixth cellar', enterKhamulonSixthCellar);

const returnToKhamulon = once(async () => {
  const { game, route } = await enterKhamulonSixthCellar();
  const before = game.party.map(member => member.stats.health.value);

  // The safe plates in the south match the flame's route in the northern hall.
  await route.travel(25, 24);
  await route.walk('ssdddssaaasaaassdddsss');
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [159, 25, 34]);
  await route.act(23, 34, events.MANIPULATE);
  await route.act(28, 34, events.MANIPULATE);

  await route.travel(7, 34);
  await route.wait(12 / 48);
  for (const y of [30, 26]) {
    await route.travel(17, y);
    await route.wait(12 / 48);
  }
  assert.deepEqual(game.party.map(member => member.stats.health.value), before);
  await route.travel(3, 24);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [162, 15, 29]);
  assert.match(route.lines.at(-1), /Plesnivý zápach/);

  // Run back past the brass disc after it releases the flame. The flame burns a hole on its way to the party.
  await route.travel(76, 59);
  await route.walk('swwwwww');
  const flame = () => game.events.disabledNpcs.has('162:44');
  for (let step = 0; step < 18 && !flame(); step++) await route.wait(1 / 48);
  assert.ok(flame());
  assert.match(route.lines.join('\n'), /propálil podlahu/);
  await route.travel(76, 55);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [313, 59, 141]);
  assert.ok(game.party.every(member => member.stats.health.value > 0));
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Kenget Kamulos: the glass plates and the old cellar flame lead back to Khamulon', returnToKhamulon);

const leaveKhamulon = once(async () => {
  const checkpoint = await returnToKhamulon();
  const game = structuredClone(checkpoint.game);
  const fights = [];
  let seed = 17;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const route = campaign(game, {
    confirm: id => id !== 56, // Keep Khunag after his confession on Maini.
    async encounter(group, _background, npc) {
      assert.equal(group, 171);
      const battle = await combat.createCombat(source, game, group, random);
      overpower(battle);
      fights.push([group, battle.result]);
      await battle.settle(source, game, true, npc);
      return battle.result;
    },
  });
  await route.enter(313, checkpoint.route.position, true);

  // Leave room for the quest items and the android group's loot.
  const obsolete = [4, 21, 65, 66, 73, 74, 85, 89, 91, 267, 269, 361, 369, 379];
  const packs = await party.arrangeBackpacks(source, game);
  for (const item of obsolete) {
    for (const [member, slots] of packs) {
      let slot;
      while ((slot = slots.findIndex(packet => packet.item === item)) >= 0) {
        await party.discardItem(source, game, { member, slot });
      }
    }
  }

  await route.travel(43, 130);
  assert.match(route.lines.at(-1), /správné dveře/);
  await route.travel(25, 63);
  assert.match(route.lines.at(-1), /předsíň před komnatou/);
  await route.travel(27, 17);
  assert.deepEqual(fights, [[171, 'victory']]);
  assert.equal(game.events.inventory.get(382), 1);
  assert.deepEqual(route.scripts, [29, 30]);
  assert.ok(game.events.switches.has(25) && game.events.switches.has(77));
  assert.match(route.lines.join('\n'), /Rhain směřuje/);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [204, 96, 90]);
  assert.ok(game.party.some(member => member.id === 9));
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Kenget Kamulos: Khunag leads the party to the Higher Knowledge and Rhain guides them out after Cuain falls', leaveKhamulon);

const openUmajoWorkshop = once(async () => {
  const checkpoint = await leaveKhamulon();
  const game = structuredClone(checkpoint.game);
  const route = campaign(game, { confirm: id => id !== 11 || game.events.switches.has(297) });
  await route.enter(204, checkpoint.route.position, true);
  // Harriet wears the Goddess amulet. Move it to the backpack before using it on the eye in the rock.
  const harriet = game.party.find(member => member.id === 6);
  await party.unequipTo(source, game, harriet, harriet.equipment.find(packet => packet.item === 395).slot);
  await route.travel(82, 91);
  await route.act(82, 89, events.USE_ITEM, 395);
  assert.equal(route.world.map.id, 171);
  route.pending[179] = ['answer:14'];
  await route.travel(18, 12);
  await route.travel(19, 39);
  await route.travel(53, 201);
  await route.travel(39, 15);
  assert.equal(route.world.map.id, 240);

  await route.meet(160);
  assert.ok(game.events.switches.has(288));
  route.pending[218] = ['answer:10', 'topic:knowledge', 'topic:circumstances', 'topic:Kossotto', 'topic:location'];
  await route.meet(218);
  assert.ok(game.events.switches.has(291));
  assert.match(route.lines.join('\n'), /Kossotto je většinou ve staré laboratoři/);

  await route.travel(34, 43);
  await route.wait((34 - game.events.hour) % 24);
  await route.travel(32, 8);
  assert.equal(route.world.map.id, 230);
  route.pending[202] = ['topic:Equipmentmaker', 'topic:workshop', 'topic:key'];
  await route.meet(202);
  await route.travel(1, 35);
  await route.travel(4, 7);
  assert.equal(route.world.map.id, 233);
  route.pending[211] = ['answer:10', 'answer:12', 'topic:mechanisms', 'topic:test persons', 'answer:10', 'answer:11'];
  await route.meet(211);
  assert.equal(game.events.inventory.get(84), 1);

  await route.travel(10, 52);
  await route.wait((34 - game.events.hour) % 24);
  await route.travel(32, 8);
  await route.travel(24, 5);
  await route.act(24, 4, events.MANIPULATE);
  assert.ok(game.events.openDoors.has(205));
  await route.travel(24, 4);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [247, 15, 24]);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Umajo: Sojekos sends the party to Kossotto and Zebenno supplies the key to the underground workshop', openUmajoWorkshop);

const unlockUmajoWorkshop = once(async () => {
  const { game, route } = await openUmajoWorkshop();
  await route.travel(17, 9);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [243, 140, 244]);

  await route.travel(157, 167);
  await route.act(157, 167, events.TAKE);
  assert.equal(game.events.inventory.get(188), 1);
  await route.travel(46, 221);
  await route.act(45, 219, events.MANIPULATE);
  assert.ok(game.events.switches.has(237));
  await route.act(45, 222, events.USE_ITEM, 188);
  assert.match(route.lines.at(-1), /solidní oporu/);

  await route.travel(174, 217);
  await route.act(174, 214, events.MANIPULATE);
  assert.ok(game.events.switches.has(238));
  await route.travel(46, 221);
  // Tom occupies two tiles in this map, so clear both columns before each step.
  for (let y = 222; y <= 226; y++) {
    for (const x of [46, 47]) await route.act(x, y, events.USE_ITEM, 188);
    await route.walk('s');
  }
  await route.act(48, 226, events.MANIPULATE);
  assert.ok(game.events.lootedChests.has(202));
  assert.equal(game.events.inventory.get(90), 1);
  await route.travel(180, 210);
  await route.act(182, 210, events.MANIPULATE);
  assert.ok(game.events.openDoors.has(209));
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Umajo: both levers loosen the blades and the hammer clears the way to the yellow key', unlockUmajoWorkshop);

const meetKossotto = once(async () => {
  const { game, route } = await unlockUmajoWorkshop();
  const lever = async x => {
    const panel = x === 216;
    await route.travel(x, panel ? 205 : 214);
    await route.act(x, panel ? 203 : 212, events.MANIPULATE);
  };

  // The green circuit and the right lever clear the northern blades for the two chests.
  if (!game.events.switches.has(240)) await lever(216);
  await lever(224);
  await route.travel(205, 212);
  await route.travel(167, 75);
  await route.travel(235, 27);
  await route.act(235, 25, events.MANIPULATE);
  assert.equal(game.events.inventory.get(87), 1);
  await route.travel(154, 81);
  await route.act(154, 81, events.MANIPULATE);
  assert.equal(game.events.inventory.get(83), 1);

  // With the green circuit off, set the left and middle levers and cross the strip that updates the blades.
  for (const x of [216, 220, 222]) await lever(x);
  await route.travel(205, 212);
  await route.travel(44, 144);
  await route.act(44, 142, events.MANIPULATE);
  assert.ok(game.events.openDoors.has(212));

  await route.travel(46, 112);
  await route.wait((32 - game.events.hour) % 24);
  assert.ok(route.world.map.events.zones[110].some(zone => zone.x === 46 && zone.triggers & events.MANIPULATE));
  await route.act(46, 110, events.MANIPULATE);
  assert.ok(game.events.switches.has(247));
  await route.travel(41, 74);
  await route.travel(76, 58);
  await route.act(76, 56, events.MANIPULATE);
  assert.ok(game.events.switches.has(248));
  await route.travel(41, 72);
  await route.travel(41, 36);
  await route.travel(44, 7);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [244, 5, 24]);

  await route.travel(5, 19);
  assert.equal(route.world.map.id, 246);
  await route.meet(1); // Kossotto's conversation is a map event on NPC slot 0.
  assert.match(route.lines.at(-1), /Pak ho prosím zkuste zjistit/);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Umajo: the machinery and timed lever open the stairs to Kossotto', meetKossotto);

const obtainKossottoScroll = once(async () => {
  const { game, route } = await meetKossotto();
  const companions = game.party.map(member => member.id).sort((a, b) => a - b);
  assert.ok(companions.length > 1);
  for (const [x, y, mapId] of [
    [5, 18, 244], [5, 25, 243], [140, 242, 247], [15, 28, 230],
    [1, 35, 235], [4, 7, 233], [25, 4, 248],
  ]) {
    await route.travel(x, y);
    assert.equal(route.world.map.id, mapId);
  }
  assert.deepEqual([route.position.x, route.position.y], [18, 37]);
  assert.deepEqual(game.party.map(member => member.name), ['Tom']);

  const guard = route.world.map.npcs.find(npc => npc.slot === 0);
  await route.travel(25, 35);
  await route.wait(10 / 48);
  const { x, y, yaw } = route.npcPose(guard);
  assert.deepEqual([x, y, events.viewDirection(yaw)], [18, 30, 0]);
  await route.wait(27 / 48);
  await route.travel(23, 35);
  await route.travel(14, 25);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [248, 14, 25]);
  await route.wait(41 / 48);
  await route.travel(22, 17);
  await route.travel(24, 14);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [248, 24, 14]);
  await route.wait(100 / 48);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [233, 25, 7]);
  assert.deepEqual(game.party.map(member => member.id).sort((a, b) => a - b), companions);
  assert.match(route.lines.join('\n'), /Umajo Danu/);
  assert.ok(game.events.switches.has(297));

  await route.travel(10, 52);
  assert.equal(route.world.map.id, 235);
  await route.wait((34 - game.events.hour) % 24);
  await route.travel(32, 8);
  assert.equal(route.world.map.id, 230);
  await route.travel(24, 5);
  await route.act(24, 4, events.MANIPULATE);
  for (const [x, y, mapId] of [[24, 4, 247], [17, 9, 243], [44, 7, 244], [5, 19, 246]]) {
    await route.travel(x, y);
    assert.equal(route.world.map.id, mapId);
  }
  await route.meet(1);
  assert.equal(game.events.inventory.get(381), 1);
  assert.ok(game.events.switches.has(298));
  assert.match(route.lines.at(-1), /Přeji vám hodně štěstí/);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Umajo: Tom overhears the mining ritual and Kossotto gives the party the scroll', obtainKossottoScroll);

const prepareTorontoReturn = once(async () => {
  const { game, route } = await obtainKossottoScroll();
  assert.deepEqual([game.events.inventory.get(381), game.events.inventory.get(382)], [1, 1]);
  for (const [x, y, mapId] of [
    [5, 18, 244], [5, 25, 243], [140, 242, 247], [15, 28, 230],
    [1, 35, 235], [24, 2, 217],
  ]) {
    await route.travel(x, y);
    assert.equal(route.world.map.id, mapId);
  }
  await route.travel(73, 210);
  await route.act(73, 209, events.USE_ITEM, 395);
  assert.equal(route.world.map.id, 172);

  route.pending[179] = ['answer:15'];
  await route.travel(18, 12);
  assert.equal(route.world.map.id, 173);
  await route.travel(20, 39);
  assert.equal(route.world.map.id, 322);
  await route.travel(82, 9);
  assert.ok(route.scripts.includes(50));
  assert.match(route.lines.join('\n'), /Tom a jeho společníci svolávají Osvícené/);
  assert.ok(game.events.switches.has(49));
  assert.ok(!game.events.switches.has(48));
  for (const id of [381, 382]) assert.ok(!game.events.inventory.has(id));
  for (const id of [384, 391, 392]) assert.equal(game.events.inventory.get(id), 1);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Dji Cantos: both scrolls reach the council and the party receives the seed and Joe’s equipment', prepareTorontoReturn);

const enterLastServiceDeck = once(async () => {
  const checkpoint = await prepareTorontoReturn();
  const game = structuredClone(checkpoint.game);
  const fights = [];
  let seed = 23;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const route = campaign(game, {
    async encounter(group, _background, npc) {
      const battle = await combat.createCombat(source, game, group, random);
      overpower(battle);
      fights.push([group, battle.result]);
      await battle.settle(source, game, false, npc);
      return battle.result;
    },
  });
  await route.enter(322, checkpoint.route.position, true);
  await route.travel(82, 5);
  route.pending[179] = ['answer:14'];
  await route.travel(18, 12);
  await route.travel(20, 39);
  assert.equal(route.world.map.id, 217);
  await route.travel(122, 213);
  await route.act(121, 213, events.MANIPULATE);
  await route.walk('a');
  assert.equal(route.world.map.id, 242);
  await route.travel(30, 99);
  await route.walk('aa');
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [302, 13, 8]);
  assert.ok(route.scripts.includes(56));

  await route.travel(14, 39);
  await route.walk('s');
  for (const [x, y] of [[37, 42], [71, 28], [85, 29], [91, 31]]) await route.travel(x, y);
  await route.act(91, 29, events.MANIPULATE);
  assert.ok(route.scripts.includes(38));
  assert.match(route.lines.join('\n'), /Přehrávání záznamu započalo/);
  assert.deepEqual(fights.at(-1), [151, 'victory']);
  await route.travel(82, 42);
  await route.travel(71, 60);
  await route.act(71, 58, events.TAKE);
  assert.equal(game.events.inventory.get(271), 1);
  await route.travel(97, 60);
  route.codes.push(1712);
  await route.act(97, 58, events.MANIPULATE);
  assert.match(route.lines.join('\n'), /KÓD SOUHLASÍ/i);
  await route.travel(97, 59);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [153, 17, 5]);
  assert.equal(game.events.inventory.get(384), 1);
  assert.deepEqual(route.diagnostics, []);
  return { game, route };
});

test('Toronto: the party broadcasts Joe’s recording and enters the last service deck with the seed', enterLastServiceDeck);

test('Toronto: the service deck opens to the reactor and the seed leads to the epilogue', async () => {
  const checkpoint = await enterLastServiceDeck();
  const game = structuredClone(checkpoint.game);
  const fights = [];
  let seed = 29;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const route = campaign(game, {
    random: () => 0.1, // Take the original successful branch of the wiring checks without Joe.
    async encounter(group, _background, npc) {
      const battle = await combat.createCombat(source, game, group, random);
      overpower(battle, group === 182);
      assert.equal(battle.result, 'victory', `combat group ${group}`);
      fights.push(group);
      await battle.settle(source, game, group === 191, npc);
      return battle.result;
    },
  });
  await route.enter(153, checkpoint.route.position, true);
  const flag = id => game.events.switches.has(id);
  const waitUntil = async (ready, description) => {
    for (let step = 0; step < 32 && !ready(); step++) await route.wait(1 / 48);
    assert.ok(ready(), description);
  };
  const panel = async (x, y) => {
    await route.act(x, y, events.USE_ITEM, 271);
    await route.act(x, y, events.MANIPULATE);
  };
  const openLitDoor = async () => {
    await waitUntil(() => flag(192), 'the door’s control light comes on');
    await route.act(10, 4, events.MANIPULATE);
  };

  await route.travel(14, 10);
  await panel(15, 10);
  await route.travel(11, 4);
  await openLitDoor();
  await route.travel(9, 4);
  await route.travel(9, 10); // The plate opens the robot’s door.
  await route.travel(9, 9);
  const robot = route.world.map.npcs.find(npc => npc.slot === 15);
  await waitUntil(() => route.npcPose(robot)?.y === 9, 'the robot follows through its door');
  await route.travel(10, 17);
  await route.travel(11, 19);
  await waitUntil(() => flag(193), 'the robot steps into the laser');
  assert.ok(game.events.disabledNpcs.has('153:15'));

  await route.travel(26, 9);
  await panel(26, 8);
  await route.travel(9, 4);
  await openLitDoor();
  for (const [x, y] of [[11, 4], [25, 4], [27, 4], [44, 25]]) await route.travel(x, y);
  await panel(44, 24);
  await route.travel(42, 19);
  await panel(43, 19);
  await route.travel(49, 27);
  await route.act(50, 27, events.MANIPULATE);
  await route.travel(54, 27);
  await route.act(55, 27, events.MANIPULATE);
  await route.travel(60, 25);
  await route.travel(60, 22);

  const vm = new events.MapEventState(game.events);
  // GAMETIME.C Next_step runs the square's events again while the party stands on it, so the party sets off as
  // the laser has just switched off, not while it is about to switch on again.
  const crossLaser = async (x, y, steps) => {
    await waitUntil(() => vm.find(route.world.map, x, y, events.STEP) !== undefined, `laser at ${x},${y} switches on`);
    await waitUntil(() => vm.find(route.world.map, x, y, events.STEP) === undefined, `laser at ${x},${y} switches off`);
    await route.walk(steps);
  };
  for (let y = 21; y >= 11; y -= 2) await crossLaser(60, y, 'ww');
  await route.travel(66, 10);
  for (let y = 11; y <= 17; y += 2) await crossLaser(66, y, 'ss');
  assert.doesNotMatch(route.lines.join('\n'), /paprsky anihilovali/);

  await route.travel(71, 20);
  if (!fights.includes(173)) await route.hunt(29);
  for (const [x, y] of [
    [90, 5], [92, 5], [92, 6], [93, 6], [92, 6], [92, 5], [95, 4], [95, 8],
    [94, 8], [94, 7], [94, 8], [93, 8], [92, 8], [91, 8], [91, 7], [95, 7],
  ]) await route.travel(x, y);
  assert.equal(game.events.counters.get(112), 9);
  await route.act(96, 7, events.MANIPULATE);
  assert.ok(flag(36));
  await route.travel(93, 11);
  await route.travel(93, 13);
  if (!fights.includes(191)) await route.hunt(40);
  assert.equal(game.events.inventory.get(273), 1);
  await route.travel(93, 23);
  await route.act(92, 23, events.USE_ITEM, 273);
  await route.travel(93, 40);
  assert.deepEqual([route.world.map.id, route.position.x, route.position.y], [152, 28, 25]);
  assert.ok(flag(37));

  // The AI stays behind the front line and attacks with a laser, so Tom equips a ranged weapon.
  const tom = game.party.find(member => member.id === 1);
  await party.equip(source, game, tom, { item: 43, count: 1 });
  await party.equip(source, game, tom, { item: 45, count: 20 });
  route.pending[12] = ['answer:10', 'answer:11', 'answer:11', 'answer:10', 'answer:11', 'answer:10'];
  await route.travel(16, 22);
  assert.match(route.lines.join('\n'), /Priverovi muži teď otevřeně volají po dohodě/);
  assert.ok(!fights.includes(158));
  assert.equal(fights.at(-1), 182);
  assert.deepEqual(route.scripts, [39, 40, 42, 43, 59, 61]);
  assert.match(route.lines.join('\n'), /hodil Tom zářící semínko na reaktor/i);
  assert.match(route.lines.join('\n'), /Velké dobrodružství skončilo/);
  assert.equal(route.world.map.id, 174);
  assert.ok(route.ended);
  assert.deepEqual(route.diagnostics, []);
});

test('the original Toronto cinematics decode and play in script order', async () => {
  const { Flic } = await moduleFrom('flic');
  const palette = await source.palette(1);
  const originals = [
    [14, 12, '8745c92aa0f084739ce91c98c80faea109fbf6c6956c859b1c6237606f545cda'],
    [15, 4, '64cadf094a5672ed729e94a791f342963601d75a93afe097855c297e468716b9'],
    [16, 30, 'd467e9b817801c8f8c8f3f993b270a7b5da68fe1e3f9894ba9c9865181d7667e'],
    [17, 209, 'd8f50b51a334dcb5f989ebb8409c284b77744a2879da24fbd4e4dfa0ae43f9bc'],
    [18, 68, 'cd7cd5e64b25f4f9e26a2f02a8f99090e8a587b875e77b282857b3d3773e8d86'],
    [19, 43, '40800becdd3b65f2d947034b4f25eea0a29bd17714bd0427a5d7bcd3d48327ce'],
  ];
  for (const [id, frames, digest] of originals) {
    const flic = new Flic(await source.flic(id), palette);
    assert.equal(flic.frames, frames);
    assert.equal(flic.frameMs, 100);
    const hash = createHash('sha256');
    for (let frame = 0; frame < frames; frame++) { flic.next(); hash.update(flic.pixels); }
    assert.equal(hash.digest('hex'), digest, `FLIC ${id}`);
    assert.deepEqual(flic.palette.slice(576), palette.slice(576));
  }

  const calls = [];
  let active;
  for (const [id, mapId, x, y] of [[59, 305, 26, 70], [61, 174, 11, 9]]) {
    await runScript(id, await source.entry('SCRIPT', id), { mapId, position: { x, y, yaw: 0 } }, {
      async show() {}, npc() {}, positionNpc() {}, visibleNpc() {}, quest() {}, sound() {}, async chain() {},
      cinematic: {
        async background() {},
        async start(clip, x, y, mode) { active = [clip, x, y, mode]; },
        async play(frames, repetitions) { calls.push([...active, frames, repetitions]); },
        stop() { active = undefined; },
        async pause() {},
        async fade() {},
      },
    });
  }
  assert.deepEqual(calls, [
    [14, 140, 20, 1, undefined, 1], [15, 20, 0, 0, undefined, 1],
    [16, 0, 0, 3, 29, undefined], [17, 0, 0, 1, 208, undefined],
    [18, 0, 0, 3, undefined, 1], [19, 0, 0, 3, 40, undefined],
  ]);
});

test('actions go through the map, member and item sets; Execute events perform or forbid them (EVELOGIC.C Perform_action)', async () => {
  const { events: progress } = await startOriginalGame(source);
  const vm = new events.MapEventState(progress);
  const item = await events.loadEventSet(source, events.ITEM_EVENT_SET);
  const sets = { members: [{ id: 1, capable: true, sets: [] }], item };
  const service = (await map.loadWorld(source, 150)).map;
  const position = { x: 19, y: 3, yaw: 0 };
  let log = [];
  const effects = {
    async text(id, speaker, npc, raw) { log.push(`text ${raw ?? id}`); },
    async changeCharacter(data) { log.push(`change ${data[1]}:${data[8] | data[9] << 8}`); },
    sound() {}, async change() {},
  };
  const perform = (type, value, extra = 255) => vm.performAction(service, position, effects,
    { type, extra, value, actor: 1, execute: async () => { log.push('done'); return true; } }, sets);

  // The seed (384) may not leave Tom: the item set forbids taking it and says why.
  assert.equal(await perform(events.TAKE_ITEM_FROM_CHAR_ACTION, 384, 19), false);
  assert.deepEqual(log, ['text Tom se nechce vzdát semínka - kvůli kterému bylo tolik potíží a nebezpečí.']);
  // An ordinary item has no chain and simply moves.
  log = [];
  assert.equal(await perform(events.TAKE_ITEM_FROM_CHAR_ACTION, 47, 6), true);
  assert.deepEqual(log, ['done']);
  // The snow ring (377) tells of its curse, then goes on.
  log = [];
  assert.equal(await perform(events.EQUIP_ITEM_ACTION, 377, 13), true);
  assert.match(log[0], /^text .*bílý prsten/);
  assert.equal(log[1], 'done');
  // The niche on the service deck (map 150, chain 34): the text, then Execute stores the pistol, then 250 experience;
  // switch 85 makes it a one-off.
  log = [];
  assert.equal(await perform(events.STORE_ITEM_IN_CHEST_ACTION, 47, 6), true);
  assert.equal(log.length, 3);
  assert.match(log[0], /^text /);
  assert.deepEqual(log.slice(1), ['done', 'change 8:250']);
  assert.ok(progress.switches.has(85));
  log = [];
  assert.equal(await perform(events.STORE_ITEM_IN_CHEST_ACTION, 47, 6), true);
  assert.deepEqual(log, ['done']);
});

test('Czech texts get back the space after a pronoun and their broken variable braces', async () => {
  await loadTextVariables(source);
  const tom = { name: 'Tom', sex: 0 };
  const show = (raw, cast = { leader: tom, inventory: tom, subject: tom }) => textOf(parseDialogueText(raw, cast));
  const ring = (await events.loadEventSet(source, events.ITEM_EVENT_SET)).texts[11];
  assert.match(show(ring), /navlékne bílý prsten jeho na prst, on zjistí/);
  // Written with the space, it stays single.
  assert.match(show('{SUBJ}{NAME} vypije modrou tekutinu. Velká část {HIS } duševní energie'), /část jeho duševní/);
  assert.equal(show('Planoucí tekutina vytriskla(LEAD}{NAME} do tváře!'), 'Planoucí tekutina vytriskla Tom do tváře!');
  assert.equal(show('Jakmile (LEAD}{NAME} použil spínač'), 'Jakmile Tom použil spínač');
  assert.equal(show('podveden. ^ ^ LEAD}{NAME} a další'), 'podveden.\n\nTom a další');
  assert.equal(show('cítí, jakoby jed v HIS }těle neutralizoval!'), 'cítí, jakoby jed v jeho těle neutralizoval!');
  // Ordinary parentheses and capitals are left alone.
  assert.equal(show('Kód (HE) a HELP}'), 'Kód (HE) a HELP}');
});

test('a typed word missing from the dictionary runs the partner\'s UNKNOWN_WORD_ACTION chain (DIALOGUE.C)', async () => {
  const { events: progress } = await startOriginalGame(source);
  const said = [];
  let asked = false;
  await converse(source, { id: 999, name: 'Zkouška', sets: [224], sex: 0, race: 0, profession: 0 }, progress, {
    async present(text, choices) {
      said.push(textOf(text));
      if (asked || !choices.some(choice => choice.value === 'default:0')) return '';
      asked = true;
      return 'default:0';
    },
    async topics(words, lookup) { return String(lookup('xyzzy')); },
    async items() { return ''; },
  });
  assert.ok(said.some(line => line.includes('nemám zrovna náladu vám teď něco vysvětlovat')), said.join('\n'));
  assert.ok(!said.some(line => line.includes('Nerozumím tomu')));
});

test('Sira\'s spells use up Triifalai seeds, camping with Mellthas and a friend falling in the finale run their chains', async () => {
  const { events: progress } = await startOriginalGame(source);
  const vm = new events.MapEventState(progress);
  const [tom, sira] = await Promise.all([981, 984].map(id => events.loadEventSet(source, id)));
  const sets = { members: [{ id: 1, capable: true, sets: [tom] }, { id: 4, capable: true, sets: [sira] }, { id: 5, capable: true, sets: [] }] };
  const deck = (await map.loadWorld(source, 150)).map;
  let log = [];
  const effects = {
    async text(id, speaker, npc, raw) { log.push(`${speaker ?? '-'}: ${raw ?? id}`); },
    async script(id) { log.push(`script ${id}`); return { mapId: deck.id, position: { x: 1, y: 1 } }; },
    hasMember: id => sets.members.some(member => member.id === id),
    equipped: () => 0, sound() {}, async change() {},
  };
  const act = (type, actor, value = 0, extra = 0) => vm.performAction(deck, { x: 19, y: 3, yaw: 0 }, effects,
    { type, extra, value, actor, execute: async () => { log.push('done'); return true; } }, sets);

  // A seed in the pack: one is used and the Dji-Kas spell (class 0) goes off.
  progress.inventory.set(344, 1);
  assert.equal(await act(events.PART_ATTACKS_MAGIC_ACTION, 4, 0, 3), true);
  assert.deepEqual(log, ['done']);
  assert.equal(progress.inventory.get(344) ?? 0, 0);
  // None left: the spell is forbidden, Sira complains and the first time Tom asks about the seeds (switch 74).
  log = [];
  assert.equal(await act(events.CAST_SPELL_ACTION, 4, 0, 3), false);
  assert.match(log[0], /^4: .*Už nemám žádné semínka Triifalai/);
  assert.match(log[1], /^1: .*Opravdu ta semínka potřebuješ/);
  assert.ok(progress.switches.has(74));
  log = [];
  assert.equal(await act(events.CAST_SPELL_ACTION, 4, 0, 3), false);
  assert.equal(log.length, 1);
  // Another member's spell is not hers to pay for.
  log = [];
  assert.equal(await act(events.CAST_SPELL_ACTION, 1, 0, 3), true);
  assert.deepEqual(log, ['done']);

  // Camping (no actor) with Mellthas: scenario 60 once (switch 597), then the camp.
  log = [];
  assert.equal(await act(events.MAKE_CAMP_ACTION, undefined), true);
  assert.deepEqual(log, ['script 60', 'done']);
  log = [];
  await act(events.MAKE_CAMP_ACTION, undefined);
  assert.deepEqual(log, ['done']);

  // In the final battle (switch 83) Tom's set answers a friend falling, not his own fall: the first fall only marks
  // switch 82, the next one brings the cries about the android and the shining seed.
  progress.switches.add(83);
  log = [];
  await act(events.PART_DIES_ACTION, 4);
  assert.deepEqual(log, ['done']);
  assert.ok(progress.switches.has(82));
  log = [];
  await act(events.PART_DIES_ACTION, 4);
  assert.match(log.join('\n'), /Tahle prokletá věc nás zničí[\s\S]*Semínko! Začíná svítit/);
  log = [];
  await act(events.PART_DIES_ACTION, 1);
  assert.deepEqual(log, ['done']);
});

test('MAIN.EXE full audit fixes: dialogue tags, fled monster XP, frozen AI, QUERY 10/35, PLAY_ANIMATION, load_pal/sound_fx_off, XMI/WAVELIB0', async () => {
  // 1. Unknown 4-char tags like {WRNR----} are silently skipped (TEXTCOMM.C), {UNKN}/{RIGH}/{WO RD...} work.
  const parsed = parseDialogueText('{RIGH}"{UNKN}??? {WRNR----}{WO RDBathrig}"', { leader: { name: 'Tom', sex: 0 }, unknownWord: 'foo' });
  assert.equal(parsed.align, 'right');
  assert.equal(textOf(parsed), '"foo??? "');
  assert.deepEqual(parsed.words, ['Bathrig']);

  // 2. Fled monsters do NOT grant XP (COMBAT.C Destroy_participant), and 0 XP yields 0 per member; frozen monsters wait.
  const game = await gratogel();
  const battle = await combat.createCombat(source, game, 182);
  const enemy = battle.fighters.find(f => f.side === 'monster');
  enemy.frozen = battle.round + 2;
  assert.deepEqual(monsterAi.chooseMonsterAction(battle, enemy, new Set()), { kind: 'wait' });
  enemy.frozen = 0;
  enemy.left = true;
  assert.equal(battle.spoils().experience, 0);
  assert.equal(battle.experiencePerMember(), 0);

  // 3. QUERY 10 (WAITING_QM_TYPE), QUERY 35 (Demo_version = false), and PLAY_ANIMATION (event 24).
  const vm = new events.MapEventState({ switches: new Set(), disabledChains: new Set(), openDoors: new Set(), lootedChests: new Set(), inventory: new Map() });
  const dummyMap = {
    id: 115, width: 10, height: 10, kind: '2d', flags: 0, music: 0, layoutId: 1, paletteId: 1, animationTicks: 1,
    cells: new Uint8Array(0), npcs: [], automapPoints: [],
    events: {
      zones: [], chains: [0],
      blocks: [
        // 0: QUERY 10 (WAITING), false -> 2, true -> 1
        { data: new Uint8Array([12, 10, 0, 0, 0, 0, 0, 0, 2, 0]), next: 1 },
        // 1: PLAY_ANIMATION id=7, reps=2, relative=2, mode=1, x=12, y=-4
        { data: new Uint8Array([24, 7, 2, 2, 1, 0, 12, 0, 0xfc, 0xff]), next: 2 },
        // 2: QUERY 35 (DEMO_VERSION), false -> 0xffff, true -> 3
        { data: new Uint8Array([12, 35, 0, 0, 0, 0, 0, 0, 0xff, 0xff]), next: 3 },
        // 3: unreachable marker
        { data: new Uint8Array([13, 0, 1, 0, 0, 0, 99, 0, 0, 0]), next: 0xffff },
      ],
    },
  };
  const played = [];
  const runWait = async isWaiting => {
    played.length = 0;
    await vm.run(dummyMap, 0, { x: 3, y: 4, yaw: 0 }, {
      waiting: () => isWaiting,
      async playAnimation(anim) { played.push(anim); },
      async text() {}, async exit() {}, async change() {}, sound() {}, async chest() {}, async unlock() {},
    }, { x: 3, y: 4, trigger: events.STEP });
  };
  await runWait(false);
  assert.equal(played.length, 0);
  await runWait(true);
  assert.equal(played.length, 1);
  assert.deepEqual(played[0], { id: 7, repetitions: 2, relative: true, mode: 1, x: 12, y: -4, tile: { x: 3, y: 4 } });
  assert.equal(vm.progress.switches.has(99), false, 'QUERY 35 (Demo_version) is false in retail');

  // 4. SCRIPT.C load_pal and sound_fx_off invoke their callbacks.
  const calls = [];
  await runScript(1, new TextEncoder().encode('load_pal 21\nsound_fx_off\n'), { mapId: 1, position: { x: 1, y: 1, yaw: 0 } }, {
    async show() {}, npc() {}, positionNpc() {}, visibleNpc() {}, quest() {}, sound() {},
    async loadPalette(id) { calls.push(['pal', id]); },
    stopSounds() { calls.push(['sfx_off']); },
  });
  assert.deepEqual(calls, [['pal', 21], ['sfx_off']]);

  // 5. All 46 SONGS0.XLD XMI songs and 22 non-empty WAVELIB0.XLD libraries parse cleanly.
  let parsedSongs = 0, parsedWaves = 0;
  for (let id = 1; id <= 46; id++) {
    const song = xmiPlayer.parseXmi(await source.entry('SONGS', id));
    assert.ok(song.events.length > 0 && song.durationTicks > 0, `Song ${id} should contain XMI events`);
    parsedSongs++;
  }
  for (let id = 1; id <= 36; id++) {
    const bytes = await source.entry('WAVELIB', id).catch(() => new Uint8Array(0));
    if (!bytes.length) continue;
    const samples = xmiPlayer.parseWaveLib(bytes);
    assert.ok(samples.length > 0, `WaveLib ${id} should contain PCM samples`);
    parsedWaves += samples.length;
  }
  assert.equal(parsedSongs, 46);
  assert.equal(parsedWaves, 170);
});

test('OPL2 timbre library, XMI FOR-loops, and JSON save backup roundtrip cleanly', async () => {
  // 1. DRIVERS/ALBISND.OPL parses all 181 Miles Sound System OPL2 timbres across bank 0 (melodic) and bank 127 (drums).
  const oplPath = join(dataDir, 'DRIVERS', 'ALBISND.OPL');
  if (existsSync(oplPath)) {
    const timbres = xmiPlayer.parseOplTimbres(new Uint8Array(readFileSync(oplPath)));
    assert.equal(timbres.size, 181);
    assert.ok(timbres.has('0:0'), 'melodic patch 0 exists');
    assert.ok(timbres.has('127:36'), 'drum patch 36 exists');
  }

  // 2. XMI FOR-loop controllers: CC 116=0 sets loopStartTick; CC 116=2 + CC 117=127 unrolls a 2x loop.
  const evnt = Uint8Array.from([
    0x10,                         // delay 16
    0xb0, 116, 0,                 // CC 116=0 (infinite loop start at tick 16)
    0xb0, 116, 2,                 // CC 116=2 (repeat 2x)
    0x90, 60, 100, 10,            // note C4 vel 100 dur 10
    0x0c,                         // delay 12
    0xb0, 117, 127,               // CC 117=127 (FOR_LOOP_NEXT)
    0xff, 0x2f, 0x00,             // end of track
  ]);
  const xmi = new Uint8Array(8 + evnt.length);
  xmi.set([0x45, 0x56, 0x4e, 0x54, 0, 0, 0, evnt.length], 0);
  xmi.set(evnt, 8);
  const parsed = xmiPlayer.parseXmi(xmi);
  assert.equal(parsed.loopStartTick, 16);
  const notes = parsed.events.filter(e => e.kind === 'note');
  assert.equal(notes.length, 2, 'finite FOR-loop unrolls the inner note twice');
  assert.deepEqual(notes.map(n => n.tick), [16, 28]);

  // 3. JSON save backup preserves Map, Set, and Uint8Array (automap tiles) and validates GameState.
  const game = await startOriginalGame(source);
  game.location = { mapId: 300, x: 31, z: 76, yaw: 0, pitch: 0 };
  game.events.switches.add(42);
  game.events.automaps = new Map([[110, Uint8Array.from([1, 3, 7, 15])]]);
  game.events.npcPoses = new Map([['110:2', { x: 10, y: 12, yaw: 1.5 }]]);
  const json = saves.serializeSaveBackup([{ slot: 0, record: { version: 1, name: 'QS', savedAt: 12345, edition: 'test', state: game } }]);
  const restored = saves.parseSaveBackup(json);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].slot, 0);
  const state = restored[0].record.state;
  assert.ok(state.events.switches instanceof Set && state.events.switches.has(42));
  assert.ok(state.events.automaps instanceof Map);
  assert.deepEqual([...state.events.automaps.get(110)], [1, 3, 7, 15]);
  assert.deepEqual(state.events.npcPoses.get('110:2'), { x: 10, y: 12, yaw: 1.5 });
});

test('DOS save export roundtrip, OPL2 KSL/feedback, journal/automap notes, and 2D PartyPathRing', async () => {
  // 1. OPL2 KSL attenuation and self-feedback waveform synthesis.
  assert.equal(xmiPlayer.oplKslAttenuationDb(0, 84), 0);
  assert.equal(xmiPlayer.oplKslAttenuationDb(1, 60), 1.5);
  assert.equal(xmiPlayer.oplKslAttenuationDb(2, 60), 3.0);
  assert.equal(xmiPlayer.oplKslAttenuationDb(3, 72), 12.0);
  const pureSine = xmiPlayer.oplFeedbackWaveform(0, 0, 128);
  const fedSine = xmiPlayer.oplFeedbackWaveform(0, 6, 128);
  let maxDiff = 0;
  for (let i = 0; i < 128; i++) maxDiff = Math.max(maxDiff, Math.abs(pureSine[i] - fedSine[i]));
  assert.ok(maxDiff > 0.25, `OPL2 feedback level 6 should shape the waveform (diff=${maxDiff})`);

  // 2. Journal entries, custom automap notes, and AUTO_SAVE_SLOT roundtrip in JSON backup.
  const game = await startOriginalGame(source);
  game.location = { mapId: 300, x: 31.5, z: 76.5, yaw: 0, pitch: 0 };
  game.events.journal = [{ text: 'Joe: Vítej na Torontu.', speaker: 'Joe', day: 1, hour: 8, mapId: 300 }];
  game.events.automapNotes = new Map([['110:12:18', 'Žlutý klíč']]);
  const backup = saves.serializeSaveBackup([{ slot: saves.AUTO_SAVE_SLOT, record: { version: 1, name: 'Auto', savedAt: 99, edition: 'test', state: game } }]);
  const restoredBackup = saves.parseSaveBackup(backup);
  assert.equal(restoredBackup.length, 1);
  assert.equal(restoredBackup[0].slot, saves.AUTO_SAVE_SLOT);
  assert.equal(restoredBackup[0].record.state.events.journal[0].speaker, 'Joe');
  assert.equal(restoredBackup[0].record.state.events.automapNotes.get('110:12:18'), 'Žlutý klíč');

  // 3. Binary DOS save export (SAVE.001) roundtrips cleanly through importDosSave.
  game.party[0].gold = 777;
  game.party[0].rations = 15;
  game.party[0].stats.experience = 4321;
  game.events.switches.add(17);
  game.events.openDoors.add(9);
  game.events.counters = new Map([[5, 42]]);
  game.events.lightState = 2;
  game.events.mapMusic = 11;
  game.events.npcPoses = new Map([['300:3', { x: 25, y: 40, yaw: 0 }]]);
  game.events.automaps = new Map([[110, Uint8Array.from([1, 1, 0, 1])]]);
  const dosBytes = await dosSave.exportDosSave(source, game, 'Roundtrip Test');
  const imported = await dosSave.importDosSave(source, dosBytes);
  assert.equal(imported.name, 'Roundtrip Test');
  assert.equal(imported.state.location.mapId, 300);
  assert.equal(imported.state.party[0].gold, 777);
  assert.equal(imported.state.party[0].rations, 15);
  assert.equal(imported.state.party[0].stats.experience, 4321);
  assert.equal(imported.state.events.switches.has(17), true);
  assert.equal(imported.state.events.openDoors.has(9), true);
  assert.equal(imported.state.events.counters.get(5), 42);
  assert.equal(imported.state.events.lightState, 2);
  assert.equal(imported.state.events.mapMusic, 11);
  assert.deepEqual(imported.state.events.npcPoses.get('300:3'), { x: 25, y: 40, yaw: 0 });
  assert.deepEqual([...imported.state.events.automaps.get(110)], [1, 1, 0, 1]);

  // 4. 2D PartyPathRing traces a 90-degree corner pixel-by-pixel without cutting corners.
  const ring = new movement.PartyPathRing(256);
  ring.reset({ x: 1, z: 5, yaw: 0, state: 0 });
  ring.recordMove({ x: 3, z: 5, yaw: 0, state: 0 }, 16); // 32 px east
  ring.recordMove({ x: 3, z: 3, yaw: 0, state: 0 }, 16); // 32 px north
  const corner = ring.at(32);
  assert.ok(Math.abs(corner.x - 3) < 0.05 && Math.abs(corner.z - 5) < 0.05,
    `Follower 32 px behind should stand right at corner (3,5), got (${corner.x},${corner.z})`);

  // 5. Combat Repeat Orders (R) & Auto-Round + 16-bit stereo WAV encoder.
  const battle = await combat.createCombat(source, await gratogel(), 4, () => 0.5);
  assert.ok(battle.queueAutoOrders() > 0, 'queueAutoOrders assigns actions to party members');
  battle.resolveRound();
  battle.orders.clear();
  assert.ok(battle.repeatLastOrders() > 0, 'repeatLastOrders re-queues previous round orders');

  const wav = xmiPlayer.encodeWav16(Float32Array.from([0, 0.5, -0.5, 1]), Float32Array.from([0, -0.5, 0.5, -1]), 22050);
  assert.equal(wav.length, 44 + 4 * 4);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), 'WAVE');

  // 6. HD 62/38 hybrid blending and portrait style switcher.
  assert.equal(hd.hybridChannel(100, 200), 138);
  assert.equal(hd.hybridChannel(0, 255), 97);
  hd.setHdPortraitStyle('hybrid');
  assert.equal(hd.hdPortraitStyle(), 'hybrid');
  hd.setHdPortraitStyle('remaster');
  assert.equal(hd.hdPortraitStyle(), 'remaster');
});

test('same-map EXIT continues the event chain (Jirinaar closed shop door after closing hour)', async () => {
  const jirinaar = map.parseMap(110, await source.entry('MAPDATA', 110));
  const texts = await source.mapTexts(110);
  const start = new events.MapEventState({ switches: new Set(), disabledChains: new Set(), openDoors: new Set(),
    lootedChests: new Set(), inventory: new Map(), hour: 22 }).find(jirinaar, 71, 53, events.STEP);
  assert.notEqual(start, undefined);

  const shown = [];
  const exits = [];
  const wipes = [];
  const vmClosed = new events.MapEventState({ switches: new Set(), disabledChains: new Set(), openDoors: new Set(),
    lootedChests: new Set(), inventory: new Map(), hour: 22 });
  await vmClosed.run(jirinaar, start, { x: 71, y: 53, yaw: 0 }, {
    async text(id) { shown.push(events.readMapText(texts, id)); },
    async exit(mapId, pos) { exits.push({ mapId, x: pos.x, y: pos.y }); },
    async wipe(type) { wipes.push(type); },
    async change() {},
    sound() {},
  }, { x: 71, y: 53, trigger: events.STEP });

  assert.deepEqual(exits, [{ mapId: 110, x: 71, y: 52 }], 'Closed door bounces party back to (71, 52) on map 110');
  assert.deepEqual(wipes, [0], 'WIPE(0) runs after same-map bounce');
  assert.equal(shown.length, 1);
  assert.match(shown[0], /zavřeny na závoru.*Obchod je určitě zavřen/i);

  // During opening hours (12:00), the same door enters map 119 without showing the closed message.
  const openExits = [];
  const openTexts = [];
  const vmOpen = new events.MapEventState({ switches: new Set(), disabledChains: new Set(), openDoors: new Set(),
    lootedChests: new Set(), inventory: new Map(), hour: 12 });
  await vmOpen.run(jirinaar, start, { x: 71, y: 53, yaw: 0 }, {
    async text(id) { openTexts.push(id); },
    async exit(mapId, pos) { openExits.push({ mapId, x: pos.x, y: pos.y }); },
    async change() {},
    sound() {},
  }, { x: 71, y: 53, trigger: events.STEP });
  assert.equal(openExits[0]?.mapId, 119);
  assert.deepEqual(openTexts, []);
});

test('playthrough regressions: map 200 mosquito loop, Czech double-caps, Argim crystal offer, and dialogue script texts', async () => {
  // 1. Map 200 mosquito chain (block 86..114) loops 111 -> 93 on random miss without throwing and deals 25% HP damage.
  const map200 = map.parseMap(200, await source.entry('MAPDATA', 200));
  const texts200 = await source.mapTexts(200);
  const vm200 = new events.MapEventState({ switches: new Set(), disabledChains: new Set(), openDoors: new Set(),
    lootedChests: new Set(), inventory: new Map() });
  const shown200 = [];
  const changes200 = [];
  let rolls = 0;
  // Roll 0 (block 88, 10% encounter check): hit (< 0.1).
  // Rolls 1..25 (blocks 93..111, wrapping around 111 -> 93 more than twice): miss (0.99), then hit (0.01).
  await vm200.run(map200, 86, { x: 10, y: 10, yaw: 0 }, {
    async text(id) { shown200.push(events.readMapText(texts200, id)); },
    async change() {},
    async changeCharacter(data) { changes200.push([...data]); },
    random() {
      const r = rolls++;
      if (r === 0) return 0.01;
      return r <= 25 ? 0.99 : 0.01;
    },
    sound() {},
  }, { x: 10, y: 10, trigger: events.STEP });
  assert.ok(rolls > 25, `Expected mosquito loop to wrap multiple times (rolls=${rolls})`);
  assert.match(shown200[0] ?? '', /Malá létající/i);
  assert.ok(changes200.some(d => d[0] === 8 && d[1] === 2 && d[2] === 7 && d[8] === 25),
    `Expected CHANGE_DATA 25% LP damage, got ${JSON.stringify(changes200)}`);

  // 2. Czech double-cap shift typos like "NAstalo dlouhé ticho" normalize at render time.
  assert.equal(fixCzechCase('NAstalo dlouhé ticho.'), 'Nastalo dlouhé ticho.');
  assert.equal(textOf(parseDialogueText('NAstalo dlouhé ticho.')), 'Nastalo dlouhé ticho.');

  // 3. Argim (EVNTSET 195) offers {BLOK001} in MC_NO_DEFAULT when party carries a music crystal (278),
  //    and giving it runs EXECUTE (block 121): consumes 1 crystal, sets switch 560, clears switch 559.
  const argim = await npcs.readNpcCharacter(source, 195);
  const { events: argimProgress } = await startOriginalGame(source);
  argimProgress.switches.add(559);
  argimProgress.switches.add(561);
  argimProgress.inventory.set(278, 2);
  let sawCrystalChoice = false;
  const transfers = [];
  await converse(source, argim, argimProgress, {
    async present(_text, choices) {
      const give = choices.find(choice => choice.value === 'default:1');
      if (give) {
        sawCrystalChoice = /hudební krystal/i.test(give.label);
        return 'default:1';
      }
      return choices.at(-1)?.value ?? '';
    },
    async topics() { return ''; },
    async items() { return '278'; },
    async transferItem(item, delta) { transfers.push([item, delta]); },
  });
  assert.ok(sawCrystalChoice, 'Argim should offer {BLOK001} to hand over a music crystal');
  assert.deepEqual(transfers, [[278, -1]]);
  assert.equal(argimProgress.inventory.get(278), 1);
  assert.equal(argimProgress.switches.has(560), true);
  assert.equal(argimProgress.switches.has(559), false);

  // 4. Dialogue-launched SCRIPT 18 (EVNTSET 131, Aliis tour) receives EVNTTXT 131, not MAPTEXT 114 ("Ručník.").
  const aliis = { id: 131, name: 'Aliis', sets: [131], sex: 1, race: 0, profession: 0 };
  const { events: aliisProgress } = await startOriginalGame(source);
  let scriptCall;
  let aliisStep = 0;
  await converse(source, aliis, aliisProgress, {
    async present(_text, choices) {
      if (scriptCall || aliisStep++ > 4) return choices.find(c => c.value === 'default:4')?.value ?? '';
      const tour = choices.find(c => /prohléd|ukázat|dům|ano/i.test(c.label));
      return tour?.value ?? choices[0]?.value ?? '';
    },
    async topics() { return ''; },
    async items() { return ''; },
    async script(id, eventTexts) { scriptCall = { id, eventTexts }; },
  });
  assert.equal(scriptCall?.id, 18);
  assert.match(scriptCall?.eventTexts?.[27] ?? '', /Zde vidíte bazén/);
});
