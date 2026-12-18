/**
 * The language of the game: Czech (the Czech installation, original-game-czech-language) or English (the English
 * installation, game-en). The language decides which game data the game loads (assets.ts servedDataFiles, stored-data.ts)
 * and in which language the port's own texts are shown (tr). The texts of the game itself (story, conversations, items,
 * SYSTEXTS) come from the loaded installation.
 *
 * The choice is kept in localStorage (albion-language); ?lang=en or ?lang=cs in the address chooses it and keeps it.
 * Changing it reloads the page, because the whole installation changes with it.
 */
export type Language = 'cs' | 'en';
export const LANGUAGES: readonly { id: Language; name: string }[] = [
  { id: 'cs', name: 'Čeština' },
  { id: 'en', name: 'English' },
];

const STORAGE_KEY = 'albion-language';
const isLanguage = (value: unknown): value is Language => value === 'cs' || value === 'en';

function initialLanguage(): Language {
  // Node (tests, tools) has neither; the texts stay Czech there.
  if (typeof location === 'undefined' || typeof localStorage === 'undefined') return 'cs';
  try {
    const asked = new URLSearchParams(location.search).get('lang');
    if (isLanguage(asked)) {
      localStorage.setItem(STORAGE_KEY, asked);
      return asked;
    }
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLanguage(stored)) return stored;
  } catch { /* No storage: fall through to browser language. */ }
  const browser = (typeof navigator !== 'undefined' ? (navigator.languages?.[0] ?? navigator.language) : '') || '';
  return /^(cs|sk)\b/i.test(browser) ? 'cs' : 'en';
}

/** The language of this page load. */
export const language: Language = initialLanguage();

/** The port's own text in the current language: tr('Zrušit', 'Cancel'). */
export function tr(cs: string, en: string) {
  return language === 'en' ? en : cs;
}

/** The locale for numbers and dates (toLocaleString). */
export const locale = language === 'en' ? 'en-GB' : 'cs-CZ';

/** Keeps the language for the next page load and reloads the page (without ?lang=, which would choose again). */
export function switchLanguage(next: Language) {
  if (next === language) return;
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* This load only: the address decides. */ }
  const url = new URL(location.href);
  if (url.searchParams.has('lang') || !storageWorks()) url.searchParams.set('lang', next);
  location.assign(url.href);
}

function storageWorks() {
  try { return localStorage.getItem(STORAGE_KEY) !== null; } catch { return false; }
}

/**
 * The English texts of the static page (index.html): an element with data-en gets that text, with data-en-html that
 * markup, data-en-title, data-en-aria-label and data-en-placeholder replace those attributes. Czech is written in the
 * page itself.
 */
export function translatePage(root: ParentNode = document) {
  document.documentElement.lang = language;
  const switcher = root.querySelector<HTMLButtonElement>('#lang-switch');
  if (switcher && !switcher.dataset.bound) {
    switcher.dataset.bound = '1';
    switcher.addEventListener('click', () => switchLanguage(language === 'en' ? 'cs' : 'en'));
  }
  if (language === 'cs') return;
  for (const element of root.querySelectorAll<HTMLElement>('[data-en]')) element.textContent = element.dataset.en!;
  // The page's own markup (<kbd>, <code>), not data.
  for (const element of root.querySelectorAll<HTMLElement>('[data-en-html]')) element.innerHTML = element.dataset.enHtml!;
  for (const attribute of ['title', 'aria-label', 'placeholder']) {
    for (const element of root.querySelectorAll(`[data-en-${attribute}]`)) {
      element.setAttribute(attribute, element.getAttribute(`data-en-${attribute}`)!);
    }
  }
}
