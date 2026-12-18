import type { Installation } from './assets.ts';

/** Miles Sound System (AIL) XMI runs at a fixed 120 Hz tick clock. */
export const XMI_TICKS_PER_SECOND = 120;

export interface XmiEvent {
  tick: number;
  kind: 'note' | 'program' | 'control' | 'pitch';
  channel: number;
  a: number;
  b: number;
  duration?: number;
}

export interface XmiSong {
  durationTicks: number;
  /** Tick to jump back to when looping (set by XMI CC 116=0 infinite FOR-loop, otherwise 0). */
  loopStartTick: number;
  events: XmiEvent[];
}

export interface WaveSample {
  patch: number;
  baseNote: number;
  rate: number;
  loopStart: number;
  loopLength: number;
  pcm: Uint8Array;
}

export interface OplOperator {
  mult: number;
  sustained: boolean;
  ksl: number;
  tl: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  wave: number;
}

export interface OplTimbre {
  bank: number;
  patch: number;
  transpose: number;
  feedback: number;
  additive: boolean;
  mod: OplOperator;
  car: OplOperator;
}

const OPL_MULT = [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15];

function parseOplOp(ave: number, kslTl: number, ad: number, sr: number, ws: number): OplOperator {
  return {
    mult: OPL_MULT[ave & 0x0f],
    sustained: Boolean(ave & 0x20),
    ksl: (kslTl >> 6) & 0x03,
    tl: kslTl & 0x3f,
    attack: (ad >> 4) & 0x0f,
    decay: ad & 0x0f,
    sustain: (sr >> 4) & 0x0f,
    release: sr & 0x0f,
    wave: ws & 0x03,
  };
}

/** OPL2 Key Scale Level attenuation in dB (0: 0 dB/oct, 1: 1.5 dB/oct, 2: 3.0 dB/oct, 3: 6.0 dB/oct above C3). */
export function oplKslAttenuationDb(ksl: number, midiNote: number): number {
  if (ksl <= 0 || midiNote <= 48) return 0;
  const slope = ksl === 1 ? 1.5 : ksl === 2 ? 3.0 : 6.0;
  return Math.min(48, ((midiNote - 48) / 12) * slope);
}

/** Parses Miles Sound System AIL Global Timbre Library (DRIVERS/ALBISND.OPL or ALBISND.AD, 14-byte OPL2 records). */
export function parseOplTimbres(bytes: Uint8Array): Map<string, OplTimbre> {
  const map = new Map<string, OplTimbre>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  while (off + 6 <= bytes.length) {
    const patch = bytes[off], bank = bytes[off + 1];
    if (patch === 0xff && bank === 0xff) break;
    const ptr = view.getUint32(off + 2, true);
    off += 6;
    if (ptr + 14 > bytes.length) continue;
    const len = view.getUint16(ptr, true);
    if (len < 14) continue;
    const transpose = (bytes[ptr + 2] << 24) >> 24;
    const mod = parseOplOp(bytes[ptr + 3], bytes[ptr + 4], bytes[ptr + 5], bytes[ptr + 6], bytes[ptr + 7]);
    const fbC = bytes[ptr + 8];
    const car = parseOplOp(bytes[ptr + 9], bytes[ptr + 10], bytes[ptr + 11], bytes[ptr + 12], bytes[ptr + 13]);
    map.set(`${bank}:${patch}`, {
      bank, patch, transpose,
      feedback: (fbC >> 1) & 0x07,
      additive: Boolean(fbC & 1),
      mod, car,
    });
  }
  return map;
}

function findChunk(bytes: Uint8Array, tag: string) {
  const target = [tag.charCodeAt(0), tag.charCodeAt(1), tag.charCodeAt(2), tag.charCodeAt(3)];
  for (let i = 0; i + 8 <= bytes.length; i++) {
    if (bytes[i] === target[0] && bytes[i + 1] === target[1] && bytes[i + 2] === target[2] && bytes[i + 3] === target[3]) {
      const length = ((bytes[i + 4] << 24) | (bytes[i + 5] << 16) | (bytes[i + 6] << 8) | bytes[i + 7]) >>> 0;
      if (i + 8 + length <= bytes.length) return bytes.subarray(i + 8, i + 8 + length);
    }
  }
}

/** Parses an IFF/XMID (Miles Sound System XMI) entry from SONGS0.XLD into timed MIDI events, supporting CC 116/117 loops. */
export function parseXmi(bytes: Uint8Array): XmiSong {
  const evnt = findChunk(bytes, 'EVNT');
  if (!evnt) return { durationTicks: 0, loopStartTick: 0, events: [] };
  const events: XmiEvent[] = [];
  const loopStack: { offset: number; count: number; startTick: number }[] = [];
  let offset = 0;
  let tick = 0;
  let maxTick = 0;
  let loopStartTick = 0;
  let guard = 0;
  const readVlq = () => {
    let value = 0;
    while (offset < evnt.length) {
      const byte = evnt[offset++];
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    return value;
  };
  while (offset < evnt.length && guard++ < 200_000) {
    const byte = evnt[offset++];
    if (byte < 0x80) {
      tick += byte;
      if (tick > maxTick) maxTick = tick;
      continue;
    }
    const status = byte & 0xf0;
    const channel = byte & 0x0f;
    if (status === 0x90) {
      if (offset + 2 > evnt.length) break;
      const note = evnt[offset++], velocity = evnt[offset++];
      const duration = readVlq();
      if (velocity > 0) {
        events.push({ tick, kind: 'note', channel, a: note, b: velocity, duration: Math.max(1, duration) });
        if (tick + duration > maxTick) maxTick = tick + duration;
      }
    } else if (status === 0x80 || status === 0xa0) {
      offset += 2;
    } else if (status === 0xb0) {
      if (offset + 2 > evnt.length) break;
      const controller = evnt[offset++], value = evnt[offset++];
      // Miles Sound System XMI FOR-loop controllers: CC 116 begins a loop (0 = infinite), CC 117 jumps back.
      if (controller === 116) {
        if (value === 0) loopStartTick = tick;
        else if (loopStack.length < 4) loopStack.push({ offset, count: value, startTick: tick });
      } else if (controller === 117) {
        const top = loopStack.at(-1);
        if (top && value >= 64) {
          top.count--;
          if (top.count > 0) offset = top.offset;
          else loopStack.pop();
        }
      } else {
        events.push({ tick, kind: 'control', channel, a: controller, b: value });
      }
    } else if (status === 0xc0) {
      if (offset + 1 > evnt.length) break;
      events.push({ tick, kind: 'program', channel, a: evnt[offset++], b: 0 });
    } else if (status === 0xd0) {
      offset += 1;
    } else if (status === 0xe0) {
      if (offset + 2 > evnt.length) break;
      const lsb = evnt[offset++], msb = evnt[offset++];
      events.push({ tick, kind: 'pitch', channel, a: lsb, b: msb });
    } else if (byte === 0xff) {
      if (offset >= evnt.length) break;
      const metaType = evnt[offset++];
      const length = readVlq();
      offset += length;
      if (metaType === 0x2f) break;
    } else if (byte === 0xf0 || byte === 0xf7) {
      const length = readVlq();
      offset += length;
    }
  }
  return { durationTicks: Math.max(tick, maxTick), loopStartTick, events };
}

/** Parses a WAVELIB0.XLD entry: 512 × 32-byte descriptors followed by unsigned 8-bit PCM samples. */
export function parseWaveLib(bytes: Uint8Array): WaveSample[] {
  const headerSize = 512 * 32;
  if (bytes.length < headerSize) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples: WaveSample[] = [];
  for (let i = 0; i < 512; i++) {
    const base = i * 32;
    const type = view.getUint32(base, true);
    const patch = view.getUint32(base + 4, true);
    const baseNote = view.getUint32(base + 8, true);
    const offset = view.getUint32(base + 12, true);
    const length = view.getUint32(base + 16, true);
    const loopStart = view.getUint32(base + 20, true);
    const loopLength = view.getUint32(base + 24, true);
    const rate = view.getUint32(base + 28, true);
    if (type === 0xffffffff || patch >= 256 || !length || !rate || offset < headerSize || offset + length > bytes.length) continue;
    samples.push({ patch, baseNote, rate, loopStart, loopLength, pcm: bytes.subarray(offset, offset + length) });
  }
  return samples;
}

/** Evaluates one cycle (N samples) of OPL2 waveform (0..3) with operator-1 self-feedback (0..7). */
export function oplFeedbackWaveform(mode: number, feedback: number, N = 256): Float32Array {
  const evalWave = (t: number) => {
    const p = ((t % 1) + 1) % 1;
    const s = Math.sin(2 * Math.PI * p);
    if (mode === 0) return s;
    if (mode === 1) return p < 0.5 ? s : 0;
    if (mode === 2) return Math.abs(s);
    return (p < 0.25 || (p >= 0.5 && p < 0.75)) ? Math.abs(s) : 0;
  };
  const out = new Float32Array(N);
  // OPL2 feedback scaling: fb=0 -> 0, fb=1..7 -> 2^(fb-8) * pi radians in phase domain (approx 0..2.0 cycles).
  const beta = feedback > 0 ? Math.min(0.45, 2 ** (feedback - 7) * 0.5) : 0;
  let prev1 = 0, prev2 = 0;
  // Warm up 1 full cycle so feedback reaches steady state cleanly at sample 0.
  for (let pass = 0; pass < 2; pass++) {
    for (let n = 0; n < N; n++) {
      const y = evalWave(n / N + beta * (prev1 + prev2) * 0.5);
      prev2 = prev1;
      prev1 = y;
      if (pass === 1) out[n] = y;
    }
  }
  return out;
}

/** Builds a 4x8 matrix of PeriodicWaves for OPL2 waveforms 0..3 across feedback levels 0..7. */
function buildOplWaves(ctx: BaseAudioContext): PeriodicWave[][] {
  const N = 256, H = 32;
  return [0, 1, 2, 3].map(mode =>
    Array.from({ length: 8 }, (_, fb) => {
      const samples = oplFeedbackWaveform(mode, fb, N);
      const real = new Float32Array(H + 1);
      const imag = new Float32Array(H + 1);
      for (let k = 1; k <= H; k++) {
        let re = 0, im = 0;
        for (let n = 0; n < N; n++) {
          const ang = (2 * Math.PI * k * n) / N;
          re += samples[n] * Math.cos(ang);
          im += samples[n] * Math.sin(ang);
        }
        real[k] = (2 * re) / N;
        imag[k] = (2 * im) / N;
      }
      return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
    }),
  );
}

/** Converts OPL2 4-bit attack/decay/release rate (0..15) into approximate seconds. */
function oplRateSeconds(rate: number, isAttack: boolean) {
  if (rate <= 0) return isAttack ? 2.5 : 4.0;
  if (rate >= 15) return isAttack ? 0.002 : 0.015;
  const base = isAttack ? 1.8 : 3.2;
  return Math.max(0.003, base * 2 ** (-(rate - 1) * 0.55));
}

interface SynthPatch {
  wave: OscillatorType;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  cutoff: number;
  detune?: number;
  gain?: number;
}

/** General MIDI fallback family (0..15) when DRIVERS/ALBISND.OPL is not present in the selected folder. */
function gmPatch(program: number): SynthPatch {
  const family = program >> 3;
  switch (family) {
    case 0: return { wave: 'triangle', attack: 0.008, decay: 0.25, sustain: 0.35, release: 0.18, cutoff: 3400, gain: 0.9 };
    case 1: return { wave: 'sine', attack: 0.005, decay: 0.22, sustain: 0.2, release: 0.22, cutoff: 4200, gain: 0.85 };
    case 2: return { wave: 'sawtooth', attack: 0.02, decay: 0.1, sustain: 0.7, release: 0.12, cutoff: 2200, gain: 0.55 };
    case 3: return { wave: 'triangle', attack: 0.006, decay: 0.28, sustain: 0.25, release: 0.16, cutoff: 2800, gain: 0.8 };
    case 4: return { wave: 'triangle', attack: 0.01, decay: 0.18, sustain: 0.55, release: 0.12, cutoff: 1100, gain: 1.0 };
    case 5: case 6: return { wave: 'sawtooth', attack: 0.08, decay: 0.2, sustain: 0.72, release: 0.32, cutoff: 2400, detune: 5, gain: 0.5 };
    case 7: return { wave: 'sawtooth', attack: 0.04, decay: 0.15, sustain: 0.65, release: 0.15, cutoff: 2600, gain: 0.55 };
    case 8: case 9: return { wave: 'triangle', attack: 0.035, decay: 0.12, sustain: 0.65, release: 0.18, cutoff: 2500, gain: 0.75 };
    case 10: return { wave: 'square', attack: 0.015, decay: 0.15, sustain: 0.6, release: 0.15, cutoff: 2600, gain: 0.45 };
    case 11: return { wave: 'sine', attack: 0.18, decay: 0.3, sustain: 0.7, release: 0.45, cutoff: 1800, detune: 7, gain: 0.65 };
    case 12: return { wave: 'triangle', attack: 0.05, decay: 0.3, sustain: 0.4, release: 0.35, cutoff: 3000, gain: 0.65 };
    case 13: return { wave: 'triangle', attack: 0.008, decay: 0.32, sustain: 0.2, release: 0.25, cutoff: 3200, gain: 0.8 };
    case 14: return { wave: 'triangle', attack: 0.004, decay: 0.12, sustain: 0.05, release: 0.1, cutoff: 2000, gain: 0.9 };
    default: return { wave: 'sine', attack: 0.03, decay: 0.25, sustain: 0.3, release: 0.25, cutoff: 2200, gain: 0.6 };
  }
}

export type SynthEngine = 'auto' | 'opl' | 'wavetable';

interface ChannelState {
  program: number;
  bank: number;
  volume: number;
  expression: number;
  pan: number;
  bend: number;
  modWheel: number;
}

interface ActiveSlot {
  slotIndex: 0 | 1;
  songNumber: number;
  song: XmiSong;
  waveSamples: { sample: WaveSample; buffer: AudioBuffer }[];
  gain: GainNode;
  channels: ChannelState[];
  nextIndex: number;
  loopIndex: number;
  loopStartTime: number;
  nodes: Set<AudioNode>;
}

const LOOKAHEAD_S = 0.18;
const SCHEDULER_MS = 35;
const MAX_ACTIVE_NODES = 64;

/** Native WebAudio player for Albion's SONGS0.XLD (XMI) + WAVELIB0.XLD (PCM ambient) + DRIVERS/ALBISND.OPL (OPL FM). */
export class XmiPlayer {
  private context?: AudioContext;
  private masterFilter?: BiquadFilterNode;
  private noise?: AudioBuffer;
  private oplWaves?: PeriodicWave[][];
  private installation?: Installation;
  private timbres?: Map<string, OplTimbre>;
  private slots: [ActiveSlot | undefined, ActiveSlot | undefined] = [undefined, undefined];
  private generation = [0, 0];
  private volume = 0.6;
  private ambientScale = 1;
  private engine: SynthEngine = 'auto';
  private sb16Filter = true;
  private muted = false;
  private timer?: ReturnType<typeof setInterval>;

  setInstallation(installation: Installation) {
    this.stopAll();
    this.installation = installation;
    this.timbres = undefined;
    void installation.timbreLibrary().then(bytes => {
      if (this.installation === installation && bytes) this.timbres = parseOplTimbres(bytes);
    });
  }

  setVolume(volume: number) {
    this.volume = volume;
    this.applyVolume();
  }

  setAmbientScale(scale: number) {
    this.ambientScale = Math.max(0, Math.min(1, scale));
    this.applyVolume();
  }

  setEngine(engine: SynthEngine) {
    this.engine = engine;
  }

  setSb16Filter(enabled: boolean) {
    this.sb16Filter = enabled;
    if (this.masterFilter && this.context) {
      this.masterFilter.frequency.setTargetAtTime(enabled ? 6800 : 20000, this.context.currentTime, 0.05);
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.applyVolume();
  }

  unlock() {
    if (this.muted || !this.context) return;
    if (this.context.state !== 'running') void this.context.resume().catch(() => {});
  }

  private ensureContext() {
    if (typeof AudioContext === 'undefined') return undefined;
    if (!this.context) {
      try {
        this.context = new AudioContext();
        const filter = this.context.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = this.sb16Filter ? 6800 : 20000;
        filter.Q.value = 0.65;
        filter.connect(this.context.destination);
        this.masterFilter = filter;
        const length = Math.floor(this.context.sampleRate * 0.5);
        this.noise = this.context.createBuffer(1, length, this.context.sampleRate);
        const data = this.noise.getChannelData(0);
        for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
        this.oplWaves = buildOplWaves(this.context);
      } catch {
        return undefined;
      }
    }
    if (!this.muted && this.context.state === 'suspended') void this.context.resume().catch(() => {});
    return this.context;
  }

  private level(slotIndex: 0 | 1) {
    return this.muted ? 0 : this.volume * 0.35 * (slotIndex === 1 ? this.ambientScale : 1);
  }

  private applyVolume() {
    const ctx = this.context;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const slot of this.slots) {
      if (!slot) continue;
      slot.gain.gain.cancelScheduledValues(now);
      slot.gain.gain.setTargetAtTime(this.level(slot.slotIndex), now, 0.08);
    }
  }

  async playSlot(slotIndex: 0 | 1, songNumber: number) {
    const gen = ++this.generation[slotIndex];
    this.stopSlot(slotIndex);
    if (!songNumber || !this.installation) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const [songBytes, waveBytes, timbreBytes] = await Promise.all([
        this.installation.entry('SONGS', songNumber),
        this.installation.entry('WAVELIB', songNumber).catch(() => new Uint8Array(0)),
        this.timbres ? Promise.resolve(undefined) : this.installation.timbreLibrary(),
      ]);
      if (gen !== this.generation[slotIndex]) return;
      if (timbreBytes && !this.timbres) this.timbres = parseOplTimbres(timbreBytes);
      const song = parseXmi(songBytes);
      if (!song.events.length) return;
      const waveSamples = parseWaveLib(waveBytes).map(sample => {
        const buffer = ctx.createBuffer(1, sample.pcm.length, Math.max(4000, Math.min(48000, sample.rate)));
        const ch = buffer.getChannelData(0);
        for (let i = 0; i < sample.pcm.length; i++) ch[i] = (sample.pcm[i] - 128) / 128;
        return { sample, buffer };
      });
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(this.level(slotIndex), ctx.currentTime + 0.4);
      gain.connect(this.masterFilter ?? ctx.destination);
      const channels: ChannelState[] = Array.from({ length: 16 }, () => ({
        program: 0, bank: 0, volume: 100, expression: 127, pan: 64, bend: 0, modWheel: 0,
      }));
      const loopIndex = song.loopStartTick > 0
        ? Math.max(0, song.events.findIndex(event => event.tick >= song.loopStartTick)) : 0;
      this.slots[slotIndex] = {
        slotIndex, songNumber, song, waveSamples, gain, channels,
        nextIndex: 0, loopIndex, loopStartTime: ctx.currentTime + 0.05, nodes: new Set(),
      };
      this.ensureTimer();
    } catch {
      // Missing song entry stays silent.
    }
  }

  stopSlot(slotIndex: 0 | 1) {
    this.generation[slotIndex]++;
    const old = this.slots[slotIndex];
    this.slots[slotIndex] = undefined;
    if (!old) return;
    for (const node of old.nodes) {
      try {
        if ('stop' in node && typeof (node as AudioScheduledSourceNode).stop === 'function') {
          (node as AudioScheduledSourceNode).stop();
        }
        node.disconnect();
      } catch {
        // Already ended.
      }
    }
    old.nodes.clear();
    try { old.gain.disconnect(); } catch { /* ignore */ }
    if (!this.slots[0] && !this.slots[1] && this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  stopAll() {
    this.stopSlot(0);
    this.stopSlot(1);
  }

  private ensureTimer() {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => this.schedule(), SCHEDULER_MS);
  }

  private schedule() {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running') return;
    const horizon = ctx.currentTime + LOOKAHEAD_S;
    for (const slot of this.slots) {
      if (!slot) continue;
      const { song } = slot;
      const loopSpanTicks = Math.max(30, song.durationTicks - song.loopStartTick);
      const loopLengthS = loopSpanTicks / XMI_TICKS_PER_SECOND;
      let guard = 0;
      while (guard++ < 256) {
        if (slot.nextIndex >= song.events.length) {
          slot.nextIndex = slot.loopIndex;
          slot.loopStartTime += loopLengthS;
          if (slot.loopStartTime + song.loopStartTick / XMI_TICKS_PER_SECOND < ctx.currentTime - 0.5) {
            slot.loopStartTime = ctx.currentTime + 0.02 - song.loopStartTick / XMI_TICKS_PER_SECOND;
          }
        }
        const event = song.events[slot.nextIndex];
        const when = slot.loopStartTime + event.tick / XMI_TICKS_PER_SECOND;
        if (when > horizon) break;
        slot.nextIndex++;
        if (when < ctx.currentTime - 0.25) {
          this.applyState(slot, event);
          continue;
        }
        this.trigger(ctx, slot, event, Math.max(ctx.currentTime, when));
      }
    }
  }

  private applyState(slot: ActiveSlot, event: XmiEvent) {
    const ch = slot.channels[event.channel];
    if (!ch) return;
    if (event.kind === 'program') ch.program = event.a;
    else if (event.kind === 'control') {
      if (event.a === 0 || event.a === 114) ch.bank = event.b;
      else if (event.a === 1) ch.modWheel = event.b;
      else if (event.a === 7) ch.volume = event.b;
      else if (event.a === 11) ch.expression = event.b;
      else if (event.a === 10) ch.pan = event.b;
      else if (event.a === 121) { ch.volume = 100; ch.expression = 127; ch.pan = 64; ch.bend = 0; ch.modWheel = 0; }
    } else if (event.kind === 'pitch') {
      ch.bend = (((event.b << 7) | event.a) - 8192) / 8192;
    }
  }

  private trigger(ctx: BaseAudioContext, slot: ActiveSlot, event: XmiEvent, when: number) {
    if (event.kind !== 'note') {
      this.applyState(slot, event);
      return;
    }
    if (slot.nodes.size >= MAX_ACTIVE_NODES) return;
    const ch = slot.channels[event.channel];
    const amp = (event.b / 127) * (ch.volume / 127) * (ch.expression / 127);
    if (amp <= 0.002) return;
    const duration = Math.max(0.03, (event.duration ?? 12) / XMI_TICKS_PER_SECOND);
    const panValue = (ch.pan - 64) / 64;

    // 1. WAVELIB0 PCM sample match (ambient soundscapes & digitized instruments; skipped on music slot when pure OPL mode).
    const allowWave = slot.slotIndex === 1 || this.engine !== 'opl';
    const waveMatch = allowWave ? this.findWaveSample(slot, ch.program, event.a) : undefined;
    if (waveMatch) {
      const source = ctx.createBufferSource();
      const env = ctx.createGain();
      const pan = ctx.createStereoPanner();
      source.buffer = waveMatch.buffer;
      source.playbackRate.value = Math.max(0.15, Math.min(4, 2 ** ((event.a - waveMatch.sample.baseNote + ch.bend * 2) / 12)));
      if (waveMatch.sample.loopLength > 0) {
        source.loop = true;
        source.loopStart = waveMatch.sample.loopStart / waveMatch.sample.rate;
        source.loopEnd = (waveMatch.sample.loopStart + waveMatch.sample.loopLength) / waveMatch.sample.rate;
      }
      const playDur = source.loop ? duration : Math.min(duration + 0.15, waveMatch.buffer.duration / source.playbackRate.value);
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(amp * 1.1, when + 0.015);
      env.gain.setValueAtTime(amp * 1.1, when + Math.max(0.02, playDur - 0.05));
      env.gain.linearRampToValueAtTime(0.0001, when + playDur);
      pan.pan.value = panValue;
      source.connect(env).connect(pan).connect(slot.gain);
      slot.nodes.add(source);
      source.addEventListener('ended', () => {
        slot.nodes.delete(source);
        source.disconnect(); env.disconnect(); pan.disconnect();
      }, { once: true });
      source.start(when);
      source.stop(when + playDur + 0.02);
      return;
    }

    // 2. MIDI Channel 9: Percussion (using OPL bank 127 timbre if available + noise body).
    if (event.channel === 9) {
      const oplDrum = this.engine !== 'wavetable' ? this.timbres?.get(`127:${event.a}`) : undefined;
      if (oplDrum) this.playOplVoice(ctx, slot, oplDrum, oplDrum.transpose > 0 ? oplDrum.transpose : event.a, amp * 0.75, Math.min(0.35, duration), panValue, 0, 0, when);
      this.playPercussion(ctx, slot, event.a, amp * (oplDrum ? 0.55 : 1), panValue, when);
      return;
    }

    // 3. Authentic 2-operator OPL2/OPL3 FM voice from DRIVERS/ALBISND.OPL when available.
    const timbre = this.engine !== 'wavetable'
      ? (this.timbres?.get(`${ch.bank}:${ch.program}`) ?? this.timbres?.get(`0:${ch.program}`)) : undefined;
    if (timbre) {
      this.playOplVoice(ctx, slot, timbre, event.a + timbre.transpose, amp, duration, panValue, ch.bend, ch.modWheel, when);
      return;
    }

    // 4. General MIDI WebAudio fallback when DRIVERS/ALBISND.OPL is not present.
    const patch = gmPatch(ch.program);
    const freq = 440 * 2 ** ((event.a - 69 + ch.bend * 2) / 12);
    if (freq < 20 || freq > 14000) return;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();
    const pan = ctx.createStereoPanner();
    osc.type = patch.wave;
    osc.frequency.setValueAtTime(freq, when);
    if (patch.detune) osc.detune.setValueAtTime(patch.detune, when);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(12000, patch.cutoff + freq * 1.5), when);
    const peak = amp * (patch.gain ?? 0.7) * 0.45;
    const sustainLevel = Math.max(0.0001, peak * patch.sustain);
    const attackEnd = when + Math.min(patch.attack, duration * 0.5);
    const decayEnd = Math.min(when + duration, attackEnd + patch.decay);
    const releaseEnd = when + duration + patch.release;
    env.gain.setValueAtTime(0.0001, when);
    env.gain.linearRampToValueAtTime(peak, attackEnd);
    env.gain.exponentialRampToValueAtTime(sustainLevel, Math.max(attackEnd + 0.005, decayEnd));
    env.gain.setValueAtTime(sustainLevel, Math.max(decayEnd, when + duration));
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);
    pan.pan.value = panValue;
    osc.connect(filter).connect(env).connect(pan).connect(slot.gain);
    slot.nodes.add(osc);
    osc.addEventListener('ended', () => {
      slot.nodes.delete(osc);
      osc.disconnect(); filter.disconnect(); env.disconnect(); pan.disconnect();
    }, { once: true });
    osc.start(when);
    osc.stop(releaseEnd + 0.02);
  }

  private playOplVoice(ctx: BaseAudioContext, slot: ActiveSlot, timbre: OplTimbre, note: number, amp: number,
    duration: number, panValue: number, bend: number, modWheel: number, when: number) {
    const baseFreq = 440 * 2 ** ((note - 69 + bend * 2) / 12);
    if (baseFreq < 20 || baseFreq > 12000) return;
    const carFreq = Math.min(14000, baseFreq * timbre.car.mult);
    const modFreq = Math.min(14000, baseFreq * timbre.mod.mult);
    const carOsc = ctx.createOscillator();
    const modOsc = ctx.createOscillator();
    const carEnv = ctx.createGain();
    const modEnv = ctx.createGain();
    const pan = ctx.createStereoPanner();
    if (this.oplWaves) {
      carOsc.setPeriodicWave(this.oplWaves[timbre.car.wave][0]);
      // Operator 1 uses the precomputed OPL2 self-feedback PeriodicWave for its feedback register (0..7).
      modOsc.setPeriodicWave(this.oplWaves[timbre.mod.wave][timbre.feedback & 0x07]);
    }
    carOsc.frequency.setValueAtTime(carFreq, when);
    modOsc.frequency.setValueAtTime(modFreq, when);
    let vibOsc: OscillatorNode | undefined;
    let vibGain: GainNode | undefined;
    if (modWheel > 4) {
      vibOsc = ctx.createOscillator();
      vibGain = ctx.createGain();
      vibOsc.frequency.setValueAtTime(5.5, when);
      vibGain.gain.setValueAtTime(carFreq * (modWheel / 127) * 0.018, when);
      vibOsc.connect(vibGain).connect(carOsc.frequency);
    }

    const scheduleOp = (gainNode: GainNode, op: OplOperator, peak: number) => {
      const a = Math.min(oplRateSeconds(op.attack, true), duration * 0.6);
      const d = oplRateSeconds(op.decay, false);
      const s = Math.max(0.0001, peak * (10 ** (-(op.sustain * 3) / 20)));
      const r = Math.min(1.5, oplRateSeconds(op.release, false));
      const aEnd = when + a;
      const dEnd = Math.min(when + duration, aEnd + d);
      const rEnd = when + duration + r;
      gainNode.gain.setValueAtTime(0.0001, when);
      gainNode.gain.linearRampToValueAtTime(Math.max(0.0002, peak), aEnd);
      gainNode.gain.exponentialRampToValueAtTime(s, Math.max(aEnd + 0.004, dEnd));
      if (!op.sustained) {
        gainNode.gain.exponentialRampToValueAtTime(0.0001, Math.max(dEnd + 0.01, rEnd));
      } else {
        gainNode.gain.setValueAtTime(s, Math.max(dEnd, when + duration));
        gainNode.gain.exponentialRampToValueAtTime(0.0001, rEnd);
      }
      return rEnd;
    };

    const carAttenDb = timbre.car.tl * 0.75 + oplKslAttenuationDb(timbre.car.ksl, note);
    const modAttenDb = timbre.mod.tl * 0.75 + oplKslAttenuationDb(timbre.mod.ksl, note);
    const carLevel = amp * (10 ** (-carAttenDb / 20)) * 0.42;
    const modLevel = 10 ** (-modAttenDb / 20);
    const carEnd = scheduleOp(carEnv, timbre.car, carLevel);
    if (timbre.additive) {
      const modEnd = scheduleOp(modEnv, timbre.mod, amp * modLevel * 0.35);
      modOsc.connect(modEnv).connect(pan);
      carOsc.connect(carEnv).connect(pan);
      const end = Math.max(carEnd, modEnd);
      pan.pan.value = panValue;
      pan.connect(slot.gain);
      slot.nodes.add(carOsc);
      slot.nodes.add(modOsc);
      if (vibOsc) slot.nodes.add(vibOsc);
      carOsc.addEventListener('ended', () => {
        slot.nodes.delete(carOsc); slot.nodes.delete(modOsc);
        if (vibOsc) { slot.nodes.delete(vibOsc); vibOsc.disconnect(); vibGain?.disconnect(); }
        carOsc.disconnect(); modOsc.disconnect(); carEnv.disconnect(); modEnv.disconnect(); pan.disconnect();
      }, { once: true });
      carOsc.start(when); modOsc.start(when); vibOsc?.start(when);
      carOsc.stop(end + 0.02); modOsc.stop(end + 0.02); vibOsc?.stop(end + 0.02);
    } else {
      const fmDepth = baseFreq * (1.8 + timbre.feedback * 0.35) * modLevel;
      scheduleOp(modEnv, timbre.mod, fmDepth);
      modOsc.connect(modEnv).connect(carOsc.frequency);
      carOsc.connect(carEnv).connect(pan);
      pan.pan.value = panValue;
      pan.connect(slot.gain);
      slot.nodes.add(carOsc);
      slot.nodes.add(modOsc);
      if (vibOsc) slot.nodes.add(vibOsc);
      carOsc.addEventListener('ended', () => {
        slot.nodes.delete(carOsc); slot.nodes.delete(modOsc);
        if (vibOsc) { slot.nodes.delete(vibOsc); vibOsc.disconnect(); vibGain?.disconnect(); }
        carOsc.disconnect(); modOsc.disconnect(); carEnv.disconnect(); modEnv.disconnect(); pan.disconnect();
      }, { once: true });
      carOsc.start(when); modOsc.start(when); vibOsc?.start(when);
      carOsc.stop(carEnd + 0.02); modOsc.stop(carEnd + 0.02); vibOsc?.stop(carEnd + 0.02);
    }
  }

  private findWaveSample(slot: ActiveSlot, program: number, note: number) {
    let best: { sample: WaveSample; buffer: AudioBuffer } | undefined;
    let bestDiff = Infinity;
    for (const entry of slot.waveSamples) {
      if (entry.sample.patch !== program) continue;
      const diff = Math.abs(entry.sample.baseNote - note);
      if (diff < bestDiff) { best = entry; bestDiff = diff; }
    }
    return best;
  }

  private playPercussion(ctx: BaseAudioContext, slot: ActiveSlot, note: number, amp: number, panValue: number, when: number) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = panValue;
    pan.connect(slot.gain);
    const isKick = note === 35 || note === 36;
    const isTom = (note >= 41 && note <= 50 && note !== 42 && note !== 44 && note !== 46) || (note >= 60 && note <= 66);
    if (isKick || isTom) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      const startFreq = isKick ? 135 : 90 + (note - 41) * 14;
      osc.frequency.setValueAtTime(startFreq, when);
      osc.frequency.exponentialRampToValueAtTime(isKick ? 42 : startFreq * 0.55, when + (isKick ? 0.14 : 0.12));
      env.gain.setValueAtTime(amp * 0.65, when);
      env.gain.exponentialRampToValueAtTime(0.0001, when + 0.18);
      osc.connect(env).connect(pan);
      slot.nodes.add(osc);
      osc.addEventListener('ended', () => {
        slot.nodes.delete(osc);
        osc.disconnect(); env.disconnect(); pan.disconnect();
      }, { once: true });
      osc.start(when);
      osc.stop(when + 0.2);
      return;
    }
    if (!this.noise) { pan.disconnect(); return; }
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();
    src.buffer = this.noise;
    const isHat = note === 42 || note === 44 || note === 46 || note >= 49;
    filter.type = isHat ? 'highpass' : 'bandpass';
    filter.frequency.setValueAtTime(isHat ? 5500 : 1800, when);
    const dur = note === 46 || note === 49 || note === 51 ? 0.28 : 0.09;
    env.gain.setValueAtTime(amp * (isHat ? 0.25 : 0.4), when);
    env.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    src.connect(filter).connect(env).connect(pan);
    slot.nodes.add(src);
    src.addEventListener('ended', () => {
      slot.nodes.delete(src);
      src.disconnect(); filter.disconnect(); env.disconnect(); pan.disconnect();
    }, { once: true });
    src.start(when);
    src.stop(when + dur + 0.02);
  }

  /** Renders one full pass of a SONGS0.XLD track offline using the active OPL2/WAVELIB0/SB16 engine and encodes 16-bit WAV. */
  async renderSongToWav(songNumber: number, { sampleRate = 22050, maxSeconds = 180 } = {}): Promise<Uint8Array> {
    if (!this.installation || typeof OfflineAudioContext === 'undefined') {
      throw new Error('OfflineAudioContext není k dispozici.');
    }
    const [songBytes, waveBytes, timbreBytes] = await Promise.all([
      this.installation.entry('SONGS', songNumber),
      this.installation.entry('WAVELIB', songNumber).catch(() => new Uint8Array(0)),
      this.timbres ? Promise.resolve(undefined) : this.installation.timbreLibrary(),
    ]);
    if (timbreBytes && !this.timbres) this.timbres = parseOplTimbres(timbreBytes);
    const song = parseXmi(songBytes);
    const duration = Math.min(maxSeconds, Math.max(1, song.durationTicks / XMI_TICKS_PER_SECOND + 1.5));
    const offline = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
    const savedWaves = this.oplWaves;
    const savedNoise = this.noise;
    try {
      this.oplWaves = buildOplWaves(offline);
      const noiseBuf = offline.createBuffer(1, Math.floor(sampleRate * 0.5), sampleRate);
      const nd = noiseBuf.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      this.noise = noiseBuf;
      const filter = offline.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = this.sb16Filter ? 6800 : 20000;
      filter.Q.value = 0.65;
      filter.connect(offline.destination);
      const gain = offline.createGain();
      gain.gain.value = 0.55;
      gain.connect(filter);
      const waveSamples = parseWaveLib(waveBytes).map(sample => {
        const buffer = offline.createBuffer(1, sample.pcm.length, Math.max(4000, Math.min(48000, sample.rate)));
        const ch = buffer.getChannelData(0);
        for (let i = 0; i < sample.pcm.length; i++) ch[i] = (sample.pcm[i] - 128) / 128;
        return { sample, buffer };
      });
      const channels: ChannelState[] = Array.from({ length: 16 }, () => ({
        program: 0, bank: 0, volume: 100, expression: 127, pan: 64, bend: 0, modWheel: 0,
      }));
      const slot: ActiveSlot = {
        slotIndex: 0, songNumber, song, waveSamples, gain, channels,
        nextIndex: 0, loopIndex: 0, loopStartTime: 0, nodes: new Set(),
      };
      for (const event of song.events) {
        const when = event.tick / XMI_TICKS_PER_SECOND;
        if (when > duration - 0.1) break;
        slot.nodes.clear(); // No live polyphony cap needed during offline render.
        this.trigger(offline, slot, event, when);
      }
      const rendered = await offline.startRendering();
      return encodeWav16(rendered.getChannelData(0), rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0), sampleRate);
    } finally {
      this.oplWaves = savedWaves;
      this.noise = savedNoise;
    }
  }
}

/** Encodes stereo float PCM (-1..1) into a standard 16-bit little-endian RIFF/WAVE buffer. */
export function encodeWav16(left: Float32Array, right: Float32Array, sampleRate: number): Uint8Array {
  const frames = Math.min(left.length, right.length);
  const dataBytes = frames * 4;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, str: string) => { for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(off, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(off + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    off += 4;
  }
  return out;
}
