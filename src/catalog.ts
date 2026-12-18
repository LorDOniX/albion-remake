import './xld.css';
import './catalog.css';
import { Installation, type DataFile } from './assets.ts';
import { tr, translatePage } from './lang.ts';
import { knownDataFiles } from './stored-data.ts';
import { showItems } from './items-catalog.ts';
import { showMonsters } from './monsters-catalog.ts';
import { showSpells } from './spells-catalog.ts';

translatePage();

const page = document.querySelector<HTMLElement>('[data-catalog]')!;
const status = document.querySelector<HTMLElement>('#source')!;
const output = document.querySelector<HTMLElement>('#catalog')!;
const picker = document.querySelector<HTMLInputElement>('#directory')!;
const views = { items: showItems, monsters: showMonsters, spells: showSpells };
const current = page.dataset.catalog as keyof typeof views;
page.querySelector(`a[href="${current}.html"]`)?.setAttribute('aria-current', 'page');

let controller = new AbortController();
async function useSource(files: DataFile[] | File[], label: string) {
  controller.abort();
  controller = new AbortController();
  const { signal } = controller;
  const content = document.createElement('div');
  output.replaceChildren(content);
  status.textContent = tr('Načítám katalog…', 'Loading catalog…');
  try {
    const count = await views[current](new Installation(files), content, signal);
    if (!signal.aborted) status.textContent = `${label} · ${count} ${tr('záznamů', 'entries')}`;
  } catch (error) {
    if (!signal.aborted) {
      content.replaceChildren();
      status.textContent = error instanceof Error ? error.message : String(error);
    }
  }
}

document.querySelector('#choose-directory')!.addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  const files = Array.from(picker.files ?? []);
  picker.value = '';
  if (files.length) void useSource(files, files[0].webkitRelativePath.split('/')[0]);
});

const initial = controller.signal;
void knownDataFiles('../').then(known => {
  const files = known?.files;
  if (initial.aborted) return;
  if (files?.length) void useSource(files, known?.from === 'browser' ? tr('Data uložená v prohlížeči', 'Data stored in browser') : tr('Data ze serveru', 'Server data'));
  else status.textContent = tr('Vyberte složku instalace Albionu.', 'Choose your Albion installation folder.');
}).catch(() => { if (!initial.aborted) status.textContent = tr('Vyberte složku instalace Albionu.', 'Choose your Albion installation folder.'); });
