import { rgba, type IndexedImage } from './assets.ts';

// tone 'gold' is the {INK 002} colour the original gives general entries such as Hlavní nabídka.
export interface MenuItem { value: string; label: string; disabled?: boolean; hint?: string; tone?: 'gold'; blocked?: string;
  /** Shown as the item's tooltip. */
  description?: string }

let closeOpenMenu: (() => void) | undefined;

export function closeContextMenu() { closeOpenMenu?.(); }

const CONTEXT_MENU_GRACE_MS = 400;

/** dos: the look of the original pop-up menus (PUM), without keyboard hints. modal: only an entry closes the menu (the
 *  main menu, MAINMENU.C): not a click elsewhere, Escape or the window losing focus (another browser tab). */
export function contextMenu(x: number, y: number, title: string, items: (MenuItem | 'separator')[],
  { dos = false, explain, center = false, modal = false }:
    { dos?: boolean; explain?: (reason?: string) => void; center?: boolean; modal?: boolean } = {}) {
  closeOpenMenu?.();
  const menu = document.getElementById('context-menu')!;
  const heading = document.createElement('div');
  heading.className = 'context-title';
  heading.textContent = title;
  const buttons: HTMLButtonElement[] = [];
  const entries = items.map(item => {
    if (item === 'separator') {
      const line = document.createElement('hr');
      line.setAttribute('role', 'separator');
      return line;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.dataset.value = item.value;
    button.disabled = Boolean(item.disabled);
    if (item.blocked) {
      button.setAttribute('aria-disabled', 'true');
      button.setAttribute('aria-description', item.blocked);
      button.dataset.blocked = item.blocked;
      button.onpointerenter = button.onfocus = () => explain?.(item.blocked);
      button.onpointerleave = button.onblur = () => explain?.();
    }
    button.append(item.label);
    if (item.description) {
      button.title = item.description;
      button.setAttribute('aria-description', item.description);
    }
    if (item.tone) button.dataset.tone = item.tone;
    if (item.hint && !dos) {
      const hint = document.createElement('kbd');
      hint.textContent = item.hint;
      button.append(hint);
    }
    buttons.push(button);
    return button;
  });
  menu.replaceChildren(heading, ...entries);
  menu.setAttribute('aria-label', title);
  menu.toggleAttribute('data-dos', dos);
  // Outside an open modal dialog the menu would be inert, so it lives inside the topmost one.
  const host = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  if (menu.parentElement !== host) host.append(menu);
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.hidden = false;
  menu.showPopover?.();
  const pad = dos ? 10 : 4;
  const clamp = (px: number, py: number) => {
    const { width, height } = menu.getBoundingClientRect();
    const maxW = document.documentElement.clientWidth || innerWidth;
    const maxH = document.documentElement.clientHeight || innerHeight;
    const left = Math.max(pad, Math.min(center ? px - width / 2 : px, maxW - width - pad));
    const top = Math.max(pad, Math.min(center ? py - height / 2 : py, maxH - height - pad));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  };
  clamp(x, y);
  clamp(x, y);
  const previous = document.activeElement as HTMLElement | null;
  const openedAt = performance.now();
  return new Promise<string | undefined>(resolve => {
    const enabled = () => buttons.filter(button => !button.disabled);
    const finish = (value?: string) => {
      closeOpenMenu = undefined;
      explain?.();
      if (menu.matches(':popover-open')) menu.hidePopover();
      menu.hidden = true;
      menu.replaceChildren();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('contextmenu', outside, true);
      menu.removeEventListener('keydown', keys);
      menu.removeEventListener('click', choose);
      window.removeEventListener('blur', cancel);
      if (value === undefined) previous?.focus({ preventScroll: true });
      resolve(value);
    };
    const cancel = () => finish();
    const outside = (event: Event) => {
      // The browser's own menu never shows over the game's, not even over the menu itself.
      if (event.type === 'contextmenu') event.preventDefault();
      if (menu.contains(event.target as Node)) return;
      if (modal) {
        // Clicks elsewhere do nothing while the main menu waits for an entry.
        if (event.type === 'pointerdown') event.preventDefault();
        return;
      }
      // On Windows the browser sends contextmenu after the right button is released, i.e. just after a menu
      // opened on that release (2D maps); it belongs to the opening click, not to a click elsewhere.
      if (event.type === 'contextmenu' && performance.now() - openedAt < CONTEXT_MENU_GRACE_MS) return;
      finish();
    };
    const choose = (event: Event) => {
      const button = (event.target as HTMLElement).closest('button');
      if (!button || button.disabled) return;
      if (button.dataset.blocked) explain?.(button.dataset.blocked);
      else finish(button.dataset.value);
    };
    const keys = (event: KeyboardEvent) => {
      const list = enabled();
      const index = list.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape') { event.preventDefault(); if (!modal) finish(); }
      // W/S move like the arrow keys.
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.code === 'KeyS' || event.code === 'KeyW') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' || event.code === 'KeyS' ? 1 : -1;
        list[(index + step + list.length) % list.length]?.focus();
      }
    };
    closeOpenMenu = cancel;
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('contextmenu', outside, true);
    menu.addEventListener('keydown', keys);
    menu.addEventListener('click', choose);
    if (!modal) window.addEventListener('blur', cancel);
    enabled()[0]?.focus({ preventScroll: true });
  });
}

export function imageCanvas(image: IndexedImage, palette: Uint8Array, transparent?: number, frame = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.putImageData(new ImageData(rgba(image.frames[frame], palette, transparent), image.width, image.height), 0, 0);
  return canvas;
}
