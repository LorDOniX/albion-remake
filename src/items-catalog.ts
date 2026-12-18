import type { Installation } from './assets.ts';
import { link, node, search, searchKey, select } from './catalog-ui.ts';
import { ATTRIBUTES, BODY, ITEM_TYPES, PROFESSIONS, SKILLS } from './party.ts';
import { imageCanvas } from './ui.ts';

type Item = Awaited<ReturnType<Installation['itemsList']>>[number];
const number = new Intl.NumberFormat('cs-CZ');
const gold = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 1 });
const typeName = (type: number) => ITEM_TYPES[type] || (type ? `Typ ${type}` : 'Bez kategorie');
const bonuses = (item: Item) => [
  item.health && `+${item.health} zdraví`,
  item.magic && `+${item.magic} magie`,
  item.attributeBonus && ATTRIBUTES[item.attribute] && `+${item.attributeBonus} ${ATTRIBUTES[item.attribute]}`,
  item.skillBonus && SKILLS[item.skill] && `+${item.skillBonus} ${SKILLS[item.skill]}`,
  item.malus1 && SKILLS[item.skillTax1] && `−${item.malus1} ${SKILLS[item.skillTax1]}`,
  item.malus2 && SKILLS[item.skillTax2] && `−${item.malus2} ${SKILLS[item.skillTax2]}`,
].filter(Boolean).join(', ');
const columns = [
  ['id', 'ID'], ['name', 'Předmět'], ['type', 'Druh'], ['damage', 'Poškození'], ['protection', 'Obrana'],
  ['weight', 'Váha (g)'], ['price', 'Cena (zl.)'], ['slot', 'Výbava'],
] as const;

export async function showItems(source: Installation, container: HTMLElement, signal: AbortSignal) {
  const [items, spells, palette] = await Promise.all([
    source.itemsList(), source.spellsList().catch(() => []), source.palette(19).catch(() => undefined),
  ]);
  if (signal.aborted) return 0;
  const spellNames = new Map(spells.map(spell => [spell.id, spell.name]));
  const icons = new Map<number, string>();
  if (palette) await Promise.all([...new Set(items.map(item => item.icon))].map(async index => {
    const sprite = await source.itemIcon(index).catch(() => undefined);
    if (sprite && !signal.aborted) icons.set(index, imageCanvas(sprite, palette, 0).toDataURL());
  }));
  if (signal.aborted) return 0;

  const panel = node('section', '', 'panel');
  const controls = node('div', '', 'catalog-toolbar');
  const { field, input } = search('Hledat podle názvu nebo ID');
  const types = [...new Set(items.map(item => item.type))].sort((a, b) => typeName(a).localeCompare(typeName(b), 'cs'));
  const kind = select('Druh předmětu', [['', 'Všechny druhy'], ...types.map((type): [string, string] => [String(type), typeName(type)])]);
  const count = node('output', '', 'meta');
  count.setAttribute('aria-live', 'polite');
  controls.append(field, kind.field, count);

  const viewport = node('div', '', 'catalog-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', 'Tabulka předmětů');
  const table = node('table', '', 'catalog-table');
  const header = table.createTHead().insertRow();
  let sort: { key: typeof columns[number][0]; ascending: boolean } = { key: 'id', ascending: true };
  const headers = new Map<typeof sort.key, HTMLTableCellElement>();
  for (const [key, label] of columns) {
    const heading = node('th');
    heading.scope = 'col';
    const button = node('button', label);
    button.type = 'button';
    button.onclick = () => {
      sort = { key, ascending: sort.key !== key || !sort.ascending };
      render();
    };
    heading.append(button);
    headers.set(key, heading);
    header.append(heading);
  }
  for (const label of ['Bonusy a postihy', 'Kouzlo', 'Vlastnosti']) {
    const heading = node('th', label);
    heading.scope = 'col';
    header.append(heading);
  }
  const body = table.createTBody();
  viewport.append(table);
  panel.append(controls, viewport);
  container.append(panel);

  function render() {
    for (const [key, heading] of headers) heading.setAttribute('aria-sort', sort.key === key ? sort.ascending ? 'ascending' : 'descending' : 'none');
    const query = searchKey(input.value);
    const matches = items.filter(item => (!kind.control.value || item.type === Number(kind.control.value))
        && searchKey(`${item.id} ${item.name}`).includes(query))
      .sort((left, right) => {
        const value = (item: Item) => sort.key === 'type' ? typeName(item.type) : item[sort.key];
        const a = value(left), b = value(right);
        const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'cs');
        return (sort.ascending ? order : -order) || left.id - right.id;
      });
    count.textContent = `${matches.length} z ${items.length} předmětů`;
    const rows = document.createDocumentFragment();
    for (const item of matches) {
      const row = node('tr');
      row.id = String(item.id);
      row.append(node('td', String(item.id)));
      const name = node('th');
      name.scope = 'row';
      name.className = 'catalog-item-name';
      const icon = icons.get(item.icon);
      if (icon) {
        const image = node('img');
        image.src = icon;
        image.alt = '';
        image.width = image.height = 24;
        name.append(image);
      }
      name.append(link('items', item.id, item.name));
      row.append(name, node('td', typeName(item.type)), node('td', String(item.damage)), node('td', String(item.protection)),
        node('td', number.format(item.weight)), node('td', gold.format(item.price / 10)),
        node('td', item.slot === 10 ? 'Pravá ruka / ocas Iskai' : BODY[item.slot - 1] || '—'),
        node('td', bonuses(item) || '—'));
      const magic = node('td');
      const spellName = spellNames.get(item.spell);
      if (spellName) magic.append(link('spells', item.spell, spellName));
      else magic.textContent = item.spell ? `Kouzlo ${item.spell}` : '—';
      const traits = [
        item.hands && `Ruce: ${item.hands}`, item.ammo && `Typ střeliva: ${item.ammo}`,
        item.charges && (item.charges === 255 ? 'Neomezené náboje' : `Náboje: ${item.charges}`),
        item.flags & 2 && 'Důležitý', item.stackable && 'Stohovatelný', item.consumed && 'Spotřební',
      ].filter(Boolean);
      const details = node('td', traits.join(' · ') || '—');
      const classes = PROFESSIONS.filter((label, index) => label && item.classes & (1 << index));
      if (item.slot && classes.length) details.title = classes.join(', ');
      row.append(magic, details);
      rows.append(row);
    }
    if (!matches.length) {
      const row = node('tr');
      const empty = node('td', 'Žádný předmět neodpovídá filtru.');
      empty.colSpan = header.cells.length;
      row.append(empty);
      rows.append(row);
    }
    body.replaceChildren(rows);
  }

  input.addEventListener('input', render, { signal });
  kind.control.addEventListener('change', render, { signal });
  render();
  const target = document.getElementById(location.hash.slice(1));
  if (target && body.contains(target)) target.scrollIntoView({ block: 'center' });
  return items.length;
}
