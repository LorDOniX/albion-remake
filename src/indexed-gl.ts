/** A WebGL 2 renderer of indexed images for the 2D map: all images in one texture of palette indices, the palette in
 *  force as a 256 × 1 texture, so that light and colour cycling only change those 256 colours. With an HD pack
 *  (hd.ts) the images it has are drawn from an upscaled atlas instead, recoloured by the change of the original
 *  pixel's palette colour against the palette the HD image was drawn with (as the 3D scene does). Quads are drawn in
 *  the order they were queued.
 *
 *  A map tile is upscaled with the neighbours it has on one map, so where it lies next to others its HD edge need not
 *  go on into theirs; an AI changes the edges by its surroundings far more than xBR. A tile drawn with its neighbours
 *  (draw's near) therefore meets each of them halfway: within SEAM original pixels of an edge its colours are shifted
 *  by half the difference of the two HD edges, fading out inwards, so both sides end at the same colour. Differences
 *  as large as a drawn edge are kept. */
import type { IndexedImage } from './assets.ts';
import { paletteTexels, type HdImage } from './hd.ts';
import { tr } from './lang.ts';

/** An image to place in the atlases: its frames side by side, drawn with colour 0 see-through or not. */
export interface AtlasEntry { image: IndexedImage; transparent: boolean; hd?: HdImage }

/** The images drawn next to a tile, as [key, frame] of the renderer. */
export interface Near { left?: [string, number]; right?: [string, number]; up?: [string, number]; down?: [string, number] }

const VERTEX = `#version 300 es
in vec2 aPosition;
in vec2 aIndex;
in vec2 aHd;
in vec2 aMode;
in vec4 aHdRect;
in vec4 aNearX;
in vec4 aNearY;
uniform vec2 uView;
out vec2 vIndex;
out vec2 vHd;
flat out vec2 vMode;
flat out vec4 vHdRect;
flat out vec4 vNearX;
flat out vec4 vNearY;
void main() {
  vec2 clip = aPosition / uView * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vIndex = aIndex;
  vHd = aHd;
  vMode = aMode;
  vHdRect = aHdRect;
  vNearX = aNearX;
  vNearY = aNearY;
}`;

// vMode.x: 0 opaque, 1 colour 0 see-through, 2 the overlay colour; vMode.y: the base palette row of an HD image, or -1.
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uIndex;
uniform sampler2D uPalette;
uniform sampler2D uBase;
uniform sampler2D uHd;
uniform vec4 uOverlay;
// The index atlas's size in pixels and the HD atlas's scale.
uniform vec2 uAtlas;
uniform float uHdScale;
in vec2 vIndex;
in vec2 vHd;
flat in vec2 vMode;
// The frame in the HD atlas, half a texel inside, so that filtering never reaches the next image.
flat in vec4 vHdRect;
// The top left corners (0–1 of the HD atlas) of the frames left and right, above and below, or -1 where none.
flat in vec4 vNearX;
flat in vec4 vNearY;
out vec4 colour;
const float SEAM = 2.5;
// Half the difference of this frame's HD edge at own and the neighbour's at other, fading out over SEAM original
// pixels inwards (away from the edge); nothing where either is see-through or they differ as much as a drawn edge.
vec3 meet(vec2 own, vec2 other, float away) {
  vec4 a = texture(uHd, own), b = texture(uHd, other);
  if (a.a < 0.5 || b.a < 0.5) return vec3(0.0);
  vec3 difference = b.rgb - a.rgb;
  return difference * 0.5 * (1.0 - smoothstep(0.15, 0.35, length(difference))) * max(0.0, 1.0 - away / SEAM);
}
vec3 seams() {
  vec2 pixel = 1.0 / uAtlas, half_ = 0.5 / uHdScale * pixel;
  // This fragment within its frame and the frame's size, in original pixels.
  vec2 size = (vHdRect.zw - vHdRect.xy + 2.0 * half_) / pixel;
  vec2 at = (vHd - vHdRect.xy + half_) / pixel;
  vec2 inset = 0.5 / vec2(uHdScale);
  vec2 along = clamp(vHd, vHdRect.xy, vHdRect.zw);
  vec3 shift = vec3(0.0);
  if (vNearX.x >= 0.0 && at.x < SEAM) shift += meet(vec2(vHdRect.x, along.y),
    vec2(vNearX.x + size.x * pixel.x - half_.x, vNearX.y + along.y - vHdRect.y + half_.y), at.x - inset.x);
  if (vNearX.z >= 0.0 && size.x - at.x < SEAM) shift += meet(vec2(vHdRect.z, along.y),
    vec2(vNearX.z + half_.x, vNearX.w + along.y - vHdRect.y + half_.y), size.x - at.x - inset.x);
  if (vNearY.x >= 0.0 && at.y < SEAM) shift += meet(vec2(along.x, vHdRect.y),
    vec2(vNearY.x + along.x - vHdRect.x + half_.x, vNearY.y + size.y * pixel.y - half_.y), at.y - inset.y);
  if (vNearY.z >= 0.0 && size.y - at.y < SEAM) shift += meet(vec2(along.x, vHdRect.w),
    vec2(vNearY.z + along.x - vHdRect.x + half_.x, vNearY.w + half_.y), size.y - at.y - inset.y);
  return shift;
}
void main() {
  if (vMode.x > 1.5) { colour = uOverlay; return; }
  float index = floor(texelFetch(uIndex, ivec2(vIndex), 0).r * 255.0 + 0.5);
  vec3 now = texelFetch(uPalette, ivec2(int(index), 0), 0).rgb;
  bool seeThrough = vMode.x > 0.5;
  if (vMode.y < 0.0) {
    if (seeThrough && index == 0.0) discard;
    colour = vec4(now, 1.0);
    return;
  }
  vec4 hd = texture(uHd, clamp(vHd, vHdRect.xy, vHdRect.zw));
  if (seeThrough && hd.a < 0.5) discard;
  hd.rgb += seams();
  // hd.ts hdColour: the colour's change, or for very dark base colours the change of the palette's average (texel 256).
  int row = int(vMode.y);
  vec3 base = texelFetch(uBase, ivec2(int(index), row), 0).rgb;
  vec3 overall = texelFetch(uPalette, ivec2(256, 0), 0).rgb / max(texelFetch(uBase, ivec2(256, row), 0).rgb, vec3(0.004));
  vec3 factor = mix(overall, now / max(base, vec3(0.001)), step(vec3(0.03), base));
  colour = vec4(clamp(hd.rgb * factor, 0.0, 1.0), 1.0);
}`;

const FLOATS_PER_VERTEX = 20;
const ATLAS_WIDTH = 2048;

type Placement = { x: number; y: number; width: number; height: number; frames: number; transparent: boolean; base: number };

export class IndexedRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private buffer: WebGLBuffer;
  private textures: { index: WebGLTexture; palette: WebGLTexture; base: WebGLTexture; hd: WebGLTexture };
  private uniforms: Record<'view' | 'overlay' | 'atlas' | 'hdScale', WebGLUniformLocation | null>;
  private placements = new Map<string, Placement>();
  private atlas = { width: 1, height: 1, hdScale: 0 };
  private vertices = new Float32Array(FLOATS_PER_VERTEX * 6 * 1024);
  private count = 0;
  private view = { width: 1, height: 1 };
  private palette = new Uint8Array(257 * 4);

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error(tr('WebGL 2 není dostupný.', 'WebGL 2 is not available.'));
    this.gl = gl;
    const shader = (type: number, source: string) => {
      const object = gl.createShader(type)!;
      gl.shaderSource(object, source);
      gl.compileShader(object);
      if (!gl.getShaderParameter(object, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(object) ?? 'shader');
      return object;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program');
    this.program = program;
    gl.useProgram(program);
    this.buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const stride = FLOATS_PER_VERTEX * 4;
    ([['aPosition', 2, 0], ['aIndex', 2, 2], ['aHd', 2, 4], ['aMode', 2, 6], ['aHdRect', 4, 8], ['aNearX', 4, 12],
      ['aNearY', 4, 16]] as const).forEach(([name, size, offset]) => {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4);
    });
    const texture = (unit: number, name: string) => {
      const object = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, object);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
      return object;
    };
    this.textures = { index: texture(0, 'uIndex'), palette: texture(1, 'uPalette'), base: texture(2, 'uBase'), hd: texture(3, 'uHd') };
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.upload(1, gl.RGBA8, gl.RGBA, 257, 1, this.palette);
    this.upload(2, gl.RGBA8, gl.RGBA, 257, 1, new Uint8Array(257 * 4));
    this.upload(3, gl.RGBA8, gl.RGBA, 1, 1, new Uint8Array(4));
    this.uniforms = { view: gl.getUniformLocation(program, 'uView'), overlay: gl.getUniformLocation(program, 'uOverlay'),
      atlas: gl.getUniformLocation(program, 'uAtlas'), hdScale: gl.getUniformLocation(program, 'uHdScale') };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private upload(unit: number, internal: number, format: number, width: number, height: number, data: ArrayBufferView) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, gl.UNSIGNED_BYTE, data);
  }

  /** Whether the HD atlas is in use. */
  get hd() { return this.atlas.hdScale > 0; }

  /** Packs the images into the index atlas (and the HD atlas for those with an HD image of one scale). */
  build(entries: Map<string, AtlasEntry>) {
    const gl = this.gl;
    this.placements.clear();
    const sorted = [...entries].sort(([, a], [, b]) => b.image.height - a.image.height);
    const width = Math.max(ATLAS_WIDTH, ...sorted.map(([, { image }]) => image.width * image.frames.length));
    let x = 0, y = 0, shelf = 0;
    const bases: Uint8Array[] = [];
    const scales = new Set(sorted.flatMap(([, { hd }]) => hd ? [hd.scale] : []));
    const hdScale = scales.size === 1 ? [...scales][0] : 0;
    for (const [key, { image, transparent, hd }] of sorted) {
      const stripWidth = image.width * image.frames.length;
      if (x + stripWidth > width) { x = 0; y += shelf; shelf = 0; }
      const usable = hdScale && hd && hd.frames.length === image.frames.length && hd.width === image.width && hd.height === image.height;
      let base = -1;
      if (usable) {
        base = bases.indexOf(hd.basePalette);
        if (base < 0) base = bases.push(hd.basePalette) - 1;
      }
      this.placements.set(key, { x, y, width: image.width, height: image.height, frames: image.frames.length, transparent, base });
      x += stripWidth;
      shelf = Math.max(shelf, image.height);
    }
    const height = Math.max(1, y + shelf);
    const pixels = new Uint8Array(width * height);
    for (const [key, { image }] of sorted) {
      const place = this.placements.get(key)!;
      image.frames.forEach((frame, index) => {
        for (let row = 0; row < image.height; row++) {
          pixels.set(frame.subarray(row * image.width, (row + 1) * image.width), (place.y + row) * width + place.x + index * image.width);
        }
      });
    }
    this.upload(0, gl.R8, gl.RED, width, height, pixels);
    this.atlas = { width, height, hdScale: 0 };

    // The HD atlas, as long as it fits the GPU.
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (hdScale && bases.length && width * hdScale <= max && height * hdScale <= max) {
      const atlas = document.createElement('canvas');
      atlas.width = width * hdScale;
      atlas.height = height * hdScale;
      const ctx = atlas.getContext('2d')!;
      for (const [key, { hd }] of sorted) {
        const place = this.placements.get(key)!;
        if (place.base < 0 || !hd) continue;
        hd.frames.forEach((frame, index) => ctx.drawImage(frame, (place.x + index * place.width) * hdScale, place.y * hdScale));
      }
      gl.activeTexture(gl.TEXTURE3);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      // The map is shown near the pack's scale; mipmaps would only blend neighbouring images of the atlas in.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const rows = new Uint8Array(257 * 4 * bases.length);
      bases.forEach((palette, row) => rows.set(paletteTexels(palette), row * 257 * 4));
      this.upload(2, gl.RGBA8, gl.RGBA, 257, bases.length, rows);
      this.atlas.hdScale = hdScale;
    } else {
      for (const place of this.placements.values()) place.base = -1;
    }
  }

  has(key: string) { return this.placements.has(key); }

  /** The palette in force (cycled), with its average for the HD colours; uploaded only when it changed. */
  setPalette(palette: Uint8Array) {
    const texels = paletteTexels(palette);
    if (texels.every((value, index) => value === this.palette[index])) return;
    this.palette = texels;
    this.upload(1, this.gl.RGBA8, this.gl.RGBA, 257, 1, this.palette);
  }

  /** Starts a picture of view × view pixels of the map, drawn at pixelScale device pixels each. */
  begin(width: number, height: number, pixelScale: number, clear: [number, number, number]) {
    const { gl, canvas } = this;
    if (canvas.width !== width * pixelScale) canvas.width = width * pixelScale;
    if (canvas.height !== height * pixelScale) canvas.height = height * pixelScale;
    this.view = { width, height };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(clear[0] / 255, clear[1] / 255, clear[2] / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.count = 0;
  }

  /** Queues a frame of an image with its top left corner at (x, y) of the view; a tile's HD edges meet those of the
   *  images near it (of its size, drawn in HD). */
  draw(key: string, frame: number, x: number, y: number, near?: Near) {
    const place = this.placements.get(key);
    if (!place) return;
    const corner = (place: Placement, frame: number) => [place.x + Math.max(0, Math.min(place.frames - 1, frame)) * place.width, place.y];
    const [left, top] = corner(place, frame);
    // The HD atlas has the index atlas's layout at hdScale, so the same corners in 0–1 fit both.
    const hd = (u: number, v: number) => place.base < 0 ? [0, 0] : [u / this.atlas.width, v / this.atlas.height];
    const half = this.atlas.hdScale ? 0.5 / this.atlas.hdScale : 0;
    const neighbour = (side?: [string, number]) => {
      const other = side && place.base >= 0 ? this.placements.get(side[0]) : undefined;
      if (!other || other.base < 0 || other.width !== place.width || other.height !== place.height) return [-1, -1];
      const [u, v] = corner(other, side![1]);
      return hd(u, v);
    };
    this.quad(x, y, place.width, place.height,
      [left, top, left + place.width, top + place.height], [...hd(left, top), ...hd(left + place.width, top + place.height)],
      place.transparent ? 1 : 0, place.base, [...hd(left + half, top + half), ...hd(left + place.width - half, top + place.height - half)],
      [...neighbour(near?.left), ...neighbour(near?.right), ...neighbour(near?.up), ...neighbour(near?.down)]);
  }

  /** Queues a box in the overlay colour (e.g. the selection's lightening). */
  box(x: number, y: number, width: number, height: number) {
    this.quad(x, y, width, height, [0, 0, 0, 0], [0, 0, 0, 0], 2, -1, [0, 0, 0, 0], [-1, -1, -1, -1, -1, -1, -1, -1]);
  }

  private quad(x: number, y: number, width: number, height: number, index: number[], hd: number[], mode: number, base: number,
    rect: number[], near: number[]) {
    if (this.vertices.length < (this.count + 6) * FLOATS_PER_VERTEX) {
      const grown = new Float32Array(this.vertices.length * 2);
      grown.set(this.vertices);
      this.vertices = grown;
    }
    const [i0, j0, i1, j1] = index, [u0, v0, u1, v1] = hd;
    const corners = [[x, y, i0, j0, u0, v0], [x + width, y, i1, j0, u1, v0], [x, y + height, i0, j1, u0, v1],
      [x, y + height, i0, j1, u0, v1], [x + width, y, i1, j0, u1, v0], [x + width, y + height, i1, j1, u1, v1]];
    for (const corner of corners) {
      this.vertices.set([...corner, mode, base, ...rect, ...near], this.count * FLOATS_PER_VERTEX);
      this.count++;
    }
  }

  /** Draws everything queued since begin(); the overlay colour is RGBA 0–1. */
  end(overlay: [number, number, number, number] = [1, 1, 1, 0.3]) {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform2f(this.uniforms.view, this.view.width, this.view.height);
    gl.uniform4fv(this.uniforms.overlay, overlay);
    gl.uniform2f(this.uniforms.atlas, this.atlas.width, this.atlas.height);
    gl.uniform1f(this.uniforms.hdScale, Math.max(1, this.atlas.hdScale));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.vertices.subarray(0, this.count * FLOATS_PER_VERTEX), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, this.count);
  }

  dispose() {
    const gl = this.gl;
    for (const texture of Object.values(this.textures)) gl.deleteTexture(texture);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
  }
}
