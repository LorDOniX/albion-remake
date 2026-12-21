import { decodeCzech } from './assets.ts';
import type { SoundEffect } from './audio.ts';
import type { Spawn } from './events.ts';

type ScriptLine = { name: string; args: number[]; line: number };
export type ScriptSpeech = { text: number; speaker?: number; who?: 'party' | 'npc' | 'active' };
export type ScriptFrame = { picture?: number; blank: boolean; partyVisible: boolean; camera?: { x: number; y: number } };
export type ScriptLocation = { mapId: number; position: Spawn };

export interface ScriptCinematic {
  loadPalette?(id: number): Promise<void>;
  background(picture?: number, color?: number, x?: number, y?: number): Promise<void>;
  start(id: number, x: number, y: number, mode: number): Promise<void>;
  play(frames?: number, repetitions?: number): Promise<void>;
  stop(): void;
  pause(ticks: number): Promise<void>;
  fade(color: 'black' | 'white', entering: boolean): Promise<void>;
}

export interface ScriptView {
  show(frame: ScriptFrame, position: Spawn, lines: ScriptSpeech[]): Promise<void>;
  npc(slot: number): Spawn | undefined;
  positionNpc(slot: number, pose?: Spawn): void;
  visibleNpc(slot: number, visible: boolean): void;
  quest(id: number, set: boolean): void;
  awaken?(member: number): void;
  activate?(member: number): void;
  chain?(id: number, position: Spawn): Promise<ScriptLocation | undefined>;
  change?(x: number, y: number, type: number, subtype: number, value: number): Promise<void>;
  sound(effect: SoundEffect): void;
  /** SCRIPT.C sound_fx_off: SOUND_Sound_effects_off. */
  stopSounds?(): void;
  /** SCRIPT.C load_pal: Load_palette for scripts without a cinematic. */
  loadPalette?(id: number): Promise<void>;
  /** SCRIPT.C Wipe for scripts without a cinematic: 1 wipe, 2/3 fade to black/white, 4/5 fade from black/white. */
  wipe?(type: number): Promise<void>;
  /** SCRIPT.C song: Set_music with the map's logical music number. */
  music?(number: number): void;
  /** SCRIPT.C ambient: SOUND_Play_ambient_song, 0 silences it. */
  ambient?(song: number): void;
  /** SCRIPT.C Update: the map is drawn for this many frames while the script waits. */
  wait?(frames: number): Promise<void>;
  cinematic?: ScriptCinematic;
}

const ARGUMENTS: Record<string, number | readonly [number, number]> = {
  party_jump: 2, party_move: 2, party_turn: 1, party_off: 0, party_on: 0,
  party_awaken: 1, party_activate: 1,
  npc_jump: 3, npc_move: 3, npc_turn: 2, npc_lock: 1, npc_unlock: 1, npc_on: 1, npc_off: 1,
  text: 1, npc_text: 2, party_member_text: 2, active_member_text: 1,
  set_quest_bit: 1, clear_quest_bit: 1, do_event_chain: 1, change_icon: 5,
  camera_lock: 0, camera_unlock: 0, camera_jump: 2, camera_move: 2,
  show_map: 0, show_pic: [1, 3], fill_screen: 1, pause: 1, update: 1,
  wipe: 0, fade_to_black: 0, fade_from_black: 0, fade_to_white: 0, fade_from_white: 0,
  load_pal: 1, song: 1, ambient: 1, sound_fx_off: 0, sound: 5, sound_effect: 5,
  play_anim: 5, start_anim: 4, play: 1, stop_anim: 0,
};

export function parseScript(id: number, bytes: Uint8Array): ScriptLine[] {
  return decodeCzech(bytes).split(/\r\n|[\r\n]/).flatMap((raw, index) => {
    const command = raw.split(';', 1)[0].trim();
    if (!command) return [];
    const [token, ...values] = command.toLowerCase().split(/\s+/);
    // SCRIPT.C Parse_argument matches a command by prefix ("show_picture", "fill_screen_0") and its
    // handlers read missing numbers as 0 and ignore extra ones.
    const name = Object.hasOwn(ARGUMENTS, token) ? token
      : Object.keys(ARGUMENTS).filter(known => token.startsWith(known)).sort((a, b) => b.length - a.length)[0] ?? token;
    const arity = Object.hasOwn(ARGUMENTS, name) ? ARGUMENTS[name] : undefined;
    const args = values.map(Number);
    const validCount = typeof arity === 'number' || (arity && args.length >= arity[0]);
    if (!validCount || values.some((value, i) => !/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(args[i]))) {
      throw new Error(`Scénář ${id}, řádek ${index + 1}: nepodporovaný příkaz „${command}“.`);
    }
    const count = typeof arity === 'number' ? arity : arity![1];
    while (args.length < count) args.push(0);
    return [{ name, args: args.slice(0, count), line: index + 1 }];
  });
}

function move(pose: Spawn, dx: number, dy: number): Spawn {
  const yaw = dx ? (dx > 0 ? -Math.PI / 2 : Math.PI / 2) : dy ? (dy > 0 ? -Math.PI : 0) : pose.yaw;
  return { x: pose.x + dx, y: pose.y + dy, yaw };
}

export async function runScript(id: number, bytes: Uint8Array, start: ScriptLocation, view: ScriptView): Promise<ScriptLocation> {
  const program = parseScript(id, bytes); // Validate the whole script before it changes game state.
  const { cinematic } = view;
  const frame: ScriptFrame = { blank: false, partyVisible: true };
  let position = { ...start.position };
  let speech: ScriptSpeech[] = [];
  const flush = async (force = false) => {
    if (!speech.length && !force) return;
    await view.show({ ...frame, camera: frame.camera && { ...frame.camera } }, position, speech);
    speech = [];
  };
  // SCRIPT.C shows every text command in its own window before the script goes on.
  const say = async (text: number, who?: ScriptSpeech['who'], speaker?: number) => {
    speech.push({ text, who, speaker });
    await flush();
  };
  for (const { name, args, line } of program) {
    const [a, b, c, d, e] = args;
    switch (name) {
      case 'text': await say(a); break;
      case 'npc_text': await say(b, 'npc', a); break;
      case 'party_member_text': await say(b, 'party', a); break;
      case 'active_member_text': await say(a, 'active'); break;
      case 'party_jump': await flush(); position = { ...position, x: a, y: b }; break;
      case 'party_move': await flush(); position = move(position, a, b); break;
      case 'party_turn': await flush(); position = { ...position, yaw: -a * Math.PI / 2 }; break;
      case 'party_on': case 'party_off': await flush(); frame.partyVisible = name === 'party_on'; break;
      case 'party_awaken': await flush(); view.awaken?.(a); break;
      case 'party_activate': await flush(); view.activate?.(a); break;
      case 'npc_on': case 'npc_off': await flush(); view.visibleNpc(a, name === 'npc_on'); break;
      case 'npc_unlock': await flush(); view.positionNpc(a); break;
      case 'npc_lock': case 'npc_jump': case 'npc_move': case 'npc_turn': {
        await flush();
        const old = view.npc(a);
        if (name === 'npc_jump') view.positionNpc(a, { x: b, y: c, yaw: old?.yaw ?? 0 });
        else if (old) view.positionNpc(a, name === 'npc_move' ? move(old, b, c)
          : name === 'npc_turn' ? { ...old, yaw: -b * Math.PI / 2 } : old);
        break;
      }
      case 'camera_lock': await flush(); frame.camera = { x: 0, y: 0 }; break;
      case 'camera_unlock': await flush(); frame.camera = undefined; break;
      case 'camera_jump': await flush(); frame.camera = { x: a, y: b }; break;
      case 'camera_move': await flush(); frame.camera = { x: (frame.camera?.x ?? 0) + a, y: (frame.camera?.y ?? 0) + b }; break;
      case 'show_pic':
        await flush();
        frame.picture = a; frame.blank = false;
        await cinematic?.background(a, undefined, b, c);
        break;
      case 'show_map':
        await flush();
        frame.picture = undefined; frame.blank = false;
        await cinematic?.background();
        break;
      case 'fill_screen':
        await flush();
        frame.picture = undefined; frame.blank = true;
        await cinematic?.background(undefined, a);
        break;
      case 'set_quest_bit': case 'clear_quest_bit': await flush(); view.quest(a, name === 'set_quest_bit'); break;
      case 'do_event_chain': {
        await flush(true);
        if (!view.chain) throw new Error(`Scénář ${id}, řádek ${line}: nelze spustit událost ${a}.`);
        const next = await view.chain(a, position);
        if (next && next.mapId !== start.mapId) return next;
        if (next) position = next.position;
        break;
      }
      case 'change_icon': await flush(); await view.change?.(a, b, c, d, e); break;
      case 'sound': case 'sound_effect': view.sound({ sample: a, volume: c, variability: d, frequency: e }); break;
      case 'sound_fx_off': view.stopSounds?.(); break;
      case 'load_pal':
        await flush();
        if (cinematic?.loadPalette) await cinematic.loadPalette(a);
        else await view.loadPalette?.(a);
        break;
      case 'song': view.music?.(a); break;
      case 'ambient': view.ambient?.(a); break;
      case 'play_anim':
        if (cinematic && d > 0) {
          await flush(true);
          await cinematic.start(a, b, c, e);
          await cinematic.play(undefined, d);
          cinematic.stop();
        }
        break;
      case 'start_anim':
        if (cinematic) {
          await flush(true);
          await cinematic.start(a, b, c, d);
        }
        break;
      case 'play': await cinematic?.play(a); break;
      case 'stop_anim': cinematic?.stop(); break;
      case 'pause': {
        const hasSpeech = speech.length > 0;
        if (a === 0 || cinematic) await flush(true);
        if (a > 0 || !hasSpeech) await cinematic?.pause(a);
        break;
      }
      case 'update':
        await flush(true);
        if (view.wait) await view.wait(a);
        else if (cinematic && a > 0) await cinematic.pause(a);
        break;
      case 'fade_to_black': case 'fade_to_white':
        await flush();
        // SCRIPT.C Wipe: over the cinematic, or over the map through the same shade as the Wipe event.
        if (cinematic) await cinematic.fade(name === 'fade_to_white' ? 'white' : 'black', false);
        else await view.wipe?.(name === 'fade_to_white' ? 3 : 2);
        break;
      case 'fade_from_black': case 'fade_from_white':
        if (cinematic) await cinematic.fade(name === 'fade_from_white' ? 'white' : 'black', true);
        else await view.wipe?.(name === 'fade_from_white' ? 5 : 4);
        break;
      case 'wipe':
        await flush();
        await view.wipe?.(1);
        break;
    }
  }
  await flush(true);
  return { mapId: start.mapId, position };
}
