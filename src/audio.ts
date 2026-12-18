import type { Installation } from './assets.ts';
import { XmiPlayer, type SynthEngine } from './xmi-player.ts';

const SAMPLE_RATE = 11000;
const MAX_VOICES = 8;

export interface SoundEffect {
  sample: number;
  volume: number;
  variability: number;
  frequency: number;
}

export interface LocatedVoice { ended: boolean; set(volume: number, stereo: number): void; stop(): void }
/** EVENTS.C Sound_event type 4: a sample placed on a map square; probability 100 loops it. */
export interface LocatedEffect { sample: number; priority: number; volume: number; probability: number; frequency: number }

// SOUND.C MAX_LOCATED_SOUND_EFFECTS and the channels left for them.
const MAX_LOCATED = 16, LOCATED_CHANNELS = 4;
type Located = { id: number; effect: LocatedEffect; x: number; y: number; voice?: LocatedVoice; starting?: boolean; played?: boolean };

/** SOUND.C located sound effects: loudness falls off linearly over the listening range (2D_MAP.C 20 squares, 3D_MAP.C
 *  12), the stereo position follows the listener's facing, and effects that do not loop start again by chance. */
export class LocatedSounds {
  private effects: Located[] = [];
  private nextId = 1;
  private range = 20;
  private listener = { x: 0, y: 0, yaw: 0 };
  private counter = 0;

  constructor(private audio: GameAudio) {}

  /** SOUND_Sound_effects_off: stops active located voices without discarding the map's sound list. */
  stopAll() {
    for (const entry of this.effects) {
      entry.voice?.stop();
      entry.voice = undefined;
    }
  }

  /** SOUND_Initialize_located_effects on entering a map. */
  reset(range: number) {
    for (const entry of this.effects) entry.voice?.stop();
    this.effects = [];
    this.range = Math.max(1, range);
  }

  add(effect: LocatedEffect, x: number, y: number) {
    if (this.effects.length >= MAX_LOCATED) return undefined;
    const id = this.nextId++;
    this.effects.push({ id, effect: { ...effect, volume: effect.volume || 100 }, x, y });
    return id;
  }

  /** SOUND_Set_located_effect_position (MAIN.EXE 0x6326b). */
  move(id: number, x: number, y: number) {
    const entry = this.effects.find(item => item.id === id);
    if (entry) { entry.x = x; entry.y = y; }
  }

  /** SOUND_Delete_located_effect (MAIN.EXE 0x63140). */
  remove(id: number) {
    const index = this.effects.findIndex(item => item.id === id);
    if (index < 0) return;
    this.effects[index].voice?.stop();
    this.effects.splice(index, 1);
  }

  /** SOUND_Remove_located_effects_at. */
  removeAt(x: number, y: number) {
    for (const entry of this.effects.filter(entry => entry.x === x && entry.y === y)) entry.voice?.stop();
    this.effects = this.effects.filter(entry => entry.x !== x || entry.y !== y);
  }

  /** SOUND_Set_listener_position: in squares, yaw as the 3D camera's (0 in 2D maps). */
  listen(x: number, y: number, yaw = 0) { this.listener = { x, y, yaw }; }

  /** SOUND_Update_located_sound_effects, run about every 50 ms. */
  update() {
    this.counter = this.counter < 20 ? this.counter + 1 : 0;
    const heard: { entry: Located; volume: number; stereo: number; priority: number }[] = [];
    for (const entry of [...this.effects]) {
      const { effect } = entry;
      const stopped = entry.played && (!entry.voice || entry.voice.ended) && !entry.starting;
      if (stopped) {
        if (!effect.probability) { this.effects.splice(this.effects.indexOf(entry), 1); continue; }
        if (effect.probability < 100 && (this.counter || Math.floor(Math.random() * 100) > effect.probability)) continue;
      }
      const dx = entry.x - this.listener.x, dy = entry.y - this.listener.y;
      const distance = Math.hypot(dx, dy);
      if (distance >= this.range) { entry.voice?.stop(); entry.voice = undefined; continue; }
      const near = 1 - distance / this.range;
      // The listener's right-hand side decides the stereo position, slightly exaggerated as in the original.
      const lateral = dx * Math.cos(this.listener.yaw) - dy * Math.sin(this.listener.yaw);
      heard.push({ entry, volume: effect.volume * near, priority: effect.priority * near,
        stereo: Math.max(-1, Math.min(1, 2 * lateral / this.range)) });
    }
    // SOUND_Update_sound_effects: only the highest priorities get a channel.
    heard.sort((a, b) => b.priority - a.priority);
    heard.forEach(({ entry, volume, stereo }, index) => {
      if (index >= LOCATED_CHANNELS) { entry.voice?.stop(); entry.voice = undefined; return; }
      if (entry.voice && !entry.voice.ended) { entry.voice.set(volume, stereo); return; }
      if (entry.starting) return;
      entry.starting = true;
      void this.audio.voice(entry.effect.sample, entry.effect.frequency, entry.effect.probability === 100).then(voice => {
        entry.starting = false;
        entry.played = true;
        if (!this.effects.includes(entry)) { voice?.stop(); return; }
        entry.voice = voice;
        voice?.set(volume, stereo);
      });
    });
  }
}

export class GameAudio {
  private context?: AudioContext;
  private installation?: Installation;
  private samples = new Map<number, Promise<AudioBuffer>>();
  private voices = new Set<AudioBufferSourceNode>();
  private generation = 0;
  private muted = false;
  /** MAINMENU.C digital volume 0–127 from the options, as a factor. */
  private master = 1;

  setVolume(volume: number) {
    this.master = volume;
  }

  setInstallation(installation: Installation) {
    this.stop();
    this.samples.clear();
    this.installation = installation;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) this.stop();
    else this.unlock();
  }

  unlock() {
    if (this.muted || typeof AudioContext === 'undefined') return;
    try {
      const context = this.context ??= new AudioContext();
      if (context.state !== 'running') void context.resume().catch(() => {});
    } catch {
      // Audio is optional if no output device is available.
    }
  }

  private sampleBuffer(context: AudioContext, installation: Installation, number: number) {
    let sample = this.samples.get(number);
    if (!sample) {
      sample = installation.entry('SAMPLES', number).then(bytes => {
        const buffer = context.createBuffer(1, bytes.length, SAMPLE_RATE);
        const pcm = buffer.getChannelData(0);
        for (let i = 0; i < bytes.length; i++) pcm[i] = (bytes[i] - 128) / 128;
        return buffer;
      });
      this.samples.set(number, sample);
    }
    return sample;
  }

  /** A located effect's voice (SOUND.C): its own volume and stereo position, looped or played once. */
  async voice(sample: number, frequency: number, loop: boolean): Promise<LocatedVoice | undefined> {
    const { context, installation } = this;
    if (!context || !installation || this.muted || !sample) return;
    const generation = this.generation;
    try {
      const buffer = await this.sampleBuffer(context, installation, sample);
      if (generation !== this.generation || context.state !== 'running') return;
      const source = context.createBufferSource();
      const gain = context.createGain();
      const pan = context.createStereoPanner();
      source.buffer = buffer;
      source.loop = loop;
      source.playbackRate.value = Math.max(1000, Math.min(44100, frequency || SAMPLE_RATE)) / SAMPLE_RATE;
      gain.gain.value = 0;
      source.connect(gain).connect(pan).connect(context.destination);
      const voice: LocatedVoice = {
        ended: false,
        set: (volume, stereo) => { gain.gain.value = volume / 250 * this.master; pan.pan.value = stereo; },
        stop: () => { if (!voice.ended) source.stop(); },
      };
      source.addEventListener('ended', () => {
        voice.ended = true;
        this.voices.delete(source);
        source.disconnect(); gain.disconnect(); pan.disconnect();
      }, { once: true });
      source.start();
      this.voices.add(source);
      return voice;
    } catch {
      return undefined;
    }
  }

  async play(effect: SoundEffect) {
    const { context, installation } = this;
    if (!context || !installation || this.muted || !effect.sample) return;
    const generation = this.generation;
    const sample = this.sampleBuffer(context, installation, effect.sample);

    try {
      const buffer = await sample;
      if (generation !== this.generation || context.state !== 'running' || this.voices.size >= MAX_VOICES) return;
      let volume = effect.volume || 100;
      let frequency = effect.frequency || SAMPLE_RATE;
      if (effect.variability) {
        // SOUND.C SOUND_Play_sound_effect (MAIN.EXE 0x62b3e..0x62c44): dev = Variability * 50,
        // delta = ((rand() % (2 * dev)) - dev) / 100, volume clipped to 0..127, frequency to 1000..44100.
        const vary = () => {
          const deviation = effect.variability * 50;
          return Math.trunc((Math.floor(Math.random() * (2 * deviation)) - deviation) / 100);
        };
        volume = Math.max(0, Math.min(127, volume + vary()));
        frequency = Math.max(1000, Math.min(44100, frequency + vary()));
      }
      const voice = context.createBufferSource();
      const gain = context.createGain();
      voice.buffer = buffer;
      voice.playbackRate.value = Math.max(1000, Math.min(44100, frequency)) / SAMPLE_RATE;
      gain.gain.value = volume / 250 * this.master;
      voice.connect(gain).connect(context.destination);
      voice.addEventListener('ended', () => {
        this.voices.delete(voice);
        voice.disconnect();
        gain.disconnect();
      }, { once: true });
      voice.start();
      this.voices.add(voice);
    } catch {
      if (this.samples.get(effect.sample) === sample) this.samples.delete(effect.sample);
    }
  }

  /** SOUND_Sound_effects_off: stops all currently playing digital sound effects. */
  stopEffects() {
    this.stop();
  }

  private stop() {
    this.generation++;
    for (const voice of this.voices) voice.stop();
    this.voices.clear();
  }

  dispose() {
    this.stop();
    if (this.context) void this.context.close().catch(() => {});
  }
}

// MAP.C Set_music: songs and ambient songs by a map's logical music number (1–59), 0 = none.
const NORMAL_SONGS = [
  1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 17, 18, 19, 20,
  0, 0, 4, 24, 25, 0, 27, 0, 0, 0, 0, 0, 0, 0, 35, 0, 37, 38, 18, 40,
  41, 42, 3, 38, 41, 41, 20, 41, 37, 1, 24, 19, 24, 39, 23, 43, 44, 45, 0, 0,
];
const AMBIENT_SONGS = [
  15, 6, 34, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 14, 31, 5,
  0, 0, 22, 31, 8, 0, 11, 0, 0, 0, 0, 0, 0, 0, 21, 0, 15, 34, 14, 36,
  10, 12, 9, 9, 13, 16, 22, 28, 29, 29, 32, 32, 33, 5, 12, 0, 0, 0, 0, 0,
];
export const COMBAT_SONG = 26;
export const GAME_OVER_SONG = 43;
const FADE_MS = 800;

/** The song and the ambient song a map plays. */
export function mapSongs(music: number): [number, number] {
  return music > 0 && music < 60 ? [NORMAL_SONGS[music - 1], AMBIENT_SONGS[music - 1]] : [0, 0];
}

/**
 * Plays the songs of SONGS0.XLD + WAVELIB0.XLD (a song and an ambient song in loops, as SOUND.C does with its two
 * song slots). External recordings in music/<n>.mp3 are used when present; otherwise the native WebAudio XMI +
 * WAVELIB0 synthesizer plays directly from the game's XLD archives.
 */
export class MusicPlayer {
  private tracks = [undefined, undefined] as (HTMLAudioElement | undefined)[];
  private xmi = new XmiPlayer();
  private activeXmi: [number, number] = [0, 0];
  private mp3Missing = new Set<number>();
  private hasInstallation = false;
  private wanted: [number, number] = [0, 0];
  private volume = 0.6;
  private ambientScale = 1;
  private engine: SynthEngine = 'auto';
  private muted = false;

  setInstallation(installation: Installation) {
    this.hasInstallation = true;
    this.xmi.setInstallation(installation);
    this.activeXmi = [0, 0];
    this.wanted.forEach((number, slot) => {
      if (number && !this.tracks[slot]) this.startXmi(slot as 0 | 1, number);
    });
  }

  /** Plays a song and an ambient song; the same numbers keep playing, others fade over. */
  play(song: number, ambient = 0) {
    const previous = this.wanted;
    this.wanted = [song, ambient];
    this.wanted.forEach((number, slot) => {
      const idx = slot as 0 | 1;
      if (number !== previous[idx] || (number && !this.tracks[idx] && this.activeXmi[idx] !== number)) this.load(idx, number);
    });
  }

  stop() {
    this.play(0, 0);
    this.activeXmi = [0, 0];
    this.xmi.stopAll();
  }

  private startXmi(slot: 0 | 1, number: number) {
    if (!this.hasInstallation || this.activeXmi[slot] === number) return;
    this.activeXmi[slot] = number;
    void this.xmi.playSlot(slot, number);
  }

  setVolume(volume: number) {
    this.volume = volume;
    this.xmi.setVolume(volume);
    this.tracks.forEach((track, slot) => { if (track) track.volume = this.level(slot as 0 | 1); });
  }

  setAmbientScale(scale: number) {
    this.ambientScale = Math.max(0, Math.min(1, scale));
    this.xmi.setAmbientScale(this.ambientScale);
    if (this.tracks[1]) this.tracks[1].volume = this.level(1);
  }

  setEngine(engine: SynthEngine) {
    if (this.engine === engine) return;
    this.engine = engine;
    this.xmi.setEngine(engine);
    // Restart current songs so the chosen engine applies immediately.
    const [song, ambient] = this.wanted;
    this.wanted = [0, 0];
    this.activeXmi = [0, 0];
    this.xmi.stopAll();
    if (song || ambient) this.play(song, ambient);
  }

  setSb16Filter(enabled: boolean) {
    this.xmi.setSb16Filter(enabled);
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.xmi.setMuted(muted);
    this.tracks.forEach((track, slot) => { if (track) track.volume = this.level(slot as 0 | 1); });
  }

  /** Browsers start audio only after a user gesture: retry the wanted songs then. */
  unlock() {
    this.xmi.unlock();
    for (const track of this.tracks) if (track?.paused && track.dataset.song !== '0') void track.play().catch(() => {});
  }

  private level(slot: 0 | 1 = 0) {
    return this.muted ? 0 : this.volume * (slot === 1 ? this.ambientScale : 1);
  }

  private load(slot: 0 | 1, number: number) {
    const old = this.tracks[slot];
    if (number && (Number(old?.dataset.song ?? 0) === number || this.activeXmi[slot] === number)) return;
    if (old) this.fadeOut(old);
    this.tracks[slot] = undefined;
    this.activeXmi[slot] = 0;
    this.xmi.stopSlot(slot);
    if (!number) return;
    if (this.engine !== 'auto' || this.mp3Missing.has(number) || typeof Audio === 'undefined') {
      this.startXmi(slot, number);
      return;
    }
    const track = new Audio(`./music/${number}.mp3`);
    track.dataset.song = String(number);
    track.loop = true;
    track.volume = 0;
    track.addEventListener('error', () => {
      this.mp3Missing.add(number);
      if (this.tracks[slot] === track) {
        this.tracks[slot] = undefined;
        if (this.wanted[slot] === number) this.startXmi(slot, number);
      }
    }, { once: true });
    this.tracks[slot] = track;
    void track.play().catch(() => {});
    this.fade(track, this.level(slot));
  }

  private fadeOut(track: HTMLAudioElement) {
    this.fade(track, 0, () => { track.pause(); track.src = ''; });
  }

  private fade(track: HTMLAudioElement, to: number, done?: () => void) {
    const from = track.volume, start = performance.now();
    // A timer, not animation frames: those stop in a hidden tab and the old song would keep playing.
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / FADE_MS);
      track.volume = from + (to - from) * t;
      if (t < 1) setTimeout(step, 50);
      else done?.();
    };
    step();
  }
}
