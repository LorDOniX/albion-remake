import { tr } from './lang.ts';

export interface InputExtrasHost {
  gameScreen: HTMLElement;
  viewport: HTMLElement;
  canvases: HTMLCanvasElement[];
  is3D(): boolean;
  onAction(code: string): void;
  onSwitchLeader(delta: -1 | 1): void;
  onContextMenu(target: HTMLCanvasElement, clientX: number, clientY: number): void;
}

function dispatchKey(type: 'keydown' | 'keyup', code: string, target: EventTarget = window) {
  const keyMap: Record<string, string> = {
    KeyW: 'w', KeyS: 's', KeyA: 'a', KeyD: 'd', KeyQ: 'q', KeyE: 'e',
    KeyR: 'r', KeyF: 'f', KeyI: 'i', KeyJ: 'j', Tab: 'Tab', Escape: 'Escape',
    ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
  };
  target.dispatchEvent(new KeyboardEvent(type, {
    code,
    key: keyMap[code] ?? code,
    bubbles: true,
    cancelable: true,
  }));
}

/** Connects browser Gamepad API to movement, turning, interaction, inventory, automap and leader switching. */
export function startGamepadController(host: InputExtrasHost) {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return () => {};
  const held = new Set<string>();
  const prevButtons = new Map<number, boolean>();
  let raf = 0;

  const setKey = (code: string, active: boolean) => {
    const was = held.has(code);
    if (active === was) return;
    if (active) held.add(code);
    else held.delete(code);
    const activeCanvas = host.canvases.find(c => !c.hidden) ?? window;
    dispatchKey(active ? 'keydown' : 'keyup', code, activeCanvas);
  };

  const pressedEdge = (pad: Gamepad, index: number) => {
    const down = Boolean(pad.buttons[index]?.pressed);
    const prev = prevButtons.get(index) ?? false;
    prevButtons.set(index, down);
    return down && !prev;
  };

  const DEAD = 0.35;
  const poll = () => {
    raf = requestAnimationFrame(poll);
    if (host.gameScreen.hidden) return;
    const pads = navigator.getGamepads();
    const pad = pads.find(p => p && p.connected);
    if (!pad) {
      if (held.size) for (const code of [...held]) setKey(code, false);
      return;
    }
    const lx = pad.axes[0] ?? 0, ly = pad.axes[1] ?? 0;
    const rx = pad.axes[2] ?? 0;
    const up = ly < -DEAD || Boolean(pad.buttons[12]?.pressed);
    const down = ly > DEAD || Boolean(pad.buttons[13]?.pressed);
    const left = lx < -DEAD || Boolean(pad.buttons[14]?.pressed);
    const right = lx > DEAD || Boolean(pad.buttons[15]?.pressed);
    const turnLeft = host.is3D() && rx < -DEAD;
    const turnRight = host.is3D() && rx > DEAD;

    setKey('KeyW', up);
    setKey('KeyS', down);
    if (host.is3D() && (turnLeft || turnRight)) {
      setKey('KeyQ', left);
      setKey('KeyE', right);
      setKey('KeyA', turnLeft);
      setKey('KeyD', turnRight);
    } else {
      setKey('KeyQ', false);
      setKey('KeyE', false);
      setKey('KeyA', left);
      setKey('KeyD', right);
    }

    if (pressedEdge(pad, 0)) host.onAction('KeyR');       // A -> Use / interact
    if (pressedEdge(pad, 1)) host.onAction('Escape');     // B -> Back / menu
    if (pressedEdge(pad, 2)) host.onAction(host.is3D() ? 'Tab' : 'KeyF'); // X -> Automap / Examine
    if (pressedEdge(pad, 3)) host.onAction('KeyI');       // Y -> Inventory
    if (pressedEdge(pad, 4)) host.onSwitchLeader(-1);     // LB -> Previous member
    if (pressedEdge(pad, 5)) host.onSwitchLeader(1);      // RB -> Next member
    if (pressedEdge(pad, 8)) host.onAction('KeyJ');       // Select -> Journal
    if (pressedEdge(pad, 9)) host.onAction('Escape');     // Start -> Menu
  };

  raf = requestAnimationFrame(poll);
  return () => {
    cancelAnimationFrame(raf);
    for (const code of [...held]) setKey(code, false);
  };
}

/** Long-press to contextmenu + optional on-screen touch D-pad & quick action buttons for mobile/tablet. */
export function setupTouchControls(host: InputExtrasHost) {
  // 1. Long-press (450 ms) on 2D/3D canvases opens the right-click action menu on touch devices.
  for (const canvas of host.canvases) {
    let timer: number | undefined;
    let startX = 0, startY = 0;
    const cancel = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
    canvas.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') return;
      startX = event.clientX; startY = event.clientY;
      cancel();
      timer = window.setTimeout(() => {
        timer = undefined;
        host.onContextMenu(canvas, startX, startY);
      }, 450);
    }, { passive: true });
    canvas.addEventListener('pointermove', event => {
      if (timer !== undefined && Math.hypot(event.clientX - startX, event.clientY - startY) > 12) cancel();
    }, { passive: true });
    canvas.addEventListener('pointerup', cancel, { passive: true });
    canvas.addEventListener('pointercancel', cancel, { passive: true });
  }

  // 2. Compact translucent touch overlay (D-pad + action shortcuts).
  const overlay = document.createElement('div');
  overlay.className = 'touch-controls';
  overlay.hidden = true;

  const dpad = document.createElement('div');
  dpad.className = 'touch-dpad';
  const makeHold = (label: string, code: string, cls: string) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `touch-btn ${cls}`;
    btn.textContent = label;
    const press = (e: Event) => {
      e.preventDefault();
      const target = host.canvases.find(c => !c.hidden) ?? window;
      dispatchKey('keydown', code, target);
    };
    const release = (e: Event) => {
      e.preventDefault();
      const target = host.canvases.find(c => !c.hidden) ?? window;
      dispatchKey('keyup', code, target);
    };
    btn.addEventListener('pointerdown', press);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
    return btn;
  };
  dpad.append(
    makeHold('▲', 'KeyW', 'touch-up'),
    makeHold('◀', 'KeyA', 'touch-left'),
    makeHold('▶', 'KeyD', 'touch-right'),
    makeHold('▼', 'KeyS', 'touch-down'),
  );

  const actions = document.createElement('div');
  actions.className = 'touch-actions';
  const makeTap = (label: string, title: string, code: string) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'touch-btn touch-act';
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('click', () => host.onAction(code));
    return btn;
  };
  actions.append(
    makeTap(tr('Použít', 'Use'), 'R', 'KeyR'),
    makeTap(tr('Batoh', 'Inv'), 'I', 'KeyI'),
    makeTap(tr('Deník', 'Log'), 'J', 'KeyJ'),
  );

  overlay.append(dpad, actions);
  host.viewport.append(overlay);

  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return {
    setVisible(mode: 'auto' | 'on' | 'off') {
      overlay.hidden = mode === 'off' ? true : mode === 'on' ? false : !coarse;
    },
  };
}
