import type { Installation } from './assets.ts';
import { GameAudio } from './audio.ts';
import { createCombat, readMonsterGroup } from './combat.ts';
import { playCombat } from './combat-ui.ts';
import { ENCOUNTER, word } from './events.ts';
import type { MapData } from './map.ts';
import { settings } from './game-settings.ts';
import { checkLevels, experienceForLevel, readFighter, storePacket } from './party.ts';
import { editPracticeFormation, showCombatLoot } from './party-ui.ts';
import { newGame } from './state.ts';
import { tr } from './lang.ts';

type Phase = { name: string; members: readonly number[]; maps: readonly number[] };

// Campaign order comes from docs/ALBION-POKRYTI-KAMPANE.md. A map can occur in several phases.
const phases: Phase[] = [
  { name: tr('Toronto před odletem', 'Toronto before take-off'), members: [1], maps: [150, 165, 300] },
  { name: tr('Po odletu, před slavností v Jirinaaru', 'After take-off, before the festival in Jirinaar'), members: [1, 2], maps: [165, 166, 111, 110, 113, 123] },
  { name: tr('Po slavnosti, vyšetřování vraždy', 'After the festival, the murder investigation'), members: [1, 2, 3], maps: [110, 113, 114, 116, 122, 164, 200] },
  { name: tr('Po slyšení, se Sirou', 'After the hearing, with Sira'), members: [1, 2, 3, 4], maps: [110, 113, 143, 201] },
  { name: tr('Gratogel po přijetí Mellthase', 'Gratogel after Mellthas joins'), members: [1, 2, 3, 4, 5], maps: [129, 132, 141, 143, 144, 145, 146, 147, 148, 201, 283] },
  { name: tr('Maini po přijetí Khunaga', 'Maini after Khunag joins'), members: [1, 2, 3, 4, 5, 9], maps: [203, 205, 212, 213, 260, 264, 265, 268, 274, 275, 276, 277, 280, 281, 282, 283, 284] },
  { name: tr('Maini s volitelnou Siobhan', 'Maini with the optional Siobhan'), members: [1, 2, 3, 4, 5, 10], maps: [260, 261, 262, 268, 283] },
  { name: tr('Odjezd s Harriet', 'Departure with Harriet'), members: [1, 2, 3, 6, 9], maps: [205, 320, 322, 173] },
  { name: tr('Po odchodu Rainera', 'After Rainer leaves'), members: [1, 3, 6, 9], maps: [81, 172, 173, 217, 219, 231, 233, 235, 239, 242, 322] },
  { name: tr('Tom po zajetí', 'Tom after his capture'), members: [1], maps: [303, 304] },
  { name: tr('Tom s Joem', 'Tom with Joe'), members: [1, 7], maps: [151, 152, 301, 304] },
  { name: tr('Kenget Kamulos a závěr', 'Kenget Kamulos and the ending'), members: [1, 3, 6, 9], maps: [153, 154, 155, 156, 157, 158, 159, 162, 171, 174, 204, 230,
    240, 243, 244, 246, 247, 302, 305, 310, 311, 313] },
  { name: tr('Hornický obřad', 'The miners\' ceremony'), members: [1], maps: [248] },
  { name: tr('Návrat k reaktoru se Semínkem', 'Back to the reactor with the Seed'), members: [1, 3, 6, 9], maps: [152] },
];

const dialog = document.querySelector<HTMLDialogElement>('#practice-setup')!;
const form = document.querySelector<HTMLFormElement>('#practice-form')!;
const title = document.querySelector('#practice-title')!;
const phaseSelect = document.querySelector<HTMLSelectElement>('#practice-phase')!;
const groupSelect = document.querySelector<HTMLSelectElement>('#practice-group')!;
const roster = document.querySelector('#practice-party')!;
const status = document.querySelector('#practice-status')!;
const start = document.querySelector<HTMLButtonElement>('#practice-start')!;
const close = document.querySelector<HTMLButtonElement>('#practice-close')!;
const formation = document.querySelector<HTMLButtonElement>('#practice-formation')!;
const audio = new GameAudio();
const formations = new Map<Phase, Map<number, number>>();

type GroupOption = { id: number; label: string };
export type PracticeTarget = { group: number; background: number; cell?: { x: number; y: number } };

async function groupOption(source: Installation, id: number, names = new Map<number, Promise<string>>()) {
  const slots = await readMonsterGroup(source, id);
  if (!slots.length) throw new Error(`Skupina nepřátel ${id} je prázdná.`);
  const counts = new Map<number, number>();
  for (const slot of slots) counts.set(slot.id, (counts.get(slot.id) ?? 0) + 1);
  const labels = await Promise.all([...counts].map(async ([monster, count]) => {
    let pending = names.get(monster);
    if (!pending) {
      pending = readFighter(source, monster, true).then(({ character }) => character.name, () => tr(`Nepřítel ${monster}`, `Enemy ${monster}`));
      names.set(monster, pending);
    }
    const name = await pending;
    return count > 1 ? `${count}× ${name}` : name;
  }));
  return { id, label: `${id} · ${labels.join(', ')}` };
}

const groupLists = new WeakMap<Installation, Promise<GroupOption[]>>();
function listGroups(source: Installation) {
  const cached = groupLists.get(source);
  if (cached) return cached;
  const names = new Map<number, Promise<string>>();
  const groups = source.ids('MONGRP').then(ids => Promise.all(ids.map(id =>
    groupOption(source, id, names).catch(() => undefined))))
    .then(results => results.filter(group => group !== undefined));
  groupLists.set(source, groups);
  void groups.catch(() => groupLists.delete(source));
  return groups;
}

export async function openPracticeSetup(source: Installation, map: MapData, target?: PracticeTarget) {
  if (dialog.open) return;
  const matched = phases.filter(phase => phase.maps.includes(map.id));
  const choices = matched.length ? matched : [phases[0]];
  const localGroups = new Map<number, number>();
  for (const npc of map.npcs) {
    if (npc.type === 2) localGroups.set(npc.id, 0);
  }
  for (const { data } of map.events.blocks) {
    if (data[0] === ENCOUNTER) {
      const group = word(data, 6), background = word(data, 8);
      if (group && !localGroups.get(group)) localGroups.set(group, background);
    }
  }
  const place = target?.cell ? ` · (${target.cell.x}, ${target.cell.y})` : '';
  title.textContent = tr(`Cvičný souboj · mapa ${map.id}${place}`, `Practice combat · map ${map.id}${place}`);
  phaseSelect.replaceChildren(...choices.map((phase, index) => new Option(phase.name, String(index))));
  document.querySelector<HTMLElement>('#practice-phase-row')!.hidden = choices.length === 1;
  groupSelect.replaceChildren();
  groupSelect.disabled = Boolean(target);
  roster.textContent = '';
  status.textContent = tr('Načítám skupiny nepřátel a družinu…', 'Loading the enemy groups and the party…');
  start.disabled = true;
  formation.disabled = true;
  let busy = false;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const refresh = () => { roster.textContent = `${tr('Družina na úrovni', 'Party at level')} ${settings.leveling.maxLevel} · ${membersOf().map(member => member.name).join(', ')}`; };
  const members = new Map<number, Awaited<ReturnType<typeof readFighter>>>();
  const currentPhase = () => choices[Number(phaseSelect.value)];
  const sheetsOf = () => currentPhase().members.map(id => members.get(id)!);
  const membersOf = () => sheetsOf().map(sheet => sheet.character);
  dialog.addEventListener('close', () => listeners.abort(), { once: true, ...options });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); }, options);
  close.addEventListener('click', () => dialog.close(), options);
  dialog.showModal();
  try {
    const [groups, fighters] = await Promise.all([
      target ? groupOption(source, target.group).then(group => [group]) : listGroups(source),
      Promise.all([...new Set(choices.flatMap(phase => phase.members))].map(id => readFighter(source, id, false))),
    ]);
    if (listeners.signal.aborted || !dialog.open) return;
    for (const sheet of fighters) members.set(sheet.character.id, sheet);
    const appendGroup = (label: string, local: boolean) => {
      const section = document.createElement('optgroup');
      section.label = label;
      for (const group of groups.filter(group => localGroups.has(group.id) === local)) {
        section.append(new Option(group.label, String(group.id)));
      }
      if (section.children.length) groupSelect.append(section);
    };
    if (target) groupSelect.add(new Option(groups[0].label, String(target.group)));
    else {
      appendGroup(tr('Skupiny na mapě', 'Groups on this map'), true);
      appendGroup(tr('Další skupiny ze hry', 'Other groups from the game'), false);
    }
    refresh();
    status.textContent = !groups.length ? tr('V instalaci nejsou žádné skupiny nepřátel.', 'The installation has no enemy groups.')
      : !matched.length ? tr('Mapa nemá přiřazenou fázi kampaně. Cvičnou družinu tvoří Tom.', 'The map has no campaign phase. Tom forms the practice party.') : '';
    const setupMessage = status.textContent;
    if (!groups.length) return;
    start.disabled = formation.disabled = false;
    phaseSelect.addEventListener('change', refresh, options);
    formation.addEventListener('click', async () => {
      if (busy) return;
      busy = start.disabled = formation.disabled = close.disabled = true;
      const phase = currentPhase();
      const layout = newGame();
      layout.party = membersOf();
      layout.formation = formations.get(phase);
      try {
        await editPracticeFormation(dialog, source, layout);
        if (layout.formation) formations.set(phase, layout.formation);
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        busy = start.disabled = formation.disabled = close.disabled = false;
        formation.focus();
      }
    }, options);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const group = target?.group ?? Number(groupSelect.value);
      if (busy || !group) return;
      busy = start.disabled = formation.disabled = close.disabled = true;
      status.textContent = tr('Připravuji bojiště…', 'Preparing the battlefield…');
      audio.setInstallation(source);
      let muted = false;
      try { muted = localStorage.getItem('albion-sound') === '0'; } catch { /* Session defaults apply. */ }
      audio.setMuted(muted);
      try {
        const game = newGame();
        const party = membersOf().map(member => structuredClone(member));
        game.party = party;
        const positions = formations.get(currentPhase());
        if (positions) game.formation = new Map(positions);
        game.events.backpacks = new Map(sheetsOf().map(sheet => [sheet.character.id, structuredClone(sheet.backpackLayout)]));
        for (const sheet of sheetsOf()) for (const packet of sheet.backpack) storePacket(game.events, packet);
        for (const { stats } of party) {
          stats.experience = experienceForLevel(stats.profession, settings.leveling.maxLevel - 1);
        }
        checkLevels(game);
        for (const { stats } of party) {
          stats.level = settings.leveling.maxLevel;
          stats.conditions = 0;
          stats.health.value = stats.health.max;
          stats.magic.value = stats.magic.max;
        }
        const combat = await createCombat(source, game, group);
        const backdrop = target?.background ?? (localGroups.get(group) || map.combatBackground);
        status.textContent = setupMessage;
        const result = await playCombat(source, combat, backdrop, 8, { game, sound: effect => { void audio.play(effect); }, practice: true });
        if (result === 'victory') {
          await combat.settle(source, game, false);
          await showCombatLoot(source, game, await source.palette(map.paletteId), combat.spoils().loot, combat.experiencePerMember());
        }
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        audio.setMuted(true);
        busy = start.disabled = formation.disabled = close.disabled = false;
        start.focus();
      }
    }, options);
  } catch (error) {
    if (!listeners.signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
  }
}
