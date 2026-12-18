export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function link(page: 'items' | 'spells' | 'monsters', id: number, label: string) {
  const anchor = node('a', label);
  anchor.href = `${page}.html#${id}`;
  return anchor;
}

export function select(label: string, options: [string, string][]) {
  const field = node('label', label);
  const control = node('select');
  control.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
  field.append(control);
  return { field, control };
}

export function search(label: string) {
  const field = node('label', label);
  const input = node('input');
  input.type = 'search';
  field.append(input);
  return { field, input };
}

export const searchKey = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs').trim();

export function statsList(rows: [string, string | number][]) {
  const list = node('dl', '', 'catalog-stats');
  for (const [label, value] of rows) {
    const entry = node('div');
    entry.append(node('dt', label), node('dd', String(value)));
    list.append(entry);
  }
  return list;
}

export function playFrames(duration: number, draw: (elapsed: number) => void, ended: () => void, signal: AbortSignal) {
  if (signal.aborted) return;
  const start = performance.now();
  const advance = (now: number) => {
    if (signal.aborted) return;
    const elapsed = Math.max(0, now - start);
    if (elapsed >= duration) ended();
    else {
      draw(elapsed);
      requestAnimationFrame(advance);
    }
  };
  draw(0);
  requestAnimationFrame(advance);
}
