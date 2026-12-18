// Writes the data files of game-settings/ from the original game files: characters.json (INITIAL/PRTCHAR),
// monsters.json (MONCHAR), items.json (ITEMLIST.DAT), spells.json (SPELLDAT.DAT; the rules and the spell effects already
// in the file stay) and potions.json (the item event set). Run from the project root:
//   node tools/export-game-settings.mjs [path to XLDLIBS]
// The rule files (leveling, combat, survival, economy) are not touched.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] ?? 'original-game-czech-language/XLDLIBS');
const out = resolve('game-settings');
const js = mkdtempSync(join(tmpdir(), 'albion-settings-'));
try {
  writeFileSync(join(js, 'package.json'), '{"type":"module"}');
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
    '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
  const load = name => import(pathToFileURL(join(js, 'src', name + '.js')).href);
  const [{ Installation }, { parseFighter, ITEM_TYPES }, { readItemUse }, { ATTRIBUTE_KEYS, SKILL_KEYS, CONDITION_KEYS }] =
    await Promise.all(['assets', 'party', 'events', 'game-settings'].map(load));

  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name);
    const file = new File([readFileSync(path)], entry.name);
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  });
  const source = new Installation(files);

  // Spells first: their names label the spells characters and monsters know.
  const SCHOOLS = ['Dži-Kas', 'Druidská', 'Osvícených', 'Kenget Kamulos', 'Škola 5', 'Monstra', 'Škola 7'];
  const previous = JSON.parse(readFileSync(join(out, 'spells.json'), 'utf8'));
  const spellCount = (await source.read('SPELLDAT.DAT')).length / 5;
  const spells = {};
  const spellNames = new Map();
  for (let id = 1; id <= spellCount; id++) {
    const spell = await source.originalSpell(id);
    const own = previous.spells[id];
    if (!spell.contexts && !own) continue;
    spellNames.set(id, spell.name);
    spells[id] = { name: spell.name, school: SCHOOLS[Math.floor((id - 1) / 30)], cost: spell.cost, level: spell.level,
      ...(own?.combat ? { combat: own.combat } : {}), ...(own?.field ? { field: own.field } : {}) };
  }
  write('spells.json', { rules: previous.rules, spells });

  const ratings = (keys, list) => Object.fromEntries(keys.map((key, index) => [key, { value: list[index].value, max: list[index].max }]));
  async function fighters(family, monster) {
    const result = {};
    for (const id of await source.ids(family)) {
      let fighter;
      try { fighter = parseFighter(await source.entry(family, id), `${family} ${id}`, id, monster); } catch { continue; }
      const { character, experienceReward, morale } = fighter;
      const stats = character.stats;
      result[id] = {
        name: character.name,
        level: stats.level,
        ...(monster ? { experienceReward, morale } : { experience: stats.experience, training: stats.training }),
        gold: character.gold,
        rations: character.rations,
        attacks: stats.attacks,
        health: stats.health,
        magic: stats.magic,
        protection: stats.protection,
        damage: stats.damage,
        attributes: ratings(ATTRIBUTE_KEYS, stats.attributes),
        skills: ratings(SKILL_KEYS, stats.skills),
        ...(monster ? {} : { growth: { levelsPerAttack: stats.growth.levelsPerAttack, healthPerLevel: stats.growth.health,
          magicPerLevel: stats.growth.magic, trainingPerLevel: stats.growth.training } }),
        spells: Object.entries(stats.spells).map(([spell, strength]) =>
          ({ id: Number(spell), name: spellNames.get(Number(spell)) ?? `Kouzlo ${spell}`, strength })),
      };
    }
    return result;
  }
  write('characters.json', await fighters('INITIAL/PRTCHAR', false));
  write('monsters.json', await fighters('MONCHAR', true));

  const LIGHT = 22, DRINK = 10;
  const itemCount = (await source.read('ITEMLIST.DAT')).length / 40;
  const items = {};
  const potions = {};
  for (let id = 1; id <= itemCount; id++) {
    const item = await source.originalItem(id);
    const penalties = [[item.skillTax1, item.malus1], [item.skillTax2, item.malus2]]
      .filter(([skill, value]) => value && SKILL_KEYS[skill]).map(([skill, value]) => ({ skill: SKILL_KEYS[skill], value }));
    items[id] = {
      name: item.name,
      type: ITEM_TYPES[item.type] || `typ ${item.type}`,
      damage: item.damage,
      protection: item.protection,
      health: item.health,
      magic: item.magic,
      ...(item.attributeBonus && ATTRIBUTE_KEYS[item.attribute]
        ? { attributeBonus: { attribute: ATTRIBUTE_KEYS[item.attribute], value: item.attributeBonus } } : {}),
      ...(item.skillBonus && SKILL_KEYS[item.skill] ? { skillBonus: { skill: SKILL_KEYS[item.skill], value: item.skillBonus } } : {}),
      ...(penalties.length ? { skillPenalties: penalties } : {}),
      // Misc[0] is the spell strength of a magic item and the strength of a light; other items use it otherwise.
      ...(item.spell || item.type === LIGHT ? { spellStrength: item.spellStrength, charges: item.charges, maxCharges: item.maxCharges } : {}),
      breakChance: item.breakChance,
      weight: item.weight,
      price: item.price,
    };
    if (item.type !== DRINK) continue;
    const set = await readItemUse(source, id, item.type);
    const potion = { name: item.name };
    for (let index = set?.start, seen = new Set(); set && index !== undefined && set.blocks[index] && !seen.has(index);
      seen.add(index), index = set.blocks[index].next) {
      const data = set.blocks[index].data;
      // CHANGE_DATA: property 2/3 life/magic points, operation 6 adds a percentage of the maximum; property 5
      // operation 0 clears a condition.
      if (data[0] !== 8) continue;
      const amount = data[8] | data[9] << 8, argument = data[6] | data[7] << 8;
      if (data[1] === 2 && data[2] === 6) potion.healthPercent = amount;
      if (data[1] === 3 && data[2] === 6) potion.magicPercent = amount;
      if (data[1] === 5 && data[2] === 0 && CONDITION_KEYS[argument]) potion.cure = CONDITION_KEYS[argument];
    }
    potions[id] = potion;
  }
  write('items.json', items);
  write('potions.json', potions);
} finally {
  rmSync(js, { recursive: true, force: true });
}

function write(name, value) {
  writeFileSync(join(out, name), format(value) + '\n');
  console.log(`game-settings/${name}`);
}

/** JSON with two-space indentation; objects and arrays that fit on a line of 120 characters stay on one. */
function format(value, indent = '') {
  const inline = oneLine(value);
  if (typeof value !== 'object' || value === null || indent.length + inline.length <= 120) return inline;
  const inner = indent + '  ';
  const entries = Array.isArray(value) ? value.map(item => inner + format(item, inner))
    : Object.entries(value).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${format(item, inner)}`);
  return Array.isArray(value) ? `[\n${entries.join(',\n')}\n${indent}]` : `{\n${entries.join(',\n')}\n${indent}}`;
}

function oneLine(value) {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(oneLine).join(', ')}]`;
  const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${oneLine(item)}`);
  return entries.length ? `{ ${entries.join(', ')} }` : '{}';
}
