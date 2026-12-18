import type { Installation, ItemPacket } from './assets.ts';
import { ANIMATION_LABELS, COMBAT_FRAME_MS, COMBAT_PALETTES, monsterFrame } from './combat-art.ts';
import { ANIMATION } from './combat.ts';
import { link, node, playFrames, search, searchKey, statsList } from './catalog-ui.ts';
import { ATTRIBUTES, effectiveStats, readFighter, SKILLS } from './party.ts';

type Sheet = Awaited<ReturnType<typeof readFighter>>;

export async function showMonsters(source: Installation, container: HTMLElement, signal: AbortSignal) {
  const ids = await source.ids('MONCHAR');
  const [monsters, palette] = await Promise.all([
    Promise.all(ids.map(id => readFighter(source, id, true))),
    source.palette(COMBAT_PALETTES[0]).catch(() => undefined),
  ]);
  if (signal.aborted) return 0;

  const sidebar = node('section', '', 'panel');
  sidebar.setAttribute('aria-label', 'Seznam monster');
  const controls = node('div', '', 'catalog-toolbar');
  const { field, input } = search('Hledat podle názvu nebo ID');
  const count = node('output', '', 'meta');
  count.setAttribute('aria-live', 'polite');
  controls.append(field, count);
  const list = node('ul', '', 'rows catalog-monsters');
  sidebar.append(controls, list);
  const detail = node('section', '', 'panel catalog-detail');
  detail.setAttribute('aria-label', 'Detail monstra');
  container.className = 'catalog-split';
  container.append(sidebar, detail);

  const graphics = new Map<number, Promise<HTMLCanvasElement[]>>();
  const framesFor = (id: number) => {
    if (!graphics.has(id)) graphics.set(id, palette && id ? source.monsterGraphics(id)
      .then(frames => signal.aborted ? [] : frames.map((frame, index) => monsterFrame(frame, palette, index % 2 === 1)))
      .catch(() => []) : Promise.resolve([]));
    return graphics.get(id)!;
  };

  let active: Sheet | undefined;
  let selection = new AbortController();
  const stopSelection = () => selection.abort();
  signal.addEventListener('abort', stopSelection, { once: true });

  const updateList = () => {
    const query = searchKey(input.value);
    const filtered = monsters.filter(({ character }) => searchKey(`${character.id} ${character.name}`).includes(query));
    count.textContent = `${filtered.length} z ${monsters.length} monster`;
    list.replaceChildren(...filtered.map(({ character }) => {
      const item = node('li');
      const itemLink = link('monsters', character.id, '');
      itemLink.append(node('span', String(character.id), 'catalog-id'), node('span', character.name));
      if (character.id === active?.character.id) itemLink.setAttribute('aria-current', 'true');
      item.append(itemLink);
      return item;
    }));
    if (!filtered.length) list.append(node('li', 'Žádné monstrum neodpovídá filtru.', 'empty'));
    return filtered;
  };

  async function show(monster: Sheet) {
    if (monster === active) return;
    active = monster;
    selection.abort();
    selection = new AbortController();
    const current = selection.signal;
    const { character, animations, graphic, scale } = monster;
    updateList();
    const title = node('h2', character.name);
    const metadata = node('p', `ID ${character.id}${graphic ? ` · MONGFX ${graphic}` : ''}`, 'meta');
    detail.replaceChildren(title, metadata, node('p', 'Načítám detail…', 'meta'));
    const [frames, stats, equipment, loot, spells] = await Promise.all([
      framesFor(graphic),
      effectiveStats(source, character),
      packetNames(source, character.equipment),
      packetNames(source, monster.backpack),
      Promise.all(Object.keys(character.stats.spells).map(Number).map(id => source.spell(id).catch(() => undefined))),
    ]);
    if (current.aborted) return;

    const overview = node('div', '', 'catalog-monster-overview');
    const visual = node('div');
    const statsPanel = node('div');
    const view = node('canvas', '', 'catalog-canvas');
    view.width = 360;
    view.height = 192;
    view.setAttribute('role', 'img');
    view.setAttribute('aria-label', `Bojová grafika: ${character.name}`);
    const ctx = view.getContext('2d')!;
    const idle = animations[ANIMATION.move]?.[0] ?? 0;
    const sprites = frames.filter((_, index) => index % 2 === 0);
    const maxWidth = Math.max(1, ...sprites.map(frame => frame.width * scale.width / 100));
    const maxHeight = Math.max(1, ...sprites.map(frame => frame.height * scale.height / 100));
    const zoom = Math.min(224 / maxWidth, 150 / maxHeight);
    const draw = (logical: number) => {
      ctx.clearRect(0, 0, view.width, view.height);
      const sprite = frames[logical * 2] ?? frames[0];
      const shadow = frames[logical * 2 + 1];
      if (!sprite) return;
      const center = view.width / 2, baseline = 169;
      const width = Math.round(sprite.width * scale.width / 100 * zoom);
      const height = Math.round(sprite.height * scale.height / 100 * zoom);
      ctx.imageSmoothingEnabled = false;
      if (shadow) {
        ctx.globalAlpha = .55;
        ctx.drawImage(shadow, Math.round(center - shadow.width * zoom / 2), Math.round(baseline - shadow.height * zoom * 1.5),
          Math.round(shadow.width * zoom), Math.round(shadow.height * zoom));
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(sprite, Math.round(center - width / 2), baseline - height, width, height);
    };

    visual.append(frames.length ? view : node('p', 'Bojový sprite není dostupný.', 'empty'));
    if (frames.length) {
      draw(idle);
      const clips = animations.map((sequence, index) => ({ sequence, index })).filter(clip => clip.sequence.length);
      const heading = node('h3', 'Bojové animace');
      visual.append(heading);
      if (!clips.length) visual.append(node('p', 'Pro toto monstrum nejsou uložené sekvence.', 'meta'));
      else {
        const options = node('div', '', 'catalog-clips');
        const stop = node('button', 'Zastavit', 'secondary');
        stop.type = 'button';
        stop.disabled = true;
        const motion = node('output', '', 'meta');
        motion.setAttribute('aria-live', 'polite');
        let playback: AbortController | undefined;
        const cancel = () => {
          playback?.abort();
          stop.disabled = true;
          draw(idle);
        };
        current.addEventListener('abort', () => playback?.abort(), { once: true });
        stop.onclick = () => { cancel(); motion.textContent = ''; };
        for (const { sequence, index } of clips) {
          const button = node('button', `${ANIMATION_LABELS[index]} · ${sequence.length}`, 'secondary');
          button.type = 'button';
          button.title = `Přehrát: ${ANIMATION_LABELS[index]} (${sequence.length} snímků)`;
          button.onclick = () => {
            cancel();
            playback = new AbortController();
            stop.disabled = false;
            motion.textContent = `Přehrává se: ${ANIMATION_LABELS[index]}`;
            playFrames(sequence.length * COMBAT_FRAME_MS, elapsed => draw(sequence[Math.floor(elapsed / COMBAT_FRAME_MS)]), () => {
              cancel();
              motion.textContent = `Přehráno: ${ANIMATION_LABELS[index]}`;
            }, playback.signal);
          };
          options.append(button);
        }
        options.append(stop);
        visual.append(options, motion);
      }
    }

    if (stats) {
      const rating = ({ value, max }: { value: number; max: number }) => `${value} / ${max}`;
      statsPanel.append(node('h3', 'Bojové statistiky'), statsList([
        ['Úroveň', stats.level], ['Zdraví', rating(stats.health)], ['Magie', rating(stats.magic)],
        ['Zranění / poškození', stats.damage], ['Obrana', stats.protection], ['Útoky za kolo', character.stats.attacks],
        ['Morálka', monster.morale], ['Taktika (ID)', monster.tactic], ['Odměna (ZK)', monster.experienceReward],
      ]), node('h3', 'Vlastnosti a dovednosti'), statsList([
        ...stats.attributes.map((value, index): [string, string] => [ATTRIBUTES[index], rating(value)]),
        ...stats.skills.map((value, index): [string, string] => [SKILLS[index], rating(value)]),
      ]));
    }
    overview.append(visual, statsPanel);
    detail.replaceChildren(title, metadata, overview);
    if (equipment.length) detail.append(linkList('Výbava', 'items', equipment));
    if (loot.length) detail.append(linkList('Předměty v batohu', 'items', loot));
    const knownSpells = spells.flatMap(spell => spell?.named ? [{ id: spell.id, name: spell.name }] : []);
    if (knownSpells.length) detail.append(linkList('Kouzla', 'spells', knownSpells));
  }

  function chooseFromHash() {
    const monster = monsters.find(({ character }) => character.id === Number(location.hash.slice(1))) ?? monsters[0];
    if (monster) void show(monster).catch(error => {
      if (monster === active && !signal.aborted) detail.textContent = error instanceof Error ? error.message : String(error);
    });
  }
  window.addEventListener('hashchange', chooseFromHash, { signal });
  input.addEventListener('input', updateList, { signal });
  updateList();
  chooseFromHash();
  if (!monsters.length) detail.append(node('p', 'Instalace neobsahuje data monster.'));
  return monsters.length;
}

function packetNames(source: Installation, packets: ItemPacket[]) {
  return Promise.all(packets.map(async ({ item, count }) => {
    const data = await source.item(item).catch(() => undefined);
    return { id: item, name: `${data?.name ?? `Předmět ${item}`}${count > 1 ? ` × ${count}` : ''}` };
  }));
}

function linkList(title: string, page: 'items' | 'spells', entries: { id: number; name: string }[]) {
  const section = node('section', '', 'catalog-related');
  const list = node('ul');
  for (const entry of entries) {
    const item = node('li');
    item.append(link(page, entry.id, entry.name));
    list.append(item);
  }
  section.append(node('h3', title), list);
  return section;
}
