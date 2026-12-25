import * as THREE from 'three';
import { rgba } from './assets.ts';
import { paletteTexels, type HdImage, type HdPack } from './hd.ts';
import { INTERACTION_KEYS, MANIPULATE, type Interaction, type Spawn } from './events.ts';
import type { EventProgress, ViewPose } from './state.ts';
import { NpcClock, OBJECT_NPC, type MapNpc } from './npcs.ts';
import { animationTick, cyclePalette, engineShade, nextShadeFactor, wallShadeOffset } from './lighting.ts';
import { BLOCKS_WALKING, canStand, FIRST_WALL, isBlocked, visionClear, type Surface, type World3D } from './map.ts';
import { cycledShadeTable, cyclesThroughTable, SHADE_LEVELS, shadeTable, transparentTable } from './shade-table.ts';

type Corner = [number, number, number];
/** A surface with several frames: show() puts a frame on its material. */
type Animation = { frame: number; count: number; show(frame: number): void };

const UVS = [0, 0, 1, 0, 1, 1, 0, 1];
const RADIUS = 0.16;
// 3D_MAP.H Floor_3D.Flags, shared by floors and ceilings.
const FLOOR_NO_SHADING = 1 << 1;
// 3D_MAP.H Object_3D.Flags.
const OBJECT_NO_SHADING = 1 << 1;
const OBJECT_DISTORTION = 1 << 2;
const WALL_NO_SHADING = 1 << 1;
// 3DM Init_3DM_: half the view width at 208/512 of the depth (44.2°); the wide view keeps the port's old angle.
const DOS_HALF_WIDTH = 208 / 512;
const WIDE_VERTICAL_FOV = 61;
const DOS_WINDOW_HEIGHT = 192;
// HD pack (hd.ts hdColour): the upscaled colour times how the original pixel's palette colour changed against the
// palette the image was drawn with; for very dark base colours, which give no ratio, times how the palette's average
// (texel 256) changed. An unchanged palette thus shows the HD picture as it was made.
const HD_FRAGMENT = `#ifdef USE_MAP
  vec4 hdColour = texture2D( map, vMapUv );
  float hdIndex = floor( texture2D( hdIndexMap, vMapUv ).r * 255.0 + 0.5 );
  vec2 hdAt = vec2( ( hdIndex + 0.5 ) / 257.0, 0.5 ), hdAverage = vec2( 256.5 / 257.0, 0.5 );
  vec3 hdNow = texture2D( hdPalette, hdAt ).rgb;
  vec3 hdBase = texture2D( hdBasePalette, hdAt ).rgb;
  vec3 hdOverall = texture2D( hdPalette, hdAverage ).rgb / max( texture2D( hdBasePalette, hdAverage ).rgb, vec3( 0.004 ) );
  vec3 hdFactor = mix( hdOverall, hdNow / max( hdBase, vec3( 0.001 ) ), step( vec3( 0.03 ), hdBase ) );
  diffuseColor *= sRGBTransferEOTF( vec4( clamp( hdColour.rgb * hdFactor, 0.0, 1.0 ), hdColour.a ) );
#endif`;
// Original look: the colour index texture read through the shared palette texture, with alpha from map (for
// transparent cut-outs and pickTile), so day/night and colour cycling only update the 257 × 1 palette texture.
const INDEXED_FRAGMENT = `#ifdef USE_MAP
  float idxColour = floor( texture2D( shadeIndexMap, vMapUv ).r * 255.0 + 0.5 );
  vec3 idxNow = texture2D( hdPalette, vec2( ( idxColour + 0.5 ) / 257.0, 0.5 ) ).rgb;
  diffuseColor *= sRGBTransferEOTF( vec4( idxNow, texture2D( map, vMapUv ).a ) );
#endif`;
const LOOK_STEP = DOS_WINDOW_HEIGHT / 4;
// 3D_MOVE.C (MAIN.EXE 0x1dbf2..0x1e52d) driven by Update_duration (MAIN.EXE 0x757f0..0x75835):
// the PIT runs at 60 Hz (MAIN.EXE 0x109e1 / 0x89843), AND Update_display adds +1 tick every frame (`inc eax` at
// 0x7581a/0x7582a: Update_duration = (now - last) + 1), yielding ~120–130 effective ticks/s at 60–70 Hz VGA vsync
// (2× the naive 60 Hz timer rate).
// rotation: speed * ticks / 16384 * 2π rad/s (keyboard 40 -> 1.84 rad/s, mouse 60 -> 2.76 rad/s);
// movement: speed / (1 << (10 - Square_size_log2)) * (2^14 / 2^16) / Square_size = speed / 4096 squares/tick,
// independent of LABDATA.Square_size (keyboard 166 / 100 / 67 -> 4.86 / 2.93 / 1.96 squares/s; mouse 230 / 150 / 100).
const DOS_3D_TICKS_PER_SEC = 120;
const KEY_TURN = 40 * DOS_3D_TICKS_PER_SEC * 2 * Math.PI / 16384;
const KEY_FORWARD = 166 * DOS_3D_TICKS_PER_SEC / 4096;
const KEY_BACKWARD = 100 * DOS_3D_TICKS_PER_SEC / 4096;
const KEY_LATERAL = 67 * DOS_3D_TICKS_PER_SEC / 4096;
const MOUSE_TURN = 60 * DOS_3D_TICKS_PER_SEC * 2 * Math.PI / 16384;
const MOUSE_FORWARD = 230 * DOS_3D_TICKS_PER_SEC / 4096;
const MOUSE_LATERAL = 100 * DOS_3D_TICKS_PER_SEC / 4096;
const MOUSE_BACKWARD = 150 * DOS_3D_TICKS_PER_SEC / 4096;
const DOS_WINDOW_WIDTH = 360;
const CORNER_3D_SIZE = 20;
// 3D_MAP.C Left_3D_object: a corner turns 90° in FULLTURN_STEPS / 2 frames of ANGLE_STEPS / (2 · FULLTURN_STEPS).
const CORNER_TURN_STEP = Math.PI / 16;
// 3D_MOVE.C SHIFT_3D_SPEED_FACTOR: with SHIFT, keyboard movement and turning run at 250 %.
const SHIFT_SPEED_FACTOR = 2.5;
// 3D_MAP.H ROTATE_3D_SPEED: Turn_towards_NPC turns ANGLE_STEPS / 16 per drawn frame.
const ROTATE_3D_SPEED = Math.PI / 8;
const TURN_FRAME_MS = 50;
// lighting.ts shadeLevel per pixel: fogShade holds the index per square, Function_A and Function_B. Three.js applies the
// fog after the output colour space, so the colours here are the palette's own values, as in the DOS engine.
// 3D_PREP.C Calculate_shade_table: from level 1 the first shadeColours colours (192, in cities and the wilderness 256)
// darken, the others keep their colour. The original look takes the colour the shade table names for the texel's
// colour number at that level (the closest palette colour, colour 0 at level 63); the HD look blends towards the
// target colour, as the table does before it picks a palette colour.
const FOG_FRAGMENT = `#ifdef USE_FOG
  float shadeIndex = clamp(floor(fogShade.x * vFogDepth), 0.0, 1023.0);
  float level = shadeIndex < fogShade.y ? 0.0
    : fogShade.z > 0.0 ? min(floor((shadeIndex - fogShade.y) / fogShade.z), 63.0) : 63.0;
  level = min(max(level + vShadeOffset, 0.0), 63.0);
  float colourIndex = floor(texture2D(shadeIndexMap, vMapUv).r * 255.0 + 0.5);
  if (level >= 1.0 && colourIndex < shadeColours) {
#ifdef SHADE_TABLE
    float entry = floor(texture2D(shadeTable, vec2((colourIndex + 0.5) / 256.0, (level + 0.5) / ${SHADE_LEVELS}.0)).r * 255.0 + 0.5);
    gl_FragColor.rgb = texture2D(shadePalette, vec2((entry + 0.5) / 256.0, 0.5)).rgb;
#else
    gl_FragColor.rgb = level >= 63.0 ? shadeBlack : mix(gl_FragColor.rgb, fogColor, level / 64.0);
#endif
  }
#endif`;

// 3DM TMtransparent_ with 3D_PREP.C Calculate_shade_tables_for_transparent_walls: a see-through wall keeps its texture
// at nonzero texels (the wall material draws those) and at zero turns the colour already on screen into the entry of
// its shade table: the closest palette colour halfway to the wall's colour. The screen behind the panes comes as a
// copy; its colour is looked up in the palette to get the colour number the DOS screen holds.
const PANE_LAYER = 1;
const PANE_VERTEX = `varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const PANE_FRAGMENT = `uniform sampler2D map, behind, paneTable, shadePalette;
uniform vec3 paneColour;
varying vec2 vUv;
void main() {
  if (texture2D(map, vUv).a > 0.5) discard;
  vec3 colour = texelFetch(behind, ivec2(gl_FragCoord.xy), 0).rgb;
  float found = -1.0;
  for (int i = 0; i < 256; i++) {
    vec3 entry = texture2D(shadePalette, vec2((float(i) + 0.5) / 256.0, 0.5)).rgb;
    if (all(lessThan(abs(entry - colour), vec3(0.6 / 255.0)))) { found = float(i); break; }
  }
  if (found < 0.0) { gl_FragColor = vec4(mix(colour, paneColour, 0.5), 1.0); return; }
  float index = floor(texture2D(paneTable, vec2((found + 0.5) / 256.0, 0.5)).r * 255.0 + 0.5);
  gl_FragColor = vec4(texture2D(shadePalette, vec2((index + 0.5) / 256.0, 0.5)).rgb, 1.0);
}`;

// 3DM Init_3DM_: half the window height lies at 112/(2 · 251) of the depth over 96 rows of the 192-row window.
const DOS_ROW = 112 / (2 * 251) / 96;
// 3DM DrawBackgroundPicture: sky colour, panorama rows 1:1 from the horizon up by its offset, floor colour below.
const BACKGROUND_VERTEX = `varying vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const BACKGROUND_FRAGMENT = `uniform sampler2D hdMap, hdIndexMap, hdPalette, hdBasePalette;
uniform bool hd;
uniform vec2 size;
uniform float repeats, offset, yaw, pitch, tanH, tanV, phase, dosRow, horizon;
uniform vec3 skyColor, floorColor;
varying vec2 vNdc;
void main() {
  float row = (-tan(pitch) / tanV - horizon / 96.0 - vNdc.y) * tanV / dosRow + offset;
  if (size.x == 0.0 || row < 0.0 || row >= size.y) { gl_FragColor = vec4(row < offset ? skyColor : floorColor, 1.0); return; }
  float turn = (atan(vNdc.x * tanH) + phase - yaw) / 6.283185307;
  float column = mod(floor(turn * repeats * size.x), size.x);
  vec2 at = (vec2(column, floor(row)) + 0.5) / size;
  float index = floor(texture2D(hdIndexMap, at).r * 255.0 + 0.5);
  vec2 entry = vec2((index + 0.5) / 257.0, 0.5);
  vec3 now = texture2D(hdPalette, entry).rgb;
  if (!hd) { gl_FragColor = vec4(now, 1.0); return; }
  // HD pack: the upscaled panorama read smoothly, recoloured like the surfaces (HD_FRAGMENT).
  vec3 upscaled = texture2D(hdMap, vec2(fract(turn * repeats), row / size.y)).rgb;
  vec2 average = vec2(256.5 / 257.0, 0.5);
  vec3 base = texture2D(hdBasePalette, entry).rgb;
  vec3 overall = texture2D(hdPalette, average).rgb / max(texture2D(hdBasePalette, average).rgb, vec3(0.004));
  gl_FragColor = vec4(clamp(upscaled * mix(overall, now / max(base, vec3(0.001)), step(vec3(0.03), base)), 0.0, 1.0), 1.0);
}`;

/** Colour numbers (or other bytes) as a texture read with nearest sampling; images are flipped like the surfaces. */
function byteTexture(data: Uint8Array, width: number, height: number, flipY = false) {
  const texture = new THREE.DataTexture(data, width, height, THREE.RedFormat);
  texture.flipY = flipY;
  texture.unpackAlignment = 1;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

/** A palette as a 257 × 1 texture for the HD shader: its colours and their average (hd.ts paletteTexels). */
function paletteTexture(palette: Uint8Array) {
  const texture = new THREE.DataTexture(paletteTexels(palette), 257, 1);
  texture.needsUpdate = true;
  return texture;
}

export class MapScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(WIDE_VERTICAL_FOV, 1, 0.04);
  private wideView = false;
  private mouseLook = false;
  // Debug full light: see across the whole map instead of the labyrinth's view depth.
  private farView = false;
  /** The port's longer view: the whole map is drawn and the original distance shading fades it out, instead of the
   *  labyrinth's view depth cutting it off (outdoors that edge lies where the shading is only half done). */
  private longView = false;
  private resizeObserver: ResizeObserver;
  private resizeFrame = 0;
  private animationFrame = 0;
  private group = new THREE.Group();
  private animations: Animation[] = [];
  // Colour cycling (COLOURS.C): the current step; every surface reads the shared palette texture on the GPU.
  private cycleStep = 0;
  /** HD pack (hd.ts) for the surfaces it has, with the palette in force for all surfaces and the textures it made. */
  private hd?: HdPack;
  private hdPalette = new THREE.DataTexture(new Uint8Array(257 * 4), 257, 1);
  private hdBasePalettes = new Map<Uint8Array, THREE.DataTexture>();
  private hdTextures = new Set<THREE.Texture>();
  // Cached HD CanvasTextures kept across same-map refresh() (e.g. EVERY_HOUR door edits) to avoid GPU re-uploads.
  private hdCanvasTextures = new Map<HTMLCanvasElement, THREE.CanvasTexture>();
  private hdCanvasSet = new Set<THREE.Texture>();
  private hdCanvasMapId?: number;
  private panes: { tintIndex: number; material: THREE.Material; table?: THREE.DataTexture }[] = [];
  private sprites: THREE.Mesh[] = [];
  private mapObjects = new Map<number, THREE.Mesh>();
  private obstacles: { tileX: number; tileZ: number; x: number; z: number; halfWidth: number }[] = [];
  private noclip = false;
  private materials = new Set<THREE.Material>();
  private geometries = new Set<THREE.BufferGeometry>();
  private world?: World3D;
  private npcs: NpcClock;
  private npcGroups: { npc: MapNpc; group: THREE.Group }[] = [];
  private spawn?: Spawn;
  // Light (lighting.ts): the palette the light leaves, the shade factor moving to its target, the fog colour.
  private palette?: Uint8Array;
  private shade?: { current: number; target: number; at: number };
  private fogColor?: THREE.Color;
  private fogShade = { value: new THREE.Vector3(0, 1024, 1) };
  // 3D_PREP.C Make_all_shade_tables (shade-table.ts): the colour each colour number turns into at each shade level, the
  // palette those numbers name, how many colours shade and colour 0; shared by every shaded material.
  private shadeTarget?: number[];
  private shadeSource?: { palette: Uint8Array; key: string; table: Uint8Array };
  private shadeCache: { palette: Uint8Array; key: string; table: Uint8Array }[] = [];
  private usesShadeTable = false;
  // The screen behind the see-through walls (PANE_FRAGMENT), copied each frame while the original look shows them.
  private behindPanes = { value: new THREE.FramebufferTexture(1, 1) };
  private exactPanes = false;
  private readonly bufferSize = new THREE.Vector2();
  private shadeUniforms = {
    shadeTable: { value: byteTexture(new Uint8Array(256 * SHADE_LEVELS), 256, SHADE_LEVELS) },
    shadePalette: { value: new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1) },
    shadeColours: { value: 192 },
    shadeBlack: { value: new THREE.Vector3() },
  };
  private backdrop?: THREE.ShaderMaterial;
  private paused = false;
  private menuOpen = false;
  private keys = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private horizonY = 0;
  private lastTime = 0;
  private lastPose = '';
  // NPCS.C Turn_towards_NPC: the camera angle being turned to and when the last turning frame was drawn.
  private turning?: { yaw: number; at: number; done: () => void; step?: number; by?: number };
  private pointer?: number;
  // 3D_MOVE.C Move_mouse_M3: where the mouse is over the 3D window (DOS pixels of the 360 × 192 window).
  private mouse?: { x: number; y: number };
  private cornerSymbol?: HTMLCanvasElement;
  /** 3D_MOVE.C Mice_3D: the cursors for the twelve zones and outside the window (index 12). */
  cursors?: string[];
  /** 3D_MAP.C Select_M3: the pointer while a square is chosen with the right button (action or none), over the zones'. */
  private selectionCursor?: string;

  setSelectionCursor(cursor?: string) {
    this.selectionCursor = cursor;
    this.canvas.style.cursor = cursor ?? '';
  }
  /** GRAPHICS.C Left_90, Look_up, Right_90, Left_180, Look_down and Right_180 symbols for the corners 0–5. */
  cornerSymbols?: HTMLCanvasElement[];
  // 3D_MOVE.C: SHIFT makes keyboard movement and turning faster (SHIFT_3D_SPEED_FACTOR, 250 %).
  private fast = false;
  private readonly keyboardKeys = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  ]);

  constructor(
    private canvas: HTMLCanvasElement,
    private onPose: (x: number, z: number, yaw: number) => void,
    private onStep: (position: Spawn) => void,
    private onInteract: (position: Spawn, interaction: Interaction) => void,
    progress: () => EventProgress,
    private onNpcStep: (position: Spawn, slot: number) => boolean,
    private onMonsterContact: (npc: MapNpc) => boolean,
    private onSpecialItems: (palette: Uint8Array, yaw: number, watching: boolean, time: number) => void,
  ) {
    this.npcs = new NpcClock(progress);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.scene.add(this.group);
    this.camera.rotation.order = 'YXZ';
    this.resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = requestAnimationFrame(this.resize);
    });
    this.resizeObserver.observe(canvas);
    canvas.addEventListener('keydown', this.keydown);
    window.addEventListener('keyup', this.keyup);
    canvas.addEventListener('blur', this.clearInput);
    window.addEventListener('blur', this.clearInput);
    canvas.addEventListener('pointerdown', this.pointerDown);
    canvas.addEventListener('pointermove', this.pointerMove);
    canvas.addEventListener('lostpointercapture', this.pointerUp);
    canvas.addEventListener('pointerup', this.pointerUp);
    canvas.addEventListener('pointerleave', this.pointerLeave);
    this.animationFrame = requestAnimationFrame(this.tick);
  }

  show(world: World3D, spawn?: Spawn) {
    this.npcs.reset();
    // NPC coordinates name the tile by round(x); the camera's world x of tile t spans [t - 1, t).
    const party = () => ({ x: this.camera.position.x + 0.5, y: this.camera.position.z + 0.5 });
    this.npcs.motion3D = {
      squareSize: world.lab.squareSize,
      canStand: (x, y, travelMode) => canStand(this.world ?? world, x - 0.5, y - 0.5, RADIUS, travelMode),
      sees: (x, y) => {
        const at = this.tilePosition();
        return visionClear(this.world ?? world, x, y, at.x, at.y);
      },
      party,
    };
    this.spawn = spawn;
    this.horizonY = world.lab.horizon;
    this.palette = undefined;
    this.shade = undefined;
    this.fogColor = undefined;
    this.shadeTarget = undefined;
    this.refresh(world, false);
    this.reset();
  }

  /** Blend_map_palette and Update_shade_factor: the map's palette and how far the party sees in this light. */
  setLight(palette: Uint8Array, shadeTarget: number, color: number) {
    const world = this.world;
    if (!world) return;
    this.shade = this.shade ? { ...this.shade, target: shadeTarget } : { current: shadeTarget, target: shadeTarget, at: 0 };
    this.fogColor = new THREE.Color(color);
    this.shadeTarget = [color >> 16 & 255, color >> 8 & 255, color & 255];
    const current = this.palette ?? world.palette;
    if (current.length !== palette.length || current.some((value, i) => value !== palette[i])) {
      this.palette = palette;
      this.applyPalette();
    } else this.updateShadeTable();
    this.applyFog();
  }

  /** Recolour every 3D surface, panorama, sky/floor, translucent pane and shade table without rebuilding the scene. */
  private applyPalette() {
    const world = this.world;
    if (!world) return;
    const palette = this.palette ?? world.palette;
    const shown = cyclePalette(palette, world.map.paletteId, this.cycleStep);
    this.updateHdPalette(shown);
    this.updateBackdropColours(shown);
    for (const pane of this.panes) {
      const tint = pane.tintIndex * 3;
      if (pane.material instanceof THREE.ShaderMaterial && pane.table) {
        (pane.table.image.data as Uint8Array).set(transparentTable(palette, world.map.paletteId, pane.tintIndex));
        pane.table.needsUpdate = true;
        (pane.material.uniforms.paneColour.value as THREE.Vector3).set(
          palette[tint] / 255, palette[tint + 1] / 255, palette[tint + 2] / 255);
      } else if (pane.material instanceof THREE.MeshBasicMaterial) {
        pane.material.color.setRGB(
          palette[tint] / 255, palette[tint + 1] / 255, palette[tint + 2] / 255, THREE.SRGBColorSpace);
      }
    }
    this.updateShadeTable();
  }

  private updateBackdropColours(shown: Uint8Array) {
    if (!this.backdrop || !this.world) return;
    const { skyColor, floorColor } = this.world.lab;
    const set = (uniform: THREE.Color, index: number) => uniform.setRGB(
      shown[index * 3] / 255, shown[index * 3 + 1] / 255, shown[index * 3 + 2] / 255, THREE.NoColorSpace);
    set(this.backdrop.uniforms.skyColor.value as THREE.Color, skyColor);
    set(this.backdrop.uniforms.floorColor.value as THREE.Color, floorColor);
  }

  /** Make_all_shade_tables for the palette in force and the target colour (MAP.C Blend_map_palette: the labyrinth's,
   *  black while a changing light is below night), skipped when every surface uses HD linear fog and cached across
   *  day/night steps otherwise. */
  private updateShadeTable() {
    const world = this.world;
    if (!world) return;
    const palette = this.palette ?? world.palette;
    const target = this.shadeTarget ?? world.lab.target.map(value => Math.min(255, value));
    const mapType = (world.map.flags & 0x0c) >> 2;
    // 3D_PREP.C: cities and the wilderness shade all 256 colours, other maps the 192 of the map palette.
    const shaded = mapType === 0 || mapType === 2 ? 256 : 192;
    this.shadeUniforms.shadeColours.value = shaded;
    this.shadeUniforms.shadeBlack.value.set(palette[0] / 255, palette[1] / 255, palette[2] / 255);
    if (!this.usesShadeTable) return;
    const key = `${world.map.paletteId}:${target.join(',')}:${shaded}`;
    const samePalette = (a: Uint8Array, b: Uint8Array) =>
      a.length === b.length && a.every((value, i) => value === b[i]);
    const source = this.shadeSource;
    if (!source || source.key !== key || !samePalette(source.palette, palette)) {
      let cached = this.shadeCache.find(entry => entry.key === key && samePalette(entry.palette, palette));
      if (!cached) {
        cached = { palette: palette.slice(), key, table: shadeTable(palette, world.map.paletteId, target, shaded) };
        this.shadeCache.push(cached);
        if (this.shadeCache.length > 24) this.shadeCache.shift();
      }
      this.shadeSource = cached;
    }
    this.showShadeTable();
  }

  /** COLOURS.C Cycle_colours in 3D: some palettes move the shade table's entries (Colour_cycle_forward_3D), the others
   *  the palette the entries name. */
  private showShadeTable() {
    const world = this.world, source = this.shadeSource;
    if (!world || !source) return;
    const id = world.map.paletteId;
    const table = this.shadeUniforms.shadeTable.value, colours = this.shadeUniforms.shadePalette.value;
    (table.image.data as Uint8Array).set(cycledShadeTable(source.table, id, this.cycleStep));
    table.needsUpdate = true;
    const named = cyclesThroughTable(id) ? source.palette : cyclePalette(source.palette, id, this.cycleStep);
    const texels = colours.image.data as Uint8Array;
    for (let i = 0; i < 256; i++) texels.set([named[i * 3] ?? 0, named[i * 3 + 1] ?? 0, named[i * 3 + 2] ?? 0, 255], i * 4);
    colours.needsUpdate = true;
  }

  /** Skip the gradual Update_shade_factor change, e.g. when the debug full light is switched. */
  snapShade() {
    if (!this.shade) return;
    this.shade = { ...this.shade, current: this.shade.target };
    this.applyFog();
  }

  /** The 3D engine darkens with distance by the shade factor (lighting.ts shadeLevel). */
  private applyFog() {
    const fog = this.scene.fog;
    if (!this.shade || !this.world || !(fog instanceof THREE.FogExp2)) return;
    const { squareSize, shadeStart, shadeStep } = this.world.lab;
    this.fogShade.value.set(engineShade(this.shade.current) * squareSize / 1024, shadeStart, shadeStep);
    if (this.fogColor) {
      fog.color.copy(this.fogColor);
    }
  }

  refresh(world: World3D, keepPose = true) {
    if (this.hdCanvasMapId !== world.map.id) {
      this.clearHdCanvasCache();
      this.hdCanvasMapId = world.map.id;
    }
    this.releaseMap();
    this.world = world;
    const { lab, map } = world;
    const height = lab.wallHeight / lab.squareSize;
    // 3D_MAP.C sets the 3DM flag for CITY_MAP (0) and WILDERNESS_MAP (2).
    const mapType = (map.flags & 0x0c) >> 2;
    const usesTileCeilingHeight = mapType === 0 || mapType === 2;
    this.camera.far = this.viewDistance(world);
    this.scene.fog = new THREE.FogExp2(0x000000, 0);
    this.applyFog();
    this.resize();

    const palette = this.palette ?? world.palette;
    this.updateHdPalette(cyclePalette(palette, map.paletteId, this.cycleStep));
    this.addBackdrop(world, palette);
    const floors = this.makeMaterials(world.floors, palette,
      id => Boolean(lab.floors[id - 1].flags & FLOOR_NO_SHADING));
    const walls = this.makeMaterials(world.walls, palette,
      id => Boolean(lab.walls[id - FIRST_WALL].flags & WALL_NO_SHADING));
    const panes = new Map<number, THREE.Material>();
    // The original look reproduces the shade table exactly; the HD look, whose colours are no palette colours, blends.
    const exactPanes = !this.hd;
    for (const [id, surface] of world.walls) {
      if (!surface.translucent) continue;
      const tintIndex = lab.walls[id - FIRST_WALL].transparentIndex;
      const tint = tintIndex * 3;
      if (exactPanes) {
        const table = byteTexture(transparentTable(palette, map.paletteId, tintIndex), 256, 1);
        this.hdTextures.add(table);
        const material = new THREE.ShaderMaterial({
          uniforms: {
            map: { value: walls.get(id)!.map }, behind: this.behindPanes, paneTable: { value: table },
            shadePalette: this.shadeUniforms.shadePalette,
            paneColour: { value: new THREE.Vector3(palette[tint] / 255, palette[tint + 1] / 255, palette[tint + 2] / 255) },
          },
          vertexShader: PANE_VERTEX, fragmentShader: PANE_FRAGMENT,
          transparent: true, depthWrite: false, blending: THREE.NoBlending,
        });
        panes.set(id, material);
        this.panes.push({ tintIndex, material, table });
        this.materials.add(material);
        continue;
      }
      const color = new THREE.Color().setRGB(
        palette[tint] / 255, palette[tint + 1] / 255, palette[tint + 2] / 255, THREE.SRGBColorSpace);
      const material = new THREE.MeshBasicMaterial({
        map: walls.get(id)!.map,
        color,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        fog: false,
      });
      // TMtransparent draws the shaded texture at nonzero texels and tints the background at zero; the HD look blends
      // halfway in the palette's values without picking a palette colour.
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
          'if (texture2D(map, vMapUv).a > 0.5) discard;');
      };
      panes.set(id, material);
      this.panes.push({ tintIndex, material });
      this.materials.add(material);
    }
    this.exactPanes = exactPanes && panes.size > 0;
    if (this.exactPanes) this.usesShadeTable = true;
    const objects = this.makeMaterials(world.objects, palette,
      id => Boolean(lab.objects[id - 1].flags & OBJECT_NO_SHADING));
    this.updateShadeTable();
    const batches = new Map<THREE.Material, { positions: number[]; uv: number[]; shades: number[]; indices: number[]; cells: number[] }>();
    const quad = (material: THREE.Material, cell: number, a: Corner, b: Corner, c: Corner, d: Corner, shade = 0) => {
      let batch = batches.get(material);
      if (!batch) {
        batch = { positions: [], uv: [], shades: [], indices: [], cells: [] };
        batches.set(material, batch);
      }
      const first = batch.positions.length / 3;
      batch.positions.push(...a, ...b, ...c, ...d);
      batch.shades.push(shade, shade, shade, shade);
      batch.uv.push(...UVS);
      batch.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
      batch.cells.push(cell);
    };
    const wallFace = (id: number, material: THREE.Material, cell: number, a: Corner, b: Corner, c: Corner, d: Corner, shade: number) => {
      quad(material, cell, a, b, c, d, shade);
      const pane = panes.get(id);
      if (!pane) return;
      // Separate faces let the renderer sort overlapping panes by depth.
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...d], 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(UVS, 2));
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      this.geometries.add(geometry);
      const mesh = new THREE.Mesh(geometry, pane);
      mesh.userData.cell = cell;
      if (this.exactPanes) mesh.layers.set(PANE_LAYER);
      this.group.add(mesh);
    };

    // Wall sides facing north, west, south and east shade differently.
    const sides = [0, 1, 2, 3].map(side => wallShadeOffset(side, lab.shadeDeviation));
    const opaque = (x: number, z: number) => {
      if (x < 0 || z < 0 || x >= map.width || z >= map.height) return false;
      const contents = map.cells[(z * map.width + x) * 3];
      const wall = world.walls.get(contents);
      return wall !== undefined && wall.transparentIndex === undefined && !wall.translucent;
    };

    const spritePlane = new THREE.PlaneGeometry();
    this.geometries.add(spritePlane);
    // OBJECT_DISTORTION objects lie flat; the image top is the far edge on the floor, the near edge above the eye.
    const floorPlane = new THREE.PlaneGeometry().rotateX(-Math.PI / 2);
    const ceilingPlane = new THREE.PlaneGeometry().rotateX(Math.PI / 2);
    this.geometries.add(floorPlane);
    this.geometries.add(ceilingPlane);
    const eye = Math.min(165, lab.wallHeight / 2);
    // Some outdoor LABDATA groups store vertical offsets at twice the wall scale.
    const tallOffsets = lab.groups.some(group => group.some(part => part.y > lab.wallHeight * 1.5));
    const objectYScale = tallOffsets ? 0.5 : 1;
    const addObjects = (id: number, x: number, z: number, group: THREE.Group, stationary: boolean) => {
      for (const part of lab.groups[id - 1] ?? []) {
        const object = lab.objects[part.id - 1];
        const material = objects.get(part.id);
        if (!material || !object.worldWidth || !object.worldHeight) continue;
        const width = object.worldWidth / lab.squareSize;
        const spriteHeight = object.worldHeight / lab.squareSize;
        const flat = Boolean(object.flags & OBJECT_DISTORTION);
        const above = part.y * objectYScale > eye;
        const sprite = new THREE.Mesh(flat ? above ? ceilingPlane : floorPlane : spritePlane, material);
        sprite.scale.set(width, flat ? 1 : spriteHeight, flat ? width : 1);
        // A flat object sits just off its floor or ceiling, towards the eye.
        const lift = flat ? (above ? -0.002 : 0.002) : spriteHeight / 2;
        sprite.position.set(x + part.x / 512, part.y * objectYScale / lab.squareSize + lift, z + 1 - part.z / 512);
        if (stationary) sprite.userData.cell = z * map.width + x;
        group.add(sprite);
        this.sprites.push(sprite);
        if (stationary && object.flags & BLOCKS_WALKING) {
          // 3D_MOVE.C Check_3D_object_group_collision (MAIN.EXE 0x1ebb0..0x1f1b8): static group objects are tested only on
          // their own map tile, and part.x/part.z live in the 0..512 sub-tile space (on squareSize <= 256 maps like
          // map 122 / LABDATA 106, dividing worldWidth by squareSize inflated collision boxes 2x-4x and pinched corridors).
          const halfWidth = object.worldWidth / Math.max(512, lab.squareSize) / 2;
          this.obstacles.push({ tileX: x, tileZ: z, x: sprite.position.x, z: sprite.position.z, halfWidth });
        }
      }
    };

    for (let z = 0; z < map.height; z++) {
      for (let x = 0; x < map.width; x++) {
        const offset = (z * map.width + x) * 3;
        const contents = map.cells[offset];
        const floor = floors.get(map.cells[offset + 1]);
        const ceilingId = map.cells[offset + 2];
        const ceiling = floors.get(ceilingId);
        const right = x + 1;
        const far = z + 1;

        const cell = offset / 3;
        if (floor) quad(floor, cell, [x, 0, far], [right, 0, far], [right, 0, z], [x, 0, z]);
        if (ceiling) {
          const y = usesTileCeilingHeight ? lab.floors[ceilingId - 1].elevation / lab.squareSize : height;
          // 3DM m_DrawTile_ draws a city ceiling only when its height is above the viewer.
          if (y > eye / lab.squareSize) quad(ceiling, cell, [x, y, z], [right, y, z], [right, y, far], [x, y, far]);
        }

        const wall = walls.get(contents);
        if (wall) {
          if (!opaque(x, z - 1)) wallFace(contents, wall, cell, [right, 0, z], [x, 0, z], [x, height, z], [right, height, z], sides[0]);
          if (!opaque(x, z + 1)) wallFace(contents, wall, cell, [x, 0, far], [right, 0, far], [right, height, far], [x, height, far], sides[2]);
          if (!opaque(x - 1, z)) wallFace(contents, wall, cell, [x, 0, z], [x, 0, far], [x, height, far], [x, height, z], sides[1]);
          if (!opaque(x + 1, z)) wallFace(contents, wall, cell, [right, 0, far], [right, 0, z], [right, height, z], [right, height, far], sides[3]);
        }

        if (contents > 0 && contents < FIRST_WALL) {
          const first = this.sprites.length;
          addObjects(contents, x, z, this.group, true);
          if (this.sprites.length > first) this.mapObjects.set(offset / 3, this.sprites[first]);
        }
      }
    }

    for (const npc of map.npcs) {
      const group = new THREE.Group();
      addObjects(npc.graphic, 0, 0, group, false);
      if (!group.children.length) continue;
      this.group.add(group);
      this.npcGroups.push({ npc, group });
    }

    for (const [material, { positions, uv, shades, indices, cells }] of batches) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geometry.setAttribute('shadeOffset', new THREE.Float32BufferAttribute(shades, 1));
      geometry.setIndex(indices);
      this.geometries.add(geometry);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.cells = cells;
      this.group.add(mesh);
    }
    if (keepPose) this.nudgeOutOfCollision();
    this.lastPose = '';
  }

  reset() {
    if (!this.world) return;
    if (this.spawn) {
      this.setPosition(this.spawn.x - 0.5, this.spawn.y - 0.5, this.spawn.yaw);
      return;
    }
    const { map } = this.world;
    const directions = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    let bestScore = -Infinity;
    let startX = 0.5;
    let startZ = 0.5;
    let startYaw = 0;
    for (let z = 0; z < map.height; z++) {
      for (let x = 0; x < map.width; x++) {
        if (map.cells[(z * map.width + x) * 3] >= FIRST_WALL || !this.canMove(x + 0.5, z + 0.5)) continue;
        for (const [dx, dz] of directions) {
          let distance = 0;
          while (distance < 6 && this.canMove(x + 0.5 + dx * (distance + 1), z + 0.5 + dz * (distance + 1))) {
            distance++;
          }
          const score = distance * 2 - Math.hypot(x - map.width / 2, z - map.height / 2) * 0.25;
          if (score <= bestScore) continue;
          bestScore = score;
          startX = x + 0.5;
          startZ = z + 0.5;
          startYaw = Math.atan2(-dx, -dz);
        }
      }
    }
    this.setPosition(startX, startZ, startYaw);
  }

  getPose(): ViewPose {
    return { x: this.camera.position.x, z: this.camera.position.z, yaw: this.yaw, pitch: this.pitch, horizonY: this.horizonY };
  }

  /** Identify the same surface the player sees, including masked wall texels and billboard sprites. */
  pickTile(clientX: number, clientY: number) {
    const world = this.world;
    const rect = this.canvas.getBoundingClientRect();
    if (!world || !rect.width || !rect.height) return;
    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    ray.layers.enableAll();
    ray.far = this.camera.far;
    ray.setFromCamera(new THREE.Vector2(
      (clientX - rect.left) * 2 / rect.width - 1, 1 - (clientY - rect.top) * 2 / rect.height,
    ), this.camera);
    for (const hit of ray.intersectObject(this.group)) {
      if (!(hit.object instanceof THREE.Mesh) || !hit.object.visible || !hit.object.parent?.visible) continue;
      const material = hit.object.material;
      if (material instanceof THREE.MeshBasicMaterial && material.alphaTest && material.map instanceof THREE.DataTexture && hit.uv) {
        const { data, width, height } = material.map.image;
        const x = Math.max(0, Math.min(width - 1, Math.floor(hit.uv.x * width)));
        const y = Math.max(0, Math.min(height - 1, Math.floor((1 - hit.uv.y) * height)));
        if (data && data[(y * width + x) * 4 + 3] < 128) continue;
      }
      const cell: number | undefined = hit.object.userData.cell ?? hit.object.userData.cells?.[Math.floor((hit.faceIndex ?? 0) / 2)];
      const npc = this.npcGroups.find(({ group }) => group === hit.object.parent)?.npc;
      const position = npc && this.npcs.position(world.map.id, npc);
      if (position) return { x: Math.round(position.x), y: Math.round(position.y), distance: hit.distance };
      if (cell !== undefined) return { x: cell % world.map.width + 1, y: Math.floor(cell / world.map.width) + 1, distance: hit.distance };
    }
  }

  pickupPoint(x: number, y: number, slot?: number) {
    const world = this.world;
    if (!world) return;
    const point = new THREE.Vector3(x - .5, .15, y - .5);
    const group = this.npcGroups.find(entry => entry.npc.slot === slot)?.group;
    const sprite = (group?.visible ? group.children[0] : undefined) ?? this.mapObjects.get((y - 1) * world.map.width + x - 1);
    sprite?.getWorldPosition(point);
    this.camera.updateMatrixWorld();
    point.project(this.camera);
    if (point.z < -1 || point.z > 1 || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + (point.x + 1) * rect.width / 2, y: rect.top + (1 - point.y) * rect.height / 2 };
  }

  npcAt(x: number, y: number) {
    if (!this.world) return;
    const mapId = this.world.map.id;
    return this.npcGroups.find(({ npc }) => {
      const p = this.npcs.position(mapId, npc);
      return p && Math.round(p.x) === x && Math.round(p.y) === y;
    })?.npc;
  }

  restorePose(pose: ViewPose) {
    this.setPosition(pose.x, pose.z, pose.yaw, pose.horizonY);
    this.pitch = pose.pitch;
    this.nudgeOutOfCollision();
  }

  /** NPCS.C Monster_is_watching: a chasing monster or object sees the party. */
  monsterWatching() { return this.npcs.monsterWatching; }

  /** MAP.C Before_move: set while the party may not move; called on every attempt. */
  moveBlocked?: () => void;

  /** Monsters stand still for this long, as after a fight. */
  holdMonsters(ms: number) { this.npcs.holdMonsters(ms); }

  npcClock() { return this.npcs; }

  npcPose(slot: number) {
    const npc = this.world?.map.npcs.find(npc => npc.slot === slot);
    return npc && this.npcs.position(this.world!.map.id, npc);
  }

  /** NPCS.C Turn_towards_NPC: the camera turns to face the NPC, ROTATE_3D_SPEED (1/16 of a turn) per frame. */
  turnTowards(npc: MapNpc) {
    const p = this.world && npc.type !== OBJECT_NPC ? this.npcs.position(this.world.map.id, npc) : undefined;
    // NPC coordinates name the tile by round(x); the camera's world x of tile t spans [t - 1, t).
    const dx = p ? p.x - (this.camera.position.x + 0.5) : 0, dy = p ? p.y - (this.camera.position.z + 0.5) : 0;
    this.finishTurn();
    if (!dx && !dy) return Promise.resolve();
    return new Promise<void>(done => { this.turning = { yaw: Math.atan2(-dx, -dy), at: performance.now(), done }; });
  }

  private turnStep(time: number) {
    const turning = this.turning!;
    const frames = Math.floor((time - turning.at) / TURN_FRAME_MS);
    if (frames <= 0) return;
    turning.at += frames * TURN_FRAME_MS;
    const difference = Math.atan2(Math.sin(turning.yaw - this.yaw), Math.cos(turning.yaw - this.yaw));
    const step = frames * (turning.step ?? ROTATE_3D_SPEED);
    if (turning.by !== undefined) {
      // A corner turn goes the given way, even half round.
      const turn = Math.sign(turning.by) * Math.min(step, Math.abs(turning.by));
      this.yaw += turn;
      turning.by -= turn;
      if (!turning.by) this.finishTurn();
    } else if (Math.abs(difference) > step) this.yaw += Math.sign(difference) * step;
    else this.finishTurn();
  }

  /** 3D_MAP.C Left_3D_object: the corners turn 90° or 180°, one ANGLE_STEPS / 32 a frame. */
  private turnBy(angle: number) {
    this.finishTurn();
    this.turning = { yaw: this.yaw + angle, at: performance.now(), done: () => undefined, step: CORNER_TURN_STEP, by: angle };
  }

  private finishTurn() {
    const turning = this.turning;
    if (!turning) return;
    this.turning = undefined;
    this.yaw = turning.yaw;
    turning.done();
  }

  private setPosition(x: number, z: number, yaw: number, horizonY = this.world!.lab.horizon) {
    this.finishTurn();
    const { wallHeight, squareSize } = this.world!.lab;
    this.camera.position.set(x, Math.min(165, wallHeight / 2) / squareSize, z);
    this.yaw = yaw;
    this.pitch = 0;
    this.horizonY = horizonY;
    this.updateProjection();
    this.clearInput();
    this.lastPose = '';
  }

  /** Events halt movement; held keys stay so walking continues afterwards. */
  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused && this.isPointerLocked()) document.exitPointerLock?.();
  }

  /** MAP_PUM.C: an open context menu freezes the map, its animations included; the last frame stays shown. */
  setMenuOpen(open: boolean) {
    this.menuOpen = open;
    if (open) {
      this.clearInput();
      if (this.isPointerLocked()) document.exitPointerLock?.();
    }
  }

  private get halted() { return this.paused || this.menuOpen; }

  private tilePosition(): Spawn {
    const { x, z } = this.camera.position;
    return { x: Math.floor(x) + 1, y: Math.floor(z) + 1, yaw: this.yaw };
  }

  private makeMaterials(surfaces: Map<number, Surface>, palette: Uint8Array, unshaded?: (id: number) => boolean) {
    const paletteId = this.world!.map.paletteId;
    const shown = cyclePalette(palette, paletteId, this.cycleStep);
    return new Map([...surfaces].map(([id, source]) => {
      const surface = source.translucent ? { ...source, transparentIndex: 0 } : source;
      const material = new THREE.MeshBasicMaterial({
        side: surface.translucent ? THREE.FrontSide : THREE.DoubleSide,
        alphaTest: surface.transparentIndex === undefined ? 0 : 0.5,
        fog: !unshaded?.(id),
      });
      // See-through panes blend the colours behind them and keep the original texture.
      const hd = surface.translucent ? undefined : this.hd?.image(surface.key);
      const useHd = Boolean(hd && hd.frames.length === surface.frames.length && hd.width === surface.width && hd.height === surface.height);
      const extra = useHd ? this.hdSurface(material, surface, hd!) : undefined;
      const indexed = extra?.indexed ?? this.originalSurface(material, surface, shown);
      material.onBeforeCompile = shader => {
        shader.uniforms.fogShade = this.fogShade;
        Object.assign(shader.uniforms, extra?.uniforms, this.shadeUniforms, indexed);
        shader.vertexShader = 'attribute float shadeOffset;\nvarying float vShadeOffset;\n'
          + shader.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\n  vShadeOffset = shadeOffset;');
        let fragment = shader.fragmentShader.replace('#include <fog_fragment>', FOG_FRAGMENT);
        if (extra?.uniforms) {
          fragment = 'uniform sampler2D hdIndexMap;\nuniform sampler2D hdPalette;\nuniform sampler2D hdBasePalette;\n'
            + fragment.replace('#include <map_fragment>', HD_FRAGMENT);
        } else {
          shader.uniforms.hdPalette = { value: this.hdPalette };
          fragment = 'uniform sampler2D hdPalette;\n'
            + fragment.replace('#include <map_fragment>', INDEXED_FRAGMENT);
        }
        shader.fragmentShader = (extra ? '' : '#define SHADE_TABLE\n')
          + 'uniform vec3 fogShade;\nvarying float vShadeOffset;\nuniform sampler2D shadeTable, shadePalette, shadeIndexMap;\n'
          + 'uniform float shadeColours;\nuniform vec3 shadeBlack;\n' + fragment;
      };
      // Materials with and without the HD shader must not share a compiled program.
      material.customProgramCacheKey = () => extra?.uniforms ? 'hd' : 'original';
      this.materials.add(material);
      return [id, material];
    }));
  }

  /** The original look: palette indices read through the shared palette texture on the GPU, with alpha kept in map for
   *  cut-outs, panes and pickTile; day/night and colour cycling only update the palette texture. */
  private originalSurface(material: THREE.MeshBasicMaterial, surface: Surface, shown: Uint8Array) {
    this.usesShadeTable = true;
    const needsPerFrameAlpha = surface.frames.length > 1 && surface.transparentIndex !== undefined;
    const frameAlphas = needsPerFrameAlpha
      ? surface.frames.map(frame => new Uint8Array(rgba(frame, shown, surface.transparentIndex).buffer))
      : [new Uint8Array(rgba(surface.frames[0], shown, surface.transparentIndex).buffer)];
    const texture = new THREE.DataTexture(frameAlphas[0], surface.width, surface.height);
    texture.flipY = true;
    texture.colorSpace = THREE.NoColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.needsUpdate = true;
    material.map = texture;
    // The colour numbers for both INDEXED_FRAGMENT and the shade table (FOG_FRAGMENT).
    const indices = surface.frames.map(frame => byteTexture(frame, surface.width, surface.height, true));
    for (const index of indices) this.hdTextures.add(index);
    const indexed = { shadeIndexMap: { value: indices[0] } };
    if (surface.frames.length > 1) this.animations.push({
      frame: 0, count: surface.frames.length,
      show: (frame: number) => {
        if (needsPerFrameAlpha) {
          texture.image.data = frameAlphas[frame];
          texture.needsUpdate = true;
        }
        indexed.shadeIndexMap.value = indices[frame];
      },
    });
    return indexed;
  }

  private hdCanvasTexture(canvas: HTMLCanvasElement, backdrop = false) {
    let texture = this.hdCanvasTextures.get(canvas);
    if (texture) return texture;
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.NoColorSpace;
    if (backdrop) {
      texture.flipY = false;
      texture.wrapS = THREE.RepeatWrapping;
      texture.magFilter = texture.minFilter = THREE.LinearFilter;
    } else {
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    }
    this.hdCanvasTextures.set(canvas, texture);
    this.hdCanvasSet.add(texture);
    return texture;
  }

  private clearHdCanvasCache() {
    for (const texture of this.hdCanvasTextures.values()) texture.dispose();
    this.hdCanvasTextures.clear();
    this.hdCanvasSet.clear();
    this.hdCanvasMapId = undefined;
  }

  /** The HD pack's upscaled frames recoloured in the shader (HD_FRAGMENT) by the original pixels and the palette in
   *  force, which the shared palette texture holds; colour cycling only changes that texture. */
  private hdSurface(material: THREE.MeshBasicMaterial, surface: Surface, hd: HdImage) {
    const colours = hd.frames.map(canvas => this.hdCanvasTexture(canvas));
    const indices = surface.frames.map(frame => {
      const texture = new THREE.DataTexture(frame, surface.width, surface.height, THREE.RedFormat);
      texture.flipY = true;
      texture.unpackAlignment = 1;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.needsUpdate = true;
      this.hdTextures.add(texture);
      return texture;
    });
    let base = this.hdBasePalettes.get(hd.basePalette);
    if (!base) {
      base = paletteTexture(hd.basePalette);
      this.hdBasePalettes.set(hd.basePalette, base);
    }
    const uniforms = {
      hdIndexMap: { value: indices[0] }, hdPalette: { value: this.hdPalette }, hdBasePalette: { value: base },
    };
    const indexed = { shadeIndexMap: { value: indices[0] } };
    material.map = colours[0];
    if (colours.length > 1) this.animations.push({
      frame: 0, count: colours.length,
      show: frame => {
        material.map = colours[frame];
        uniforms.hdIndexMap.value = indices[frame];
        indexed.shadeIndexMap.value = indices[frame];
      },
    });
    return { uniforms, indexed };
  }

  /** The palette in force, cycled, for the HD shader. */
  private updateHdPalette(shown: Uint8Array) {
    (this.hdPalette.image.data as Uint8Array).set(paletteTexels(shown));
    this.hdPalette.needsUpdate = true;
  }

  /** HD mode: the pack (with the images of this map loaded, see HdPack.preload) or none. */
  setHd(pack: HdPack | undefined, redraw = true) {
    if (this.hd !== pack) this.clearHdCanvasCache();
    this.hd = pack;
    if (redraw && this.world) this.refresh(this.world);
  }

  /** Temporary debug/cheat mode: walk through walls and 3D objects while staying inside the map bounds. */
  setNoclip(on: boolean) {
    this.noclip = on;
  }

  private canWalkTo(x: number, z: number) {
    if (!this.world) return false;
    if (this.noclip) return x >= 0.05 && z >= 0.05 && x <= this.world.map.width - 0.05 && z <= this.world.map.height - 0.05;
    return this.canMove(x, z);
  }

  private canMove(x: number, z: number) {
    // 3D_MOVE.C Check_3D_object_group_collision: wall edges use RADIUS, while 3D objects test the point directly
    // against ±halfWidth on the target tile only (never spilling across tile seams to pinch e.g. map 122 22,30 -> 21,30).
    const tileX = Math.floor(x), tileZ = Math.floor(z);
    return this.world && canStand(this.world, x, z, RADIUS) && !this.obstacles.some(object =>
      object.tileX === tileX && object.tileZ === tileZ
      && Math.abs(object.x - x) < object.halfWidth && Math.abs(object.z - z) < object.halfWidth);
  }

  /** If a map change (e.g. a wall collapsing behind the party) or a restored pose leaves the camera inside a wall's
   *  collision margin, push it gently to the nearest valid spot on the current tile (or an adjacent open tile). */
  private nudgeOutOfCollision() {
    const world = this.world;
    if (!world || this.noclip) return;
    const position = this.camera.position;
    if (this.canMove(position.x, position.z)) return;
    const col = Math.floor(position.x), row = Math.floor(position.z);
    const margin = RADIUS + 0.01;
    let nx = position.x, nz = position.z;
    if (isBlocked(world, col - 1, row)) nx = Math.max(nx, col + margin);
    if (isBlocked(world, col + 1, row)) nx = Math.min(nx, col + 1 - margin);
    if (isBlocked(world, col, row - 1)) nz = Math.max(nz, row + margin);
    if (isBlocked(world, col, row + 1)) nz = Math.min(nz, row + 1 - margin);
    if (this.canMove(nx, nz)) {
      position.x = nx;
      position.z = nz;
      return;
    }
    const cx = col + 0.5, cz = row + 0.5;
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const tx = nx + (cx - nx) * t, tz = nz + (cz - nz) * t;
      if (this.canMove(tx, tz)) {
        position.x = tx;
        position.z = tz;
        return;
      }
    }
    let best: { x: number; z: number; d: number } | undefined;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const tx = col + dx + 0.5, tz = row + dz + 0.5;
        if (!this.canMove(tx, tz)) continue;
        const d = Math.hypot(tx - position.x, tz - position.z);
        if (!best || d < best.d) best = { x: tx, z: tz, d };
      }
    }
    if (best) {
      position.x = best.x;
      position.z = best.z;
    }
  }

  private resize = () => {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.updateProjection();
  };

  private updateProjection() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    this.camera.aspect = width / height;
    this.camera.fov = this.wideView ? WIDE_VERTICAL_FOV
      : 2 * Math.atan(DOS_HALF_WIDTH / this.camera.aspect) * 180 / Math.PI;
    // 3DM Render_3DM_View: Horizon_Y moves the horizon down by rows of the 192-row window.
    if (this.horizonY) this.camera.setViewOffset(width, height, 0, -this.horizonY / DOS_WINDOW_HEIGHT * height, width, height);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  private look(direction: 1 | -1) {
    // 3D_MAP.C: move a quarter window at a time until the horizon reaches its edge.
    if (direction * this.horizonY >= DOS_WINDOW_HEIGHT / 2) return;
    this.pitch = 0;
    this.horizonY += direction * LOOK_STEP;
    this.updateProjection();
  }

  /** The port's earlier wide view instead of the original's narrow one. */
  private viewDistance({ lab, map }: World3D) {
    return this.farView || this.longView ? Math.max(lab.viewDepth, Math.hypot(map.width, map.height) + 1) : lab.viewDepth;
  }

  setFarView(far: boolean) {
    this.farView = far;
    this.updateViewDistance();
  }

  setLongView(long: boolean) {
    this.longView = long;
    this.updateViewDistance();
  }

  private updateViewDistance() {
    if (!this.world) return;
    this.camera.far = this.viewDistance(this.world);
    this.camera.updateProjectionMatrix();
  }

  setWideView(wide: boolean) {
    this.wideView = wide;
    this.resize();
  }

  setMouseLook(enabled: boolean) {
    this.mouseLook = enabled;
    if (!enabled && this.isPointerLocked()) document.exitPointerLock?.();
  }

  private isPointerLocked() {
    return typeof document !== 'undefined' && document.pointerLockElement === this.canvas;
  }

  private keydown = (event: KeyboardEvent) => {
    this.fast = event.shiftKey;
    if (this.halted) return;
    if (event.code === 'PageUp' || event.code === 'PageDown') {
      event.preventDefault();
      if (!event.repeat) this.look(event.code === 'PageUp' ? 1 : -1);
      return;
    }
    if (INTERACTION_KEYS.has(event.code)) {
      event.preventDefault();
      if (!event.repeat) this.onInteract(this.tilePosition(), INTERACTION_KEYS.get(event.code)!);
      return;
    }
    if (!this.keyboardKeys.has(event.code)) return;
    event.preventDefault();
    this.keys.add(event.code);
  };

  private keyup = (event: KeyboardEvent) => {
    this.keys.delete(event.code);
    this.fast = event.shiftKey;
  };
  private clearInput = () => {
    this.keys.clear();
    this.fast = false;
  };

  /** 3D_MOVE.C Get_3D_mouse_state: thirds across; rows to a tenth, six tenths, eight tenths and the rest down. */
  private mouseState(x: number, y: number) {
    const width = DOS_WINDOW_WIDTH, height = DOS_WINDOW_HEIGHT;
    if (x < 0 || x >= width || y < 0 || y >= height) return 12;
    let q = x >= Math.floor(width / 3) ? (x < width - Math.floor(width / 3) ? 1 : 2) : 0;
    if (y >= Math.floor(height / 10))
      q += y >= Math.floor(height * 6 / 10) ? (y < height - Math.floor(height * 2 / 10) ? 6 : 9) : 3;
    return q;
  }

  /** 3D_MOVE.C Get_3D_mouse_state2: the 20-pixel corners and two lines at the top and bottom middle. */
  private corner(x: number, y: number) {
    const width = DOS_WINDOW_WIDTH, height = DOS_WINDOW_HEIGHT;
    if (this.mouseState(x, y) === 12) return undefined;
    if (x < CORNER_3D_SIZE) return y < CORNER_3D_SIZE ? 0 : y >= height - CORNER_3D_SIZE ? 3 : undefined;
    if (x >= width / 2 - Math.floor(width / 10) && x < width / 2 + Math.floor(width / 10))
      return y < 2 ? 1 : y >= height - 2 ? 4 : undefined;
    if (x >= width - CORNER_3D_SIZE) return y < CORNER_3D_SIZE ? 2 : y >= height - CORNER_3D_SIZE ? 5 : undefined;
    return undefined;
  }

  private dosMouse(event: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;
    return { x: Math.floor((event.clientX - rect.left) * DOS_WINDOW_WIDTH / rect.width),
      y: Math.floor((event.clientY - rect.top) * DOS_WINDOW_HEIGHT / rect.height) };
  }

  /** 3D_MAP.C Mouse-move method: the zone's cursor, or the normal one and the corner's symbol in a corner. */
  private showMouse(at?: { x: number; y: number }) {
    const corner = at && this.pointer === undefined && !this.halted ? this.corner(at.x, at.y) : undefined;
    const q = at ? this.mouseState(at.x, at.y) : 12;
    const cursor = this.selectionCursor ?? (this.halted ? undefined : this.cursors?.[corner !== undefined ? 12 : q]);
    this.canvas.style.cursor = cursor ?? '';
    const art = corner !== undefined ? this.cornerSymbols?.[corner] : undefined;
    if (corner === undefined || !art) {
      this.cornerSymbol?.remove();
      return;
    }
    const symbol = this.cornerSymbol ??= Object.assign(document.createElement('canvas'), { className: 'corner-3d' });
    symbol.width = art.width;
    symbol.height = art.height;
    symbol.getContext('2d')!.drawImage(art, 0, 0);
    const scaleX = this.canvas.clientWidth / DOS_WINDOW_WIDTH, scaleY = this.canvas.clientHeight / DOS_WINDOW_HEIGHT;
    const x = corner === 1 || corner === 4 ? at!.x - 8 : corner === 2 || corner === 5 ? DOS_WINDOW_WIDTH - 16 : 0;
    const y = corner >= 3 ? DOS_WINDOW_HEIGHT - 16 : 0;
    Object.assign(symbol.style, {
      position: 'absolute', pointerEvents: 'none', imageRendering: 'pixelated', zIndex: '2',
      left: `${this.canvas.offsetLeft + x * scaleX}px`, top: `${this.canvas.offsetTop + y * scaleY}px`,
      width: `${16 * scaleX}px`, height: `${16 * scaleY}px`,
    });
    if (symbol.parentElement !== this.canvas.parentElement) this.canvas.parentElement?.append(symbol);
  }

  private pointerDown = (event: PointerEvent) => {
    if (this.halted) return;
    // Middle click toggles Pointer Lock Mouse-Look at any time in 3D maps.
    if (event.button === 1) {
      event.preventDefault();
      if (this.isPointerLocked()) document.exitPointerLock?.();
      else this.canvas.requestPointerLock?.();
      return;
    }
    if (this.isPointerLocked()) {
      if (event.button === 0) this.onInteract(this.tilePosition(), MANIPULATE);
      else if (event.button === 2) document.exitPointerLock?.();
      return;
    }
    if (event.button !== 0 || this.pointer !== undefined) return;
    this.canvas.focus();
    if (this.mouseLook && event.pointerType === 'mouse') {
      this.canvas.requestPointerLock?.();
      return;
    }
    const at = this.dosMouse(event);
    if (!at) return;
    this.mouse = at;
    const corner = this.corner(at.x, at.y);
    if (corner !== undefined) {
      // Left_3D_object: turn 90° left / right, 180° left / right, or look up / down a quarter window.
      if (corner === 1 || corner === 4) this.look(corner === 1 ? 1 : -1);
      else this.turnBy([Math.PI / 2, 0, -Math.PI / 2, Math.PI, 0, -Math.PI][corner]);
      return;
    }
    if (this.mouseState(at.x, at.y) === 12) return;
    // Move_mouse_M3: move while the left button is held.
    this.canvas.setPointerCapture(event.pointerId);
    this.pointer = event.pointerId;
    this.showMouse(at);
  };

  private pointerMove = (event: PointerEvent) => {
    if (this.isPointerLocked()) {
      if (!this.halted && !this.menuOpen) {
        this.yaw -= event.movementX * 0.0028;
        this.pitch = Math.max(-0.6, Math.min(0.6, this.pitch - event.movementY * 0.0022));
      }
      return;
    }
    const at = this.dosMouse(event);
    this.mouse = at;
    this.showMouse(at);
  };

  private pointerUp = (event: PointerEvent) => {
    if (this.pointer !== event.pointerId) return;
    this.pointer = undefined;
    this.showMouse(this.mouse);
  };

  private pointerLeave = () => {
    if (this.pointer !== undefined) return;
    this.mouse = undefined;
    this.showMouse();
  };

  /** 3D_MOVE.C Mouse_move_3D: turn and move faster the further the mouse is from the middle of its zone row. */
  private mouseMotion() {
    const none = { turn: 0, forward: 0, strafe: 0 };
    if (this.pointer === undefined || !this.mouse || this.halted) return none;
    const { x, y } = this.mouse;
    const width = DOS_WINDOW_WIDTH, height = DOS_WINDOW_HEIGHT;
    const third = Math.floor(width / 3);
    const left = (third - x) / third, right = (x - (width - third)) / third;
    const ahead = Math.floor(height * 60 / 100), behind = Math.floor(height * 2 / 10);
    const forward = MOUSE_FORWARD * (ahead - y) / ahead, backward = -MOUSE_BACKWARD * (y - (height - behind)) / behind;
    switch (this.mouseState(x, y)) {
      case 0: return { turn: MOUSE_TURN * left, forward, strafe: 0 };
      case 1: case 4: return { turn: 0, forward, strafe: 0 };
      case 2: return { turn: -MOUSE_TURN * right, forward, strafe: 0 };
      case 3: return { turn: MOUSE_TURN * left, forward: 0, strafe: 0 };
      case 5: return { turn: -MOUSE_TURN * right, forward: 0, strafe: 0 };
      case 6: return { turn: 0, forward: 0, strafe: -MOUSE_LATERAL * left };
      case 8: return { turn: 0, forward: 0, strafe: MOUSE_LATERAL * right };
      case 9: return { turn: MOUSE_TURN * left, forward: backward, strafe: 0 };
      case 10: return { turn: 0, forward: backward, strafe: 0 };
      case 11: return { turn: -MOUSE_TURN * right, forward: backward, strafe: 0 };
      default: return none;
    }
  }

  private tick = (time: number) => {
    this.animationFrame = requestAnimationFrame(this.tick);
    const delta = Math.min(0.05, (time - this.lastTime) / 1000);
    this.lastTime = time;
    if (!this.world || !this.canvas.clientWidth || this.menuOpen) {
      this.finishTurn();
      return;
    }
    if (this.turning) this.turnStep(time);
    this.npcs.tick(time, this.paused);
    // One step of the shade factor per original frame (50 ms).
    if (this.shade && this.shade.current !== this.shade.target && time - this.shade.at >= 50) {
      this.shade = { ...this.shade, current: nextShadeFactor(this.shade.current, this.shade.target), at: time };
      this.applyFog();
    }

    const down = (key: string, alternative: string) => Number(this.keys.has(key) || this.keys.has(alternative));
    const boost = this.fast ? SHIFT_SPEED_FACTOR : 1;
    // WASD copies the arrow keys (A/D turn), except during active Pointer Lock Mouse-Look where A/D strafe naturally.
    const locked = this.isPointerLocked();
    const mouse = this.mouseMotion();
    const turnInput = locked
      ? Number(this.keys.has('ArrowLeft')) - Number(this.keys.has('ArrowRight'))
      : down('KeyA', 'ArrowLeft') - down('KeyD', 'ArrowRight');
    if (!this.halted) this.yaw += (turnInput * KEY_TURN * boost + mouse.turn) * delta;
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    const keyForward = down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown');
    const keyStrafe = locked
      ? Number(this.keys.has('KeyD') || this.keys.has('KeyE')) - Number(this.keys.has('KeyA') || this.keys.has('KeyQ'))
      : Number(this.keys.has('KeyE')) - Number(this.keys.has('KeyQ'));
    const diagonal = keyForward && keyStrafe ? Math.SQRT1_2 : 1;
    const keyForwardSpeed = (keyForward > 0 ? KEY_FORWARD : keyForward < 0 ? -KEY_BACKWARD : 0) * boost * diagonal;
    const keyStrafeSpeed = keyStrafe * KEY_LATERAL * boost * diagonal;
    const forward = (keyForwardSpeed + mouse.forward) * delta;
    const strafe = (keyStrafeSpeed + mouse.strafe) * delta;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const dx = strafe * cos - forward * sin;
    const dz = -strafe * sin - forward * cos;
    const position = this.camera.position;
    // MAP.C Before_move: an overweight member keeps the party from moving; turning still works.
    if (!this.halted && (dx || dz) && this.moveBlocked) this.moveBlocked();
    else if (!this.halted && (dx || dz)) {
      if (!this.noclip && !this.canMove(position.x, position.z)) this.nudgeOutOfCollision();
      const previous = this.tilePosition();
      const substeps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.12));
      const sx = dx / substeps, sz = dz / substeps;
      for (let i = 0; i < substeps; i++) {
        if (sx && this.canWalkTo(position.x + sx, position.z)) position.x += sx;
        if (sz && this.canWalkTo(position.x, position.z + sz)) position.z += sz;
      }
      const current = this.tilePosition();
      if (current.x !== previous.x || current.y !== previous.y) this.onStep(current);
    }
    if (!this.halted) this.npcs.arrivals(this.world.map, this.onNpcStep);
    if (!this.halted) this.npcs.contacts(this.world.map, this.onMonsterContact);

    for (const { npc, group } of this.npcGroups) {
      const p = this.npcs.position(this.world.map.id, npc);
      group.visible = Boolean(p);
      if (p) group.position.set(p.x - 1, 0, p.y - 1);
    }
    for (const sprite of this.sprites) {
      const anchor = sprite.parent?.position;
      sprite.rotation.y = Math.atan2(position.x - sprite.position.x - (anchor?.x ?? 0),
        position.z - sprite.position.z - (anchor?.z ?? 0));
    }
    const tick = animationTick(time, this.world.map.animationTicks);
    if (tick !== this.cycleStep) this.cycleColours(tick);
    for (const animation of this.animations) {
      const frame = tick % animation.count;
      if (frame === animation.frame) continue;
      animation.frame = frame;
      animation.show(frame);
    }
    const pose = `${position.x.toFixed(2)},${position.z.toFixed(2)},${this.yaw.toFixed(2)},${this.horizonY}`;
    if (pose !== this.lastPose) {
      this.onPose(position.x, position.z, this.yaw);
      this.lastPose = pose;
    }
    if (this.backdrop) {
      const tanV = Math.tan(this.camera.fov * Math.PI / 360);
      this.backdrop.uniforms.yaw.value = this.yaw;
      this.backdrop.uniforms.pitch.value = this.pitch;
      this.backdrop.uniforms.horizon.value = this.horizonY;
      this.backdrop.uniforms.tanV.value = tanV;
      this.backdrop.uniforms.tanH.value = tanV * this.camera.aspect;
    }
    this.render();
    this.onSpecialItems(this.world.palette, this.yaw, this.npcs.monsterWatching, time);
  };

  /** The scene, and with exact see-through walls the walls in a second pass over a copy of the screen behind them. */
  private render() {
    if (!this.exactPanes) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.camera.layers.set(0);
    this.renderer.render(this.scene, this.camera);
    const size = this.renderer.getDrawingBufferSize(this.bufferSize);
    const behind = this.behindPanes.value;
    if (behind.image.width !== size.x || behind.image.height !== size.y) {
      behind.dispose();
      this.behindPanes.value = new THREE.FramebufferTexture(size.x, size.y);
    }
    this.renderer.copyFramebufferToTexture(this.behindPanes.value);
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.camera.layers.set(PANE_LAYER);
    this.renderer.render(this.scene, this.camera);
    this.camera.layers.set(0);
    this.renderer.autoClear = autoClear;
  }

  /** Cycle_colours: only the shared palette texture (and shade table in original mode) changes. */
  private cycleColours(step: number) {
    this.cycleStep = step;
    if (this.usesShadeTable) this.showShadeTable();
    const palette = cyclePalette(this.palette ?? this.world!.palette, this.world!.map.paletteId, step);
    this.updateHdPalette(palette);
    this.updateBackdropColours(palette);
  }

  /** 3DM m_DrawBackground: the panorama or the sky and floor colours behind everything. */
  private addBackdrop(world: World3D, palette: Uint8Array) {
    const { lab, map, background } = world;
    const shown = cyclePalette(palette, map.paletteId, this.cycleStep);
    const color = (index: number) => new THREE.Color().setRGB(
      shown[index * 3] / 255, shown[index * 3 + 1] / 255, shown[index * 3 + 2] / 255, THREE.NoColorSpace);
    const hd = background && this.hd?.image(background.key);
    const hdUniforms = { hd: { value: false }, hdMap: { value: null as THREE.Texture | null },
      hdIndexMap: { value: null as THREE.Texture | null }, hdPalette: { value: this.hdPalette },
      hdBasePalette: { value: null as THREE.Texture | null } };
    if (background) {
      const indices = byteTexture(background.frames[0], background.width, background.height, false);
      hdUniforms.hdIndexMap.value = indices;
      this.hdTextures.add(indices);
      if (hd && hd.width === background.width && hd.height === background.height) {
        const upscaled = this.hdCanvasTexture(hd.frames[0], true);
        let base = this.hdBasePalettes.get(hd.basePalette);
        if (!base) this.hdBasePalettes.set(hd.basePalette, base = paletteTexture(hd.basePalette));
        Object.assign(hdUniforms, { hd: { value: true }, hdMap: { value: upscaled }, hdBasePalette: { value: base } });
      }
    }
    this.backdrop = new THREE.ShaderMaterial({
      vertexShader: BACKGROUND_VERTEX,
      fragmentShader: BACKGROUND_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        size: { value: new THREE.Vector2(background?.width ?? 0, background?.height ?? 0) },
        repeats: { value: lab.background?.repeats ?? 0 },
        offset: { value: lab.background?.offset ?? 0 },
        yaw: { value: 0 }, pitch: { value: 0 }, tanH: { value: 1 }, tanV: { value: 1 },
        phase: { value: Math.atan(DOS_HALF_WIDTH) },
        dosRow: { value: DOS_ROW },
        horizon: { value: lab.horizon },
        skyColor: { value: color(lab.skyColor) },
        floorColor: { value: color(lab.floorColor) },
        ...hdUniforms,
      },
    });
    const geometry = new THREE.PlaneGeometry(2, 2);
    this.geometries.add(geometry);
    const mesh = new THREE.Mesh(geometry, this.backdrop);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1;
    this.group.add(mesh);
  }

  private releaseMap() {
    this.mapObjects.clear();
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const texture of new Set([...this.materials].map(material => 'map' in material ? material.map as THREE.Texture | null : null))) {
      if (texture && !this.hdCanvasSet.has(texture)) texture.dispose();
    }
    for (const texture of this.hdTextures) texture.dispose();
    this.hdTextures.clear();
    for (const material of this.materials) material.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.panes = [];
    this.usesShadeTable = false;
    this.exactPanes = false;
    this.backdrop?.dispose();
    this.backdrop = undefined;
    this.animations = [];
    this.sprites = [];
    this.npcGroups = [];
    this.obstacles = [];
  }

  dispose() {
    cancelAnimationFrame(this.animationFrame);
    cancelAnimationFrame(this.resizeFrame);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('keydown', this.keydown);
    window.removeEventListener('keyup', this.keyup);
    this.canvas.removeEventListener('blur', this.clearInput);
    window.removeEventListener('blur', this.clearInput);
    this.canvas.removeEventListener('pointerdown', this.pointerDown);
    this.canvas.removeEventListener('pointermove', this.pointerMove);
    this.canvas.removeEventListener('lostpointercapture', this.pointerUp);
    this.canvas.removeEventListener('pointerup', this.pointerUp);
    this.canvas.removeEventListener('pointerleave', this.pointerLeave);
    this.cornerSymbol?.remove();
    this.releaseMap();
    this.clearHdCanvasCache();
    this.renderer.dispose();
  }
}
