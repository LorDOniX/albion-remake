import { indexedImage, type Installation } from './assets.ts';
import { GameAudio } from './audio.ts';
import { link, node, playFrames, search, searchKey, select } from './catalog-ui.ts';
import { COMBAT_PALETTES, MAGIC_BURST_DELAY, MAGIC_BURST_MS, MAGIC_SOUND, paintMagicBurst } from './combat-art.ts';
import { combatSpellEffect, combatSpellTarget, scaledSpellDamage } from './combat.ts';
import { capitalizeCzech } from './dialogue.ts';
import { settings } from './game-settings.ts';
import { castStrength, COMBAT_AREA, fieldSpellEffect, magicTalentToStrength, spellClass, type SpellData } from './magic.ts';
import { CONDITIONS, readFighter } from './party.ts';
import { imageCanvas } from './ui.ts';

const schools = [
  { name: 'Magie Dži-Kas (Sira)', caster: 4 },
  { name: 'Druidská magie (Harriet)', caster: 6 },
  { name: 'Magie Osvícených (Mellthas)', caster: 5 },
  { name: 'Magie Kenget Kamulos (Khunag)', caster: 9 },
  { name: 'Škola 5' }, { name: 'Magie monster' }, { name: 'Škola 7' },
];
const schoolName = (index: number) => schools[index]?.name ?? `Škola ${index + 1}`;
const environments = ['Město', 'Podzemí', 'Divočina', 'Interiér', 'Prostředí 5', 'Boj', 'Kosmická loď'];
const conditions = (mask: number) => CONDITIONS.filter((_, index) => mask & (1 << index)).map(label => label.toLocaleLowerCase('cs')).join(', ');

function description(spell: SpellData) {
  const battle = combatSpellEffect(spell.id);
  const field = fieldSpellEffect(spell.id);
  const effects: string[] = [];
  if (battle?.heal || field?.heal) {
    const healing = battle?.heal ?? field?.heal;
    effects.push(`Léčení až ${healing} % maximálního zdraví při plné síle.`);
  }
  if (battle?.cure || field?.cure) {
    for (const [mask, context] of (battle?.cure === field?.cure
      ? [[battle?.cure, '']] as const : [[battle?.cure, ' v boji'], [field?.cure, ' mimo boj']] as const)) {
      if (mask) effects.push(`Léčí${context}: ${conditions(mask)}.`);
    }
  }
  if (battle?.shield) effects.push(`Zvyšuje obranu a odolnost vůči magii ${battle.shield === 'self' ? 'sesilatele' : 'spojence'} až o 100 % na 1–10 herních hodin.`);
  if (battle?.freeze) effects.push('Dočasně zmrazí cíl.');
  if (battle?.blind) effects.push('Dočasně oslepí cíl.');
  if (battle?.sleep) effects.push('Uspí cíl.');
  if (battle?.condition) effects.push(`Způsobí stav: ${conditions(battle.condition)}.`);
  if (battle?.panic) effects.push('Vyvolá paniku nebo sníží morálku nepřátel.');
  if (battle?.hurry) effects.push('Dočasně zrychlí postavu.');
  if (battle?.berserk) effects.push('Vyvolá bojové zuření.');
  if (battle?.drain) effects.push(`Přenáší až ${settings.spells.rules.drainPercent} % maxima ${battle.drain === 'health' ? 'zdraví' : 'magie'} cíle k sesilateli.`);
  if (battle?.banish) effects.push(battle.banish === 'demon' ? 'Zapudí démona s výjimkou koncových nepřátel.' : 'Vyřadí cíl s výjimkou koncových nepřátel.');
  if (battle?.mega) effects.push('Vyřadí náhodně vybranou část nepřátel podle síly kouzla a jejich odolnosti.');
  if (battle?.undefended) effects.push('Obchází magickou obranu.');
  if (battle?.trap) effects.push(`${battle.trap.lasting ? 'Opakovaně působící past' : 'Jednorázová past'} ${battle.area === 'row' ? 'v celé řadě' : 'na jednom poli'}.`);
  if (battle?.disarm) effects.push('Odstraní past z vybraného pole.');
  if (battle?.blink) effects.push('Přemístí vybraného bojovníka na volné pole.');
  if (battle?.inspect) effects.push('Ukáže zdraví nepřátel.');
  if (battle?.flee) effects.push('Umožní okamžitý ústup vlastní straně.');
  if (field?.light) effects.push('Osvětlí okolí družiny.');
  if (field?.map) effects.push('Zobrazí 3D mapu včetně postav a nestvůr.');
  if (field?.recover) effects.push('Obnoví zdraví a magii družiny a odstraní vyčerpání.');
  return effects.join(' ') || (battle?.damage ? 'Přímé poškození cíle.' : 'Účinek zatím není ve webové hře obsloužený.');
}

function damageLabel(spell: SpellData, start: number) {
  const effect = combatSpellEffect(spell.id);
  const damage = effect?.damage ?? effect?.trap?.damage;
  if (damage) return `${scaledSpellDamage(damage, start)} → ${scaledSpellDamage(damage, 100)} ŽB`;
  const drain = settings.spells.rules.drainPercent;
  if (effect?.drain === 'health') return `${Math.max(1, Math.floor(start * drain / 100))} → ${drain} % max. ŽB cíle`;
  if (effect?.banish || effect?.mega) return 'Až celé aktuální zdraví cíle';
  return '—';
}

function targetLabel(spell: SpellData) {
  const effect = combatSpellEffect(spell.id);
  if (effect?.shield === 'self') return 'Sesilatel';
  if (effect?.flee) return 'Vlastní strana';
  if (effect?.blink) return 'Bojovník a volné pole';
  if (effect?.trap || effect?.disarm) return effect.area === 'row' ? 'Řada polí' : 'Pole';
  const { allies, scope } = combatSpellTarget(spell);
  if (scope === 'one') return allies ? 'Jeden spojenec' : 'Jeden nepřítel';
  if (scope === 'row') return allies ? 'Řada spojenců' : 'Řada nepřátel';
  if (scope === 'all') return allies ? 'Všichni spojenci' : 'Nepřátelská strana';
  return '—';
}

export async function showSpells(source: Installation, container: HTMLElement, signal: AbortSignal) {
  const audio = new GameAudio();
  audio.setInstallation(source);
  const [rawSpells, casters, backdrop] = await Promise.all([
    source.spellsList(),
    Promise.all(schools.map(school => school.caster ? readFighter(source, school.caster, false).then(({ character }) => character.stats).catch(() => undefined) : undefined)),
    Promise.all([source.palette(COMBAT_PALETTES[0]), source.entry('COMBACK', 1)])
      .then(([palette, bytes]) => imageCanvas(indexedImage(bytes, 360, 192, 1, false, 'Bojové pozadí'), palette)).catch(() => undefined),
  ]);
  const spells = rawSpells.map(spell => ({ ...spell, name: capitalizeCzech(spell.name) }));
  if (signal.aborted) return 0;
  const initialPower = (spell: SpellData) => {
    const stats = casters[spellClass(spell.id)];
    const original = stats?.spells[spell.id];
    return castStrength(original ?? (stats?.attributes[7].value ?? 0) * magicTalentToStrength());
  };
  const availableSchools = [...new Set(spells.map(spell => spellClass(spell.id)))];
  const school = select('Škola kouzel', [['', 'Všechny školy'], ...availableSchools.map((id): [string, string] => [String(id), schoolName(id)])]);
  const { field, input } = search('Hledat podle názvu nebo ID');
  const count = node('output', '', 'meta');
  count.setAttribute('aria-live', 'polite');
  const controls = node('div', '', 'catalog-toolbar');
  controls.append(field, school.field, count);
  const results = node('div', '', 'catalog-spell-groups');
  const listing = node('section', '', 'panel');
  listing.append(controls, results);

  const preview = node('section', '', 'panel catalog-detail catalog-spell-preview');
  preview.setAttribute('aria-label', 'Přehrávač kouzel');
  const view = node('canvas', '', 'catalog-canvas');
  view.width = 360;
  view.height = 192;
  view.setAttribute('role', 'img');
  view.setAttribute('aria-label', 'Ukázka bojového efektu');
  const ctx = view.getContext('2d')!;
  const heading = node('h2', 'Animace kouzla');
  const explanation = node('p', 'Vyberte kouzlo v seznamu.', 'meta');
  const play = node('button', 'Přehrát ukázku', 'secondary');
  play.type = 'button';
  play.disabled = true;
  const playbackStatus = node('output', '', 'meta');
  playbackStatus.setAttribute('aria-live', 'polite');
  const sound = node('label', '', 'check');
  const volume = node('input');
  volume.type = 'checkbox';
  volume.checked = true;
  sound.append(volume, ' Zvuk');
  const buttons = node('div', '', 'catalog-preview-controls');
  buttons.append(play, sound);
  preview.append(heading, view, explanation, buttons, playbackStatus);
  container.className = 'catalog-split catalog-spells';
  container.append(listing, preview);
  const draw = () => {
    ctx.clearRect(0, 0, view.width, view.height);
    if (backdrop) ctx.drawImage(backdrop, 0, 0);
  };
  draw();

  let active: SpellData | undefined;
  let playback: AbortController | undefined;
  function cancel() {
    playback?.abort();
    audio.setMuted(true);
    playbackStatus.textContent = '';
    draw();
  }
  signal.addEventListener('abort', () => { playback?.abort(); audio.dispose(); }, { once: true });
  volume.addEventListener('change', () => { if (!volume.checked) audio.setMuted(true); }, { signal });
  function choose(spell: SpellData) {
    cancel();
    active = spell;
    heading.textContent = spell.name;
    const effect = combatSpellEffect(spell.id);
    const combat = Boolean(effect && spell.contexts & (1 << COMBAT_AREA));
    play.disabled = !combat;
    const noBurst = effect?.inspect || effect?.flee;
    explanation.textContent = combat
      ? noBurst ? 'Při seslání zazní herní zvuk. Výsledek se projeví v souboji.'
        : 'Ukázka používá stejný efekt zásahu jako webový souboj.'
      : 'Webová hra pro toto kouzlo nepřehrává samostatnou bojovou animaci.';
    for (const anchor of results.querySelectorAll<HTMLAnchorElement>('a')) {
      if (anchor.hash === `#${spell.id}`) anchor.setAttribute('aria-current', 'true');
      else anchor.removeAttribute('aria-current');
    }
  }

  play.onclick = () => {
    if (!active) return;
    cancel();
    playback = new AbortController();
    playbackStatus.textContent = 'Přehrává se…';
    const effect = combatSpellEffect(active.id);
    const { allies, scope } = combatSpellTarget(active);
    const positions = effect?.flee || effect?.inspect ? []
      : effect?.area === 'row' ? [43, 99, 155, 211, 267, 323]
      : (scope === 'all' || scope === 'row') ? [116, 172, 228] : [172];
    if (volume.checked) {
      audio.setMuted(false);
      void audio.play(MAGIC_SOUND);
    }
    const y = allies ? 147 : 110;
    playFrames(MAGIC_BURST_DELAY + MAGIC_BURST_MS, elapsed => {
      draw();
      for (const x of positions) paintMagicBurst(ctx, x, y, elapsed - MAGIC_BURST_DELAY);
    }, () => {
      draw();
      playbackStatus.textContent = 'Přehráno.';
    }, playback.signal);
  };

  function render() {
    const query = searchKey(input.value);
    const filtered = spells.filter(spell => (!school.control.value || spellClass(spell.id) === Number(school.control.value))
      && searchKey(`${spell.id} ${spell.name}`).includes(query));
    count.textContent = `${filtered.length} z ${spells.length} kouzel`;
    results.replaceChildren();
    for (const id of availableSchools) {
      const entries = filtered.filter(spell => spellClass(spell.id) === id);
      if (!entries.length) continue;
      const group = node('section');
      group.append(node('h2', schoolName(id)));
      const viewport = node('div', '', 'catalog-scroll');
      const table = node('table', '', 'catalog-table catalog-spell-table');
      const header = table.createTHead().insertRow();
      for (const label of ['Kouzlo', 'Úroveň', 'Mana', 'Poškození od začátku → maximum', 'Účinek']) {
        const cell = node('th', label);
        cell.scope = 'col';
        header.append(cell);
      }
      const body = table.createTBody();
      for (const spell of entries) {
        const row = body.insertRow();
        row.id = String(spell.id);
        const name = node('th');
        name.scope = 'row';
        const anchor = link('spells', spell.id, spell.name);
        anchor.addEventListener('click', event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !matchMedia('(max-width: 860px)').matches) return;
          event.preventDefault();
          if (location.hash !== anchor.hash) history.pushState(null, '', anchor.hash);
          choose(spell);
          preview.scrollIntoView({ block: 'start' });
        });
        if (spell === active) anchor.setAttribute('aria-current', 'true');
        name.append(anchor, node('small', `#${spell.id}`));
        const strength = initialPower(spell);
        const damage = node('td', damageLabel(spell, strength));
        if (damage.textContent !== '—') damage.append(node('small', `Síla ${strength} % → 100 %`));
        const info = node('td', description(spell));
        const contexts = environments.filter((_, bit) => spell.contexts & (1 << bit)).join(', ');
        const target = targetLabel(spell);
        info.append(node('small', target === '—' ? contexts : `${target} · ${contexts}`));
        row.append(name, node('td', String(spell.level)), node('td', String(spell.cost)), damage, info);
      }
      viewport.append(table);
      group.append(viewport);
      results.append(group);
    }
    if (!filtered.length) results.append(node('p', 'Žádné kouzlo neodpovídá filtru.', 'empty'));
  }
  controls.append(node('p', 'Poškození je uvedené před odporem cíle. Počáteční síla vychází z výchozí postavy dané školy, u magie monster je srovnávací základ 1 %.', 'meta catalog-spell-note'));
  function fromHash(scroll: boolean) {
    const spell = spells.find(spell => spell.id === Number(location.hash.slice(1)));
    if (spell) {
      choose(spell);
      if (scroll) document.getElementById(String(spell.id))?.scrollIntoView({ block: 'center' });
    }
  }
  window.addEventListener('hashchange', () => fromHash(false), { signal });
  school.control.addEventListener('change', render, { signal });
  input.addEventListener('input', render, { signal });
  render();
  if (location.hash) fromHash(true);
  else if (spells[0]) choose(spells[0]);
  return spells.length;
}
