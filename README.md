# Albion Web

**English** | [Čeština](README.cs.md)

A browser-based TypeScript & WebGL 2 (Three.js) port of Blue Byte's 1995 sci-fi/fantasy RPG **Albion**. It loads maps, graphics, sound effects, music, dialogues, and scripts directly from your own English or Czech DOS installation of Albion (`XLDLIBS` / `DRIVERS`).

---

## Highlights

- **Full campaign engine (v1.38 fidelity):** 2D top-down exploration, 3D first-person raycasted/textured dungeons with original palette shade tables, day/night & palette cycling, NPC schedules/chasing/sounds, event interpreter, dialogues, merchants, trainers, healers, locks, traps, and tactical turn-based combat — verified end-to-end against `MAIN.EXE` v1.38 and original game scripts.
- **HD Mode & AI Portrait Remasters:**
  - Generate a full 4× HD texture pack (`hd/`) from your game files using `node tools/export-hd.mjs` (xBR / Hybrid 62/38 upscaling, or ESRGAN + waifu2x via `tools/ai/albion_hires.py`).
  - Includes **24 hand-curated AI-remastered portraits** (`hd/portraits/` — all 9 playable party members + 15 key story NPCs), with a live **HD portrait style** switcher (*AI Remaster* / *Hybrid 62/38* / *Original pixel art*).
  - Optional HD 3D automap with zoom and custom right-click notes.
- **Built-in OPL2 / AdLib FM Music & Jukebox:** Plays original `SONGS*.XLD` + `WAVELIB*.XLD` directly in the browser using an OPL2 FM synthesizer (`DRIVERS/ALBISND.OPL`) with optional Sound Blaster 16 filter, WAV export (`/public/jukebox.html`), or custom MP3 tracks in `music/`.
- **Modern Quality of Life (all optional):**
  - Quick Save (`F6`), Quick Load (`F7`), Auto-Save, JSON save backup, and **bidirectional DOS save import & export** (`SAVES/SAVE.0xx`, v1.38).
  - Optional 3D Mouse-Look (Pointer Lock), combat shortcuts (`R` repeat orders, auto-round, 4× turbo), Gamepad API, touch controls, and PWA offline support.
  - Built-in **English / Czech** interface (auto-detected from browser language, switchable in-game or via `?lang=en` / `?lang=cs`).
- **Companion Browser Tools (`public/`):** XLD archive inspector, interactive 2D/3D map browser with event viewer, story walkthrough, monster/item/spell catalogs, and OPL2 Jukebox.

---

## Game Data & Copyright

This repository contains the port engine, tools, documentation, and editable JSON rule/text definitions under the [MIT License](LICENSE).

**Albion** and all original binary assets (graphics, maps, sound effects, music, videos, fonts) belong to their respective copyright holders (Blue Byte / Ubisoft) and are **not included** in this repository. You need your own legal copy of Albion (e.g., from [GOG.com](https://www.gog.com/en/game/albion)).

Ignored local folders (`.gitignore`):

| Folder | Contents | How to obtain |
| --- | --- | --- |
| `game-en/` | English Albion installation (`XLDLIBS`, `DRIVERS`) | Your own English copy (e.g., GOG) |
| `original-game-czech-language/` | Czech Albion installation (`XLDLIBS`, `DRIVERS`) | Your own Czech copy |
| `hd/*` (except `hd/portraits/`) | Generated HD texture atlas pack | `node tools/export-hd.mjs` |
| `videos/` | Optional `intro.mp4`, `ending.mp4`, `credits.mp4` | `npm run convert-videos` (needs `ffmpeg` + `VIDEO/*.SMK`) |
| `music/` | Optional pre-recorded `<id>.mp3` tracks | Optional override over built-in OPL2 FM synth |
| `fonts/` | Optional browser TTF fonts (`albion-dos.ttf`, `albion-dos-mono.ttf`) | `python3 tools/build-inventory-font.py` |
| `tests/fixtures/dos-saves/` | Real DOS `SAVE.0xx` files for import test | Your own `SAVES/` |

---

## Quick Start

Requires **Node.js 20.19+ or 22.12+** and a browser with **WebGL 2**.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite (usually `http://127.0.0.1:5173/`).

### Loading Your Game Files

1. **In the browser (easiest — works on GitHub Pages, static builds, and dev):**
   **Drag & drop** your Albion game folder or a `.zip` archive onto the title screen (or click **Choose game folder** / **Choose .zip archive**). Both full installations (`XLDLIBS` + `DRIVERS/ALBISND.OPL`) and flat `XLDLIBS` folders/ZIPs are supported. Files (~89 MB) stay locally in IndexedDB and are never uploaded.
2. **Automatically during development (`npm run dev`):**
   - Put the English installation in `game-en/` (or pass `ALBION_DATA_EN=/path/to/albion npm run dev`).
   - Put the Czech installation in `original-game-czech-language/` (or pass `ALBION_DATA=/path/to/albion npm run dev`).

### Production Build & GitHub Pages

```sh
npm run build
npx vite preview
```

The output in `dist/` is completely static (including the bundled 24 AI portraits in `dist/hd/portraits/`) and includes a GitHub Actions workflow ([`.github/workflows/pages.yml`](.github/workflows/pages.yml)) for automatic **GitHub Pages** deployment (enable *Settings → Pages → Source: GitHub Actions*). Optional folders (`hd/` texture atlas, `videos/`, `music/`, `fonts/`) go next to `dist/index.html`.

An administrator must enable Pages and select GitHub Actions as the source before deployment; otherwise the build succeeds but the deploy job reports that the Pages site was not found. The workflow token cannot enable Pages automatically.

For a **private** self-hosted server where players don't need to pick a folder, you can place `XLDLIBS` (and `DRIVERS/ALBISND.OPL`) into `dist/game-data-en/` (English) or `dist/game-data/` (Czech) and generate a manifest:

```sh
node tools/data-manifest.mjs dist/game-data-en
```

*(Because original game files are copyrighted, never host `game-data*` publicly.)*

---

## Controls & Shortcuts

| Input | Action |
| --- | --- |
| `W` / `A` / `S` / `D` or Arrows | Move / turn (`Q`/`E` sidestep in 3D, hold `Shift` to run) |
| Mouse click / Right-click | Interact / context action menu (`F` examine, `R` use, `T` talk, `U` use item) |
| Middle-click | Toggle 3D Mouse-Look (Pointer Lock) |
| `Tab` | 3D Automap (scroll / `+`/`-` zoom, right-click to add notes) |
| `I` / `J` / `Esc` | Inventory (`1`–`3` tabs) / Journal / Main Menu |
| `F6` / `F7` | Quick Save / Quick Load |
| Combat: `R` / Space | Repeat last round's orders / start round |
| `Ctrl+Shift+D` | Debug / Cheat console |

---

## HD Textures & AI Portraits

Generate the 4× HD texture pack from your own installation:

```sh
node tools/export-hd.mjs [--scale 2|3|4] [--format webp|png] [--quality 1-100] path/to/XLDLIBS
```

- Uses **xBR** for environments/UI, **nearest + xBR silhouette** for crisp sprites/monsters (`--nearest`), and **Hybrid 62/38** for items and portraits (preserving crisp facial features without smearing).
- The repository already includes **24 AI-remastered portraits** in `hd/portraits/` (all 9 party members + 15 major NPCs). To remaster additional NPC portraits with your own Gemini API key:
  ```sh
  GEMINI_API_KEY=... node tools/ai/remaster-portraits.mjs --data path/to/XLDLIBS
  ```
- Optional ESRGAN + waifu2x pipeline (`AlbionHiRes` style): see `tools/ai/albion_hires.py` and [README.cs.md](README.cs.md#zvětšení-umělou-inteligencí).
- Enable HD mode in **Port Settings → HD textures** or via `?hd=1`.

---

## Companion Pages & Tools

Available on the same dev/preview server:

- `/public/jukebox.html` — OPL2/AdLib FM & WAVELIB music player with `.wav` export
- `/public/maps.html` — 2D/3D map viewer with event/NPC overlays, PNG export, and practice combat
- `/public/xld.html` — XLD archive inspector with image/hex preview and PNG export
- `/public/monsters.html`, `/public/items.html`, `/public/spells.html` — Game data catalogs
- `/public/story.html` — Campaign chapter walkthrough & map links

Convert original Smacker videos (`VIDEO/*.SMK`) to MP4 (requires `ffmpeg`):

```sh
npm run convert-videos -- path/to/VIDEO
```

---

## Tests

```sh
npm test
```

Tests that read original game data or DOS saves are skipped automatically if those folders are not present locally.

---

## Documentation

Detailed specifications and campaign notes (currently in Czech):

- [README.cs.md](README.cs.md) — Full Czech README (HD pipeline, walkthroughs, edition fingerprints)
- [docs/ALBION-CHOVANI-HRY.md](docs/ALBION-CHOVANI-HRY.md) — Game behavior specification
- [docs/ALBION-POKRYTI-KAMPANE.md](docs/ALBION-POKRYTI-KAMPANE.md) — Campaign coverage by chapter
- [docs/ALBION-PORT-ANALYZA.md](docs/ALBION-PORT-ANALYZA.md) — Binary formats & original engine analysis
- [game-settings/README.md](game-settings/README.md) & [game-texts/README.md](game-texts/README.md) — Rule/difficulty overrides & text exports

---

## Sources, Repositories & Credits

This port was built using the following original references, community repositories, algorithms, and tools:

### Original Game & Reverse-Engineering References
- **Blue Byte Software / Ubisoft — Albion (1995)** ([GOG.com](https://www.gog.com/en/game/albion)) — original MS-DOS game, binary assets (`XLDLIBS`, `DRIVERS`, `VIDEO`, `MAIN.EXE` v1.38), and the Czech/English editions.
- **[jhorneman/albion](https://github.com/jhorneman/albion)** — historical MS-DOS C source code snapshots (`051195`, `121095`, `221195`) and `3DM.LIB` published by Jurie Horneman; primary reference for game rules, 2D/3D movement, event/dialogue/combat logic, and `FONT.C` glyph widths.
- **[csinkers/ualbion](https://github.com/csinkers/ualbion)** — open-source C# reimplementation of Albion; referenced for binary asset formats (`XLD`, `MAPDATA`, `LABDATA`, `PALETTE`, sprites, string tables), `alb_assets.json` asset mappings, and version profiles.
- **[Albion Walkthrough / FAQ (GameFAQs)](https://gamefaqs.gamespot.com/pc/196575-albion/faqs/1697)** — period campaign walkthrough used as a progression reference for [docs/ALBION-POKRYTI-KAMPANE.md](docs/ALBION-POKRYTI-KAMPANE.md).

### HD Upscaling, Pixel Art & AI Pipeline
- **[IS4Code/AlbionHiRes](https://github.com/IS4Code/AlbionHiRes)** — methodology and workflow for contextual 2D tile upscaling, ESRGAN (`deviantPixelHD_250000.pth`) + waifu2x denoising + original-color restoration (`tools/ai/albion_hires.py`).
- **[nagadomi/nunif](https://github.com/nagadomi/nunif)** — PyTorch implementation of **waifu2x** (`CUnet art`) used for denoising in `tools/ai/setup.sh` and `tools/ai/albion_hires.py`.
- **[chaiNNer-org/spandrel](https://github.com/chaiNNer-org/spandrel)** & **[OpenModelDB](https://openmodeldb.info/)** (default ESRGAN model `deviantPixelHD_250000.pth`, non-commercial license) — PyTorch super-resolution model loading in `tools/ai/albion_hires.py`.
- **Hyllian's xBR / 2xBR** & **[joseprio/xBRjs](https://github.com/joseprio/xBRjs)** (`xbr-js`) — offline HD pack upscaling (`tools/export-hd.mjs`) and the real-time WebGL 2 2xBR shader (`src/upscale-gl.ts`).
- **Google Gemini Image API (`gemini-2.5-flash-image`)** — optional portrait remastering tool (`tools/ai/remaster-portraits.mjs`) used to create the 24 bundled AI portraits in `hd/portraits/`.

### Audio, Video & Toolchain
- **Miles Sound System (AIL) XMI & Yamaha OPL2 (YM3812) / AdLib FM** — format and hardware specifications referenced for the built-in browser XMI sequencer, `ALBISND.OPL` timbre loader, `WAVELIB0.XLD` sample playback, and OPL2 FM synthesizer (`src/xmi-player.ts`, `src/audio.ts`).
- **[Three.js](https://threejs.org/)** (`three`) — WebGL 2 3D dungeon renderer (`src/scene.ts`).
- **[Vite](https://vite.dev/)** & **[TypeScript](https://www.typescriptlang.org/)** — build system and type checking.
- **[sharp](https://sharp.pixelplumbing.com/)** & **[lukeapage/pngjs](https://github.com/lukeapage/pngjs)** — WebP/PNG HD texture atlas generation (`tools/export-hd.mjs`, `tools/import-hd.mjs`).
- **[FFmpeg](https://ffmpeg.org/)** — optional Smacker (`VIDEO/*.SMK`) to MP4 video conversion (`tools/convert-videos.mjs`).
- **[DOSBox](https://www.dosbox.com/)** — side-by-side reference testing and frame capture against original DOS `MAIN.EXE` (`tools/dosbox/`).

---

## License

Code, tools, and documentation are licensed under the [MIT License](LICENSE). Original Albion assets remain the property of their copyright holders.
