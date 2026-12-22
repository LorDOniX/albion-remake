// MAINMENU.C: the options window and the saved game list (UI/SELWIN.C Do_select_window), in DOS screen units.
import './main-menu.css';
import { tr } from './lang.ts';
import { OPTION_BARS, options, setOptions, type Options } from './options.ts';

type Text = (id: number, fallback: string) => string;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function modal(host: HTMLElement, popup: HTMLDialogElement, label: string) {
  popup.classList.add('dos-popup', 'dos-window');
  popup.setAttribute('aria-label', label);
  host.append(popup);
  return new Promise<string>(resolve => {
    popup.addEventListener('close', () => { popup.remove(); resolve(popup.returnValue); }, { once: true });
    popup.showModal();
  });
}

export interface NumberBarOptions {
  /** Show a double-arrow `>>` button next to `>` that jumps directly to `max`. */
  maxButton?: boolean;
  /** Custom display formatter for the sliding knob (e.g. broken tenths for gold: `12.5`). */
  format?: (value: number) => string;
  /** Accessible label for the slider. */
  label?: string;
}

/** INPUTNR.C Number_bar: arrows at both ends and the value in a box that slides along the bar. */
export function numberBar(
  value: number,
  min: number,
  max: number,
  change: (value: number) => void,
  options: NumberBarOptions = {},
) {
  const format = options.format ?? String;
  const bar = node('div', undefined, 'dos-number-bar');
  const less = node('button', '<', 'dos-number-step');
  const track = node('div', undefined, 'dos-number-track');
  const knob = node('span', '', 'dos-number-value');
  const more = node('button', '>', 'dos-number-step');
  less.type = more.type = 'button';
  less.setAttribute('aria-label', tr('Méně', 'Less'));
  more.setAttribute('aria-label', tr('Více', 'More'));
  track.append(knob);
  bar.append(less, track, more);
  const widest = Math.max(format(min).length, format(max).length);
  if (widest > 4) knob.style.setProperty('--box', `calc(${Math.min(54, widest * 6 + 6)} * var(--dos-px))`);
  bar.setAttribute('role', 'slider');
  bar.tabIndex = 0;
  if (options.label) bar.setAttribute('aria-label', options.label);
  bar.setAttribute('aria-valuemin', String(min));
  bar.setAttribute('aria-valuemax', String(max));
  const set = (next: number) => {
    value = Math.max(min, Math.min(max, Math.round(next)));
    const text = format(value);
    knob.textContent = text;
    knob.style.setProperty('--at', String((value - min) / (max - min || 1)));
    bar.setAttribute('aria-valuenow', String(value));
    if (options.format) bar.setAttribute('aria-valuetext', text);
    change(value);
  };
  if (options.maxButton) {
    bar.toggleAttribute('data-has-max', true);
    const jumpMax = node('button', '>>', 'dos-number-step dos-number-max');
    jumpMax.type = 'button';
    const maxLabel = `${tr('Maximum', 'Maximum')} (${format(max)})`;
    jumpMax.title = maxLabel;
    jumpMax.setAttribute('aria-label', maxLabel);
    jumpMax.addEventListener('click', () => set(max));
    bar.append(jumpMax);
  }
  set(value);
  // Held arrows repeat, as the DOS buttons do while pressed.
  const hold = (step: number) => (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    set(value + step);
    let timer = window.setTimeout(function again() { set(value + step); timer = window.setTimeout(again, 60); }, 350);
    const stop = () => { clearTimeout(timer); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };
  less.addEventListener('pointerdown', hold(-1));
  more.addEventListener('pointerdown', hold(1));
  less.addEventListener('click', event => { if (event.detail === 0) set(value - 1); });
  more.addEventListener('click', event => { if (event.detail === 0) set(value + 1); });
  const fromPointer = (event: PointerEvent) => {
    const rect = track.getBoundingClientRect(), box = knob.getBoundingClientRect().width;
    set(min + (event.clientX - rect.left - box / 2) / Math.max(1, rect.width - box) * (max - min));
  };
  track.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    track.setPointerCapture(event.pointerId);
    fromPointer(event);
  });
  track.addEventListener('pointermove', event => { if (track.hasPointerCapture(event.pointerId)) fromPointer(event); });
  bar.addEventListener('wheel', event => {
    event.preventDefault();
    const step = event.shiftKey ? Math.max(10, Math.round((max - min) / 10)) : 1;
    set(value + (event.deltaY < 0 ? step : -step));
  }, { passive: false });
  bar.addEventListener('keydown', event => {
    const page = Math.max(10, Math.round((max - min) / 10));
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -page, PageUp: page }[event.key];
    if (step !== undefined) { event.preventDefault(); set(value + step); }
    else if (event.key === 'Home') { event.preventDefault(); set(min); }
    else if (event.key === 'End') { event.preventDefault(); set(max); }
    else if (event.key === 'Enter') { event.preventDefault(); bar.closest('form')?.requestSubmit(); }
  });
  return bar;
}

/** Arrows at both ends and the chosen name between them, in the look of the number bars. */
function choiceBar(choices: readonly Choice[], value: string, change: (value: string) => void) {
  const bar = node('div', undefined, 'dos-number-bar');
  const less = node('button', '<', 'dos-number-step');
  const shown = node('span', '', 'dos-choice-value');
  const more = node('button', '>', 'dos-number-step');
  less.type = more.type = 'button';
  less.setAttribute('aria-label', tr('Předchozí', 'Previous'));
  more.setAttribute('aria-label', tr('Další', 'Next'));
  bar.append(less, shown, more);
  bar.tabIndex = 0;
  let index = Math.max(0, choices.findIndex(choice => choice.value === value));
  const set = (next: number) => {
    index = Math.max(0, Math.min(choices.length - 1, next));
    const { value, label, description } = choices[index];
    shown.textContent = label;
    bar.title = description ?? '';
    bar.setAttribute('aria-valuetext', label);
    change(value);
  };
  bar.setAttribute('role', 'slider');
  set(index);
  less.addEventListener('click', () => set(index - 1));
  more.addEventListener('click', () => set(index + 1));
  bar.addEventListener('keydown', event => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (step !== undefined) { event.preventDefault(); set(index + step); }
  });
  return bar;
}

type Choice = { value: string; label: string; description?: string };
/** A setting of the game in progress shown under the bars, e.g. the difficulty. */
export type OptionChoice = { label: string; choices: readonly Choice[]; value: string; change(value: string): void };

/** MAINMENU.C Main_menu_Options: 170 × 174, five number bars and OK; the values are kept when the window closes
 *  (Exit_Options_object), also when it is closed with the right button. `choice` adds a row under the bars (the window
 *  grows by one). */
export async function optionsWindow(host: HTMLElement, text: Text, choice?: OptionChoice) {
  const popup = node('dialog', undefined, 'dos-options');
  const next: Options = { ...options() };
  for (const bar of OPTION_BARS) {
    const label = node('p', text(bar.text, bar.fallback), 'dos-options-label');
    const control = numberBar(next[bar.key], bar.min, bar.max, value => { next[bar.key] = value; });
    control.setAttribute('aria-label', label.textContent ?? '');
    popup.append(label, control);
  }
  let chosen = choice?.value;
  if (choice) {
    popup.toggleAttribute('data-difficulty', true);
    const label = node('p', choice.label, 'dos-options-label');
    const control = choiceBar(choice.choices, choice.value, value => { chosen = value; });
    control.setAttribute('aria-label', choice.label);
    popup.append(label, control);
  }
  const buttons = node('div', undefined, 'dos-options-buttons');
  const ok = node('button', text(64, 'OK'), 'dos-window-button');
  ok.type = 'button';
  ok.addEventListener('click', () => popup.close());
  buttons.append(ok);
  popup.append(buttons);
  popup.oncontextmenu = event => { event.preventDefault(); popup.close(); };
  await modal(host, popup, text(706, 'Možnosti'));
  setOptions(next);
  if (choice && chosen !== undefined && chosen !== choice.value) choice.change(chosen);
}

/** place: a second line under the name, the part of the game the save is in (the restore window). */
export interface SaveRow { slot: number; label?: string; quick?: boolean; name?: string; blocked?: boolean; detail?: string; place?: string }

/** SELWIN.C Do_select_window with MAINMENU.C Draw_saved_game: 320 × 12 entries, ten visible and a scroll bar when
 *  there are more, the number at +2 and the name at +22; empty slots in grey with text 716. The question box at the
 *  bottom holds text 711 (load) or 712 (save). The right button closes it. */
/** extra: a button under the question (the restore window's DOS save import); choosing it resolves to 'extra'. */
export async function saveWindow(host: HTMLElement, rows: SaveRow[], question: string, empty: string, extra?: string) {
  const popup = node('dialog', undefined, 'dos-saves');
  const list = node('div', undefined, 'dos-saves-list');
  list.setAttribute('role', 'listbox');
  list.toggleAttribute('data-places', rows.some(row => row.place));
  for (const row of rows) {
    const entry = node('button', undefined, 'dos-save');
    entry.type = 'button';
    entry.setAttribute('role', 'option');
    entry.toggleAttribute('data-empty', !row.name);
    entry.toggleAttribute('data-blocked', Boolean(row.blocked));
    entry.toggleAttribute('data-quick', Boolean(row.quick));
    const badge = row.label ?? String(row.slot).padStart(2, ' ');
    entry.append(node('span', badge, 'dos-save-number'), node('span', row.name ?? empty, 'dos-save-name'));
    if (row.place) entry.append(node('span', row.place, 'dos-save-place'));
    if (row.detail) entry.title = row.detail;
    entry.setAttribute('aria-label', `${row.label ?? row.slot}: ${row.name ?? empty}${row.place ? `, ${row.place}` : ''}${row.detail ? `, ${row.detail}` : ''}`);
    entry.disabled = Boolean(row.blocked);
    entry.addEventListener('click', () => popup.close(String(row.slot)));
    list.append(entry);
  }
  popup.append(list, node('p', question, 'dos-saves-question'));
  if (extra) {
    const button = node('button', extra, 'dos-saves-extra');
    button.type = 'button';
    button.addEventListener('click', () => popup.close('extra'));
    popup.append(button);
  }
  popup.oncontextmenu = event => { event.preventDefault(); popup.close(); };
  const choice = await modal(host, popup, question);
  return choice === 'extra' ? 'extra' as const : choice ? Number(choice) : undefined;
}

/** UI/INPUT.C Input_string_in_window: max(length · 8 + 29, 129) × 72, the text (here text 714) in a sunken box and
 *  the line to type into under it; Return accepts, Escape or the right button gives up. Resolves to the trimmed text,
 *  or undefined when nothing was entered. */
export async function inputStringWindow(host: HTMLElement, text: string, initial = '', maxLength = 40) {
  const popup = node('dialog', undefined, 'dos-input');
  popup.style.setProperty('--length', String(maxLength));
  const input = node('input', undefined, 'dos-input-line');
  input.type = 'text';
  input.maxLength = maxLength;
  input.value = initial.slice(0, maxLength);
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', text);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); popup.close(input.value.trim() ? 'ok' : ''); }
  });
  popup.append(node('p', text, 'dos-input-text'), input);
  popup.oncontextmenu = event => { event.preventDefault(); popup.close(); };
  const done = modal(host, popup, text);
  input.focus();
  input.select();
  return await done === 'ok' ? input.value.trim() : undefined;
}
