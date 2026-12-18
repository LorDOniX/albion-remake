import './xld.css';
import './catalog.css';
import './jukebox.css';
import { Installation, type DataFile } from './assets.ts';
import { COMBAT_SONG, GAME_OVER_SONG, mapSongs } from './audio.ts';
import { tr, translatePage } from './lang.ts';
import { knownDataFiles } from './stored-data.ts';
import { parseWaveLib, parseXmi, XMI_TICKS_PER_SECOND, XmiPlayer, type SynthEngine } from './xmi-player.ts';

translatePage();

const status = document.querySelector<HTMLElement>('#source')!;
const grid = document.querySelector<HTMLElement>('#tracks')!;
const picker = document.querySelector<HTMLInputElement>('#directory')!;
const nowPlaying = document.querySelector<HTMLElement>('#now-playing')!;
const nowDetail = document.querySelector<HTMLElement>('#now-detail')!;
const stopBtn = document.querySelector<HTMLButtonElement>('#jb-stop')!;
const exportBtn = document.querySelector<HTMLButtonElement>('#jb-export')!;
const engineSelect = document.querySelector<HTMLSelectElement>('#jb-engine')!;
const sb16Check = document.querySelector<HTMLInputElement>('#jb-sb16')!;
const volumeInput = document.querySelector<HTMLInputElement>('#jb-volume')!;

const player = new XmiPlayer();
let activeTrack: number | undefined;
let currentSource: Installation | undefined;

const SONG_HINTS = new Map<number, string>([
  [COMBAT_SONG, tr('Boj (Combat)', 'Combat')],
  [GAME_OVER_SONG, tr('Konec hry (Game Over)', 'Game Over')],
  [1, tr('Toronto / technické motivy', 'Toronto / Sci-Fi themes')],
  [2, tr('Nakiridaani / vesnice', 'Nakiridaani / Village')],
  [3, tr('Divočina / lesy', 'Wilderness / Forests')],
  [4, 'Jirinaar'],
  [17, tr('Gratogel / město', 'Gratogel / Town')],
  [20, tr('Podzemí / kobky', 'Dungeons / Underground')],
  [24, 'Khamulon / Kenget Kamulos'],
  [38, 'Dji Cantos'],
  [41, tr('Umajo / podzemí', 'Umajo / Underground')],
  [45, tr('Epilog / finále', 'Epilogue / Finale')],
]);

function formatDuration(seconds: number) {
  const s = Math.max(1, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function buildUsageLabels() {
  const roles = new Map<number, Set<string>>();
  const add = (id: number, label: string) => {
    if (!id) return;
    (roles.get(id) ?? roles.set(id, new Set()).get(id)!).add(label);
  };
  for (let m = 1; m < 60; m++) {
    const [song, ambient] = mapSongs(m);
    if (song) add(song, `${tr('Hudba', 'Music')} #${m}`);
    if (ambient) add(ambient, `Ambient #${m}`);
  }
  return roles;
}

function updateActiveCards() {
  for (const btn of grid.querySelectorAll<HTMLButtonElement>('.jukebox-track')) {
    btn.dataset.active = String(Number(btn.dataset.song) === activeTrack);
  }
  exportBtn.disabled = activeTrack === undefined || !currentSource;
}

function playTrack(id: number, label: string, detail: string) {
  activeTrack = id;
  player.unlock();
  player.setVolume(Number(volumeInput.value) / 100);
  player.setEngine(engineSelect.value as SynthEngine);
  player.setSb16Filter(sb16Check.checked);
  void player.playSlot(0, id);
  nowPlaying.textContent = label;
  nowDetail.textContent = detail;
  updateActiveCards();
}

stopBtn.addEventListener('click', () => {
  player.stopAll();
  activeTrack = undefined;
  nowPlaying.textContent = tr('Zastaveno', 'Stopped');
  nowDetail.textContent = '';
  updateActiveCards();
});

engineSelect.addEventListener('change', () => {
  player.setEngine(engineSelect.value as SynthEngine);
  if (activeTrack !== undefined) void player.playSlot(0, activeTrack);
});

sb16Check.addEventListener('change', () => {
  player.setSb16Filter(sb16Check.checked);
});

volumeInput.addEventListener('input', () => {
  player.setVolume(Number(volumeInput.value) / 100);
});

exportBtn.addEventListener('click', async () => {
  if (activeTrack === undefined || !currentSource) return;
  const id = activeTrack;
  exportBtn.disabled = true;
  const oldLabel = exportBtn.textContent;
  exportBtn.textContent = tr('Renderuji WAV…', 'Rendering WAV…');
  try {
    const wav = await player.renderSongToWav(id);
    const blob = new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `albion-song-${String(id).padStart(2, '0')}.wav`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (error) {
    nowDetail.textContent = `${tr('Export selhal', 'Export failed')}: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    exportBtn.textContent = oldLabel;
    updateActiveCards();
  }
});

async function useSource(files: DataFile[] | File[], label: string) {
  player.stopAll();
  activeTrack = undefined;
  grid.replaceChildren();
  status.textContent = tr('Načítám skladby SONGS0.XLD a WAVELIB0.XLD…', 'Loading tracks from SONGS0.XLD and WAVELIB0.XLD…');
  try {
    const source = new Installation(files);
    currentSource = source;
    player.setInstallation(source);
    const timbres = await source.timbreLibrary();
    const roles = buildUsageLabels();
    let count = 0;
    for (let id = 1; id <= 46; id++) {
      const [xmiBytes, waveBytes] = await Promise.all([
        source.entry('SONGS', id).catch(() => undefined),
        source.entry('WAVELIB', id).catch(() => new Uint8Array(0)),
      ]);
      if (!xmiBytes?.length) continue;
      const song = parseXmi(xmiBytes);
      const waves = waveBytes.length ? parseWaveLib(waveBytes).length : 0;
      const dur = formatDuration(song.durationTicks / XMI_TICKS_PER_SECOND);
      const hint = SONG_HINTS.get(id);
      const usage = [...(roles.get(id) ?? [])].slice(0, 3);
      const title = `${tr('Skladba', 'Track')} ${String(id).padStart(2, '0')}${hint ? ` · ${hint}` : ''}`;
      const detail = `${dur} · ${song.events.length} ${tr('událostí', 'events')}${waves ? ` · ${waves} ${tr('PCM samplů', 'PCM samples')}` : ''}${song.loopStartTick ? ` · ${tr('XMI smyčka', 'XMI loop')}` : ''}`;

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'jukebox-track';
      card.dataset.song = String(id);
      const head = document.createElement('div');
      head.className = 'jukebox-track-head';
      const num = document.createElement('span');
      num.className = 'jukebox-track-num';
      num.textContent = title;
      const d = document.createElement('span');
      d.className = 'jukebox-track-dur';
      d.textContent = dur;
      head.append(num, d);

      const tags = document.createElement('div');
      tags.className = 'jukebox-track-tags';
      if (waves) {
        const b = document.createElement('span');
        b.className = 'jukebox-badge wave';
        b.textContent = `WAVELIB (${waves})`;
        tags.append(b);
      }
      if (song.loopStartTick > 0) {
        const b = document.createElement('span');
        b.className = 'jukebox-badge loop';
        b.textContent = 'LOOP';
        tags.append(b);
      }
      for (const u of usage) {
        const b = document.createElement('span');
        b.className = 'jukebox-badge';
        b.textContent = u;
        tags.append(b);
      }
      card.append(head, tags);
      card.addEventListener('click', () => playTrack(id, title, detail));
      grid.append(card);
      count++;
    }
    status.textContent = `${label} · ${count} ${tr('skladeb', 'tracks')}${timbres ? tr(' · OPL2 banka ALBISND načtena', ' · OPL2 bank ALBISND loaded') : tr(' · bez DRIVERS/ALBISND (GM fallback)', ' · without DRIVERS/ALBISND (GM fallback)')}`;
    updateActiveCards();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  }
}

document.querySelector('#choose-directory')!.addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  const files = Array.from(picker.files ?? []);
  picker.value = '';
  if (files.length) void useSource(files, files[0].webkitRelativePath.split('/')[0]);
});

void knownDataFiles('../').then(known => {
  const files = known?.files;
  if (files?.length) void useSource(files, known?.from === 'browser' ? tr('Data uložená v prohlížeči', 'Data stored in browser') : tr('Data ze serveru', 'Server data'));
  else status.textContent = tr('Vyberte složku instalace Albionu (pro OPL2 vyberte celou složku hry včetně DRIVERS/).', 'Choose your Albion installation folder (for OPL2 FM, select the root folder including DRIVERS/).');
}).catch(() => { status.textContent = tr('Vyberte složku instalace Albionu.', 'Choose your Albion installation folder.'); });
