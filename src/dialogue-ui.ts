import './dialogue-ui.css';
import type { DialogueChoice, TextSpan } from './dialogue.ts';
import { tr } from './lang.ts';
import { inputStringWindow } from './main-menu.ts';

/** A participant shown at the top of the dialogue screen: small portrait and name. */
export interface DialoguePerson { name: string; portrait?: HTMLCanvasElement }
type Speech = { spans: TextSpan[]; align?: string };

// DIALOGUE.C: the dialogue window, the portrait boxes of the active member and the partner with their name boxes, the
// multiple-choice window (centred; in the original standing on Panel_Y, here with a fixed top, see dialogue-ui.css) and the window of a party member's interjection. Positions
// are in 360 × 240 screen pixels, measured on the released game (v1.38).
const DIALOGUE_WINDOW = { x: 52, y: 23, width: 254, height: 165 };
const MC_WIDTH = 297;
const INTERJECTION = { x: 23, y: 4, width: 312, height: 56 };
const WORD_WINDOW = { x: 120, y: 47, width: 118 };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function place(element: HTMLElement, x: number, y: number, width?: number, height?: number) {
  element.style.left = `calc(${x} * var(--dos-px))`;
  element.style.top = `calc(${y} * var(--dos-px))`;
  if (width !== undefined) element.style.width = `calc(${width} * var(--dos-px))`;
  if (height !== undefined) element.style.height = `calc(${height} * var(--dos-px))`;
  return element;
}

function spansInto(target: HTMLElement, speech: Speech) {
  // The texts are set justified; centred ones (a {CENT} code) stay centred.
  target.dataset.align = speech.align ?? 'left';
  target.replaceChildren(...speech.spans.map(({ text, tone, strong, technical }) => {
    const span = node('span', undefined, text);
    if (tone !== undefined) span.dataset.ink = String(tone);
    if (strong) span.classList.add('message-emphasis');
    if (technical) span.classList.add('message-technical');
    return span;
  }));
}

/**
 * DIALOGUE.C over the map: the active member top left, the partner top right, the see-through dialogue window in the
 * middle with the partner's words in gold, and below it the multiple-choice window on stone. GAMETEXT.C adds the word
 * window for "Co víš o...?". While the game waits for a click, the mouse pointer turns into the mouse symbol.
 */
export class DialogueScreen {
  private root = node('div', 'dos-dialogue');
  private speech = node('div', 'dos-dialogue-window');
  private text = node('p', 'dos-dialogue-text');
  private resize = new ResizeObserver(() => this.layout());

  constructor(private frame: HTMLElement, leader: DialoguePerson, partner: DialoguePerson, clickIcon?: HTMLCanvasElement) {
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', `${tr('Rozhovor', 'Conversation')}: ${partner.name}`);
    this.root.addEventListener('contextmenu', event => event.preventDefault());
    const person = ({ name, portrait }: DialoguePerson, right: boolean) => {
      const box = place(node('div', 'dos-dialogue-portrait'), right ? 360 - 36 - 9 : 9, 4, 36, 39);
      if (portrait) {
        portrait.setAttribute('aria-hidden', 'true');
        box.append(portrait);
      }
      const label = place(node('div', 'dos-dialogue-name', name), right ? 360 - 36 - 8 - 80 : 44, 4, 80, 12);
      label.toggleAttribute('data-right', right);
      return [box, label];
    };
    place(this.speech, DIALOGUE_WINDOW.x, DIALOGUE_WINDOW.y, DIALOGUE_WINDOW.width, DIALOGUE_WINDOW.height);
    this.speech.append(this.text);
    if (clickIcon) {
      clickIcon.className = 'dos-dialogue-click';
      clickIcon.setAttribute('aria-hidden', 'true');
      this.speech.append(clickIcon);
    }
    this.root.append(...person(leader, false), ...person(partner, true), this.speech);
    frame.append(this.root);
    this.resize.observe(frame);
    this.layout();
  }

  private layout() {
    const viewport = this.frame.querySelector<HTMLElement>('.viewport') ?? this.frame;
    const unit = this.frame.getBoundingClientRect().width / 360;
    this.root.style.setProperty('--dos-px', `${unit}px`);
    this.root.style.height = `${viewport.getBoundingClientRect().height}px`;
  }

  setHidden(hidden: boolean) {
    this.root.hidden = hidden;
  }

  close() {
    this.resize.disconnect();
    this.root.remove();
  }

  /** DIALOGUE.C Display_text_in_dialogue: every new partner speech fills the full dialogue window and waits for a
   *  click (page by page if longer) before the multiple-choice window opens over it; choices without new words keep
   *  the last speech visible above them. */
  async present(speech: Speech, choices: DialogueChoice[]): Promise<string> {
    const said = speech.spans.some(span => span.text.trim());
    this.speech.hidden = false;
    this.text.hidden = false;
    if (said || !choices.length) {
      spansInto(this.text, speech);
      this.text.scrollTop = 0;
    }
    while (this.morePages()) {
      await this.waitForClick();
      this.nextPage();
    }
    if (said || !choices.length) await this.waitForClick();
    if (!choices.length) return '';
    return this.choose(choices);
  }

  /** A party member (or another NPC) cuts in: a window over the top of the screen with the speaker's portrait, the
   *  partner's words stay below it. */
  async interject(speech: Speech, speaker: DialoguePerson) {
    const box = place(node('div', 'dos-dialogue-interjection'), INTERJECTION.x, INTERJECTION.y, INTERJECTION.width, INTERJECTION.height);
    box.setAttribute('role', 'note');
    box.setAttribute('aria-label', speaker.name);
    if (speaker.portrait) {
      speaker.portrait.setAttribute('aria-hidden', 'true');
      speaker.portrait.classList.add('dos-dialogue-interjection-portrait');
      box.append(speaker.portrait);
    }
    const text = node('p', 'dos-dialogue-text');
    spansInto(text, speech);
    box.append(text);
    this.root.append(box);
    try {
      await this.waitForClick();
    } finally {
      box.remove();
    }
  }

  private lineHeight() {
    return parseFloat(getComputedStyle(this.text).lineHeight) || 1;
  }

  private morePages() {
    // A further page only when at least half a line is still hidden: accents, the text shadow and font metrics can
    // overflow the last line by a few pixels, which is no page of its own (it made a short text need a second click
    // that only scrolled it up a little).
    return this.text.scrollHeight - (this.text.scrollTop + this.text.clientHeight) > this.lineHeight() / 2;
  }

  /** The next page: as many whole lines further as the window shows, the last page ending with the text. */
  private nextPage() {
    const line = this.lineHeight();
    const page = Math.max(line, Math.floor(this.text.clientHeight / line) * line);
    this.text.scrollTop = Math.min(this.text.scrollTop + page, this.text.scrollHeight - this.text.clientHeight);
  }

  private waitForClick() {
    this.root.toggleAttribute('data-waiting', true);
    return new Promise<string>(resolve => {
      const done = (event: Event) => {
        if (event instanceof KeyboardEvent) {
          if (event.repeat || !['Enter', ' ', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.stopPropagation();
        }
        if (event instanceof PointerEvent && event.button !== 0) return;
        event.preventDefault();
        this.root.removeEventListener('pointerup', done);
        window.removeEventListener('keydown', done, true);
        this.root.toggleAttribute('data-waiting', false);
        resolve('');
      };
      this.root.addEventListener('pointerup', done);
      window.addEventListener('keydown', done, true);
    });
  }

  /** DIALOGUE.C MC window: entries one under another, the window as high as they need. */
  private async choose(choices: DialogueChoice[]) {
    const mc = node('div', 'dos-dialogue-choices');
    mc.style.left = `calc(${(360 - MC_WIDTH) / 2} * var(--dos-px))`;
    mc.style.width = `calc(${MC_WIDTH} * var(--dos-px))`;
    // The entries scroll inside the frame, whose corner knobs stick out of it.
    const list = node('div', 'dos-dialogue-choice-list');
    list.setAttribute('role', 'menu');
    const buttons = choices.map(({ value, label, gap }) => {
      const entry = node('button', 'dos-dialogue-choice', label);
      entry.toggleAttribute('data-gap', Boolean(gap));
      // DIALOGUE.C Draw_MC_entry: NORMAL_MC_ENTRY_TYPE (answer:*) uses GOLD_TEXT, FAQ/DEFAULT use SILVER_TEXT.
      if (value.startsWith('answer:')) entry.dataset.kind = 'answer';
      entry.type = 'button';
      entry.setAttribute('role', 'menuitem');
      return entry;
    });
    list.append(...buttons);
    mc.append(list);
    this.root.append(mc);
    return new Promise<string>(resolve => {
      const finish = (value: string) => {
        window.removeEventListener('keydown', keys, true);
        mc.remove();
        resolve(value);
      };
      buttons.forEach((entry, index) => { entry.onclick = () => finish(choices[index].value); });
      const keys = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish('');
        } else if (/^[1-9]$/.test(event.key) && buttons[Number(event.key) - 1]) {
          event.preventDefault();
          buttons[Number(event.key) - 1].click();
        } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && buttons.length) {
          event.preventDefault();
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next].focus({ preventScroll: true });
        }
      };
      window.addEventListener('keydown', keys, true);
      buttons[0]?.focus({ preventScroll: true });
    });
  }

  /** The dialogue window stays empty while something is chosen over it, e.g. the item to show (ITEMSEL.C). */
  async overEmptyWindow<T>(work: () => Promise<T>) {
    this.speech.hidden = false;
    this.text.hidden = true;
    try {
      return await work();
    } finally {
      this.text.hidden = false;
    }
  }

  /**
   * GAMETEXT.C word window in the middle of the empty dialogue window: the known words in gold, one under another,
   * and the "Zadej slovo:" button, which asks for a word (INPUT.C Input_string_in_window) to look up in the
   * dictionary. Escape or a right click goes back.
   */
  words(known: DialogueChoice[], lookup: (typed: string) => number, prompt: string): Promise<string> {
    const window_ = place(node('div', 'dos-dialogue-words'), WORD_WINDOW.x, WORD_WINDOW.y, WORD_WINDOW.width);
    const list = node('div', 'dos-dialogue-word-list');
    list.setAttribute('role', 'listbox');
    const ask = node('button', 'dos-dialogue-word-input', prompt);
    ask.type = 'button';
    window_.append(list, ask);
    this.speech.hidden = false;
    this.text.hidden = true;
    this.root.append(window_);
    return new Promise<string>(resolve => {
      let asking = false;
      const finish = (value: string) => {
        window.removeEventListener('keydown', keys, true);
        window_.remove();
        this.text.hidden = false;
        resolve(value);
      };
      for (const { value, label: word, used } of known) {
        const entry = node('button', 'dos-dialogue-word', word);
        entry.type = 'button';
        entry.setAttribute('role', 'option');
        if (used) entry.toggleAttribute('data-used', true);
        entry.onclick = () => finish(value);
        list.append(entry);
      }
      ask.onclick = async () => {
        asking = true;
        const typed = await inputStringWindow(this.root, prompt, '', 20);
        asking = false;
        if (typed) finish(String(lookup(typed)));
        else ask.focus({ preventScroll: true });
      };
      const keys = (event: KeyboardEvent) => {
        if (asking) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          finish('');
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const all = [...list.querySelectorAll<HTMLButtonElement>('button'), ask];
          if (!all.length) return;
          event.preventDefault();
          const current = all.indexOf(document.activeElement as HTMLButtonElement);
          const next = (current + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
          all[next].focus({ preventScroll: true });
        }
      };
      window_.addEventListener('contextmenu', () => finish(''));
      window.addEventListener('keydown', keys, true);
      (list.querySelector<HTMLElement>('button') ?? ask).focus({ preventScroll: true });
    });
  }

  /** QUERMOD.C Show_moving_item in dialogue: flies the item sprite between the partner's and leader's portraits. */
  async transferItem(sprite: HTMLCanvasElement, toLeader: boolean) {
    sprite.className = 'dos-dialogue-transfer';
    sprite.setAttribute('aria-hidden', 'true');
    const fromX = toLeader ? 328 : 22;
    const toX = toLeader ? 22 : 328;
    const dx = toX - fromX;
    const width = sprite.width || 16;
    const height = sprite.height || 16;
    place(sprite, fromX + Math.round((16 - width) / 2), 13 + Math.round((16 - height) / 2), width, height);
    this.root.append(sprite);
    try {
      await sprite.animate([
        { transform: 'translate(0, 0)' },
        { transform: `translate(calc(${dx} * var(--dos-px)), 0)` },
      ], { duration: 480, easing: 'ease-in-out', fill: 'both' }).finished;
    } finally {
      sprite.remove();
    }
  }
}
