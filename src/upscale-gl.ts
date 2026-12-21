/** A real-time pixel art upscaler on the GPU for pictures that change every frame (FLIC animations, cinematics), which
 *  the HD pack cannot hold: Hyllian's 2xBR edge rule (the family of xBR the pack is made with) run twice, so 4×. Each
 *  output pixel looks at its source pixel's 5 × 5 neighbourhood turned towards the corner it lies in; where the
 *  weighted colour distances find an edge across that corner, it takes half the colour of the closer edge pixel. */
import { tr } from './lang.ts';

const VERTEX = `#version 300 es
in vec2 aPosition;
void main() { gl_Position = vec4(aPosition, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uSource;
uniform ivec2 uSize;
uniform int uOutHeight;
uniform bool uFlip;
out vec4 colour;
vec4 px(ivec2 at) { return texelFetch(uSource, clamp(at, ivec2(0), uSize - 1), 0); }
// xBR's distance: luma, blue and red difference weighted 48 : 7 : 6.
float d(vec3 a, vec3 b) {
  vec3 c = a - b;
  return 48.0 * abs(dot(c, vec3(0.299, 0.587, 0.114))) + 7.0 * abs(dot(c, vec3(-0.169, -0.331, 0.5)))
    + 6.0 * abs(dot(c, vec3(0.5, -0.419, -0.081)));
}
bool eq(vec3 a, vec3 b) { return d(a, b) < 0.1; }
void main() {
  // Rows count from the top as in the source texture; the last pass draws to the screen, whose rows count from below.
  ivec2 o = ivec2(gl_FragCoord.xy);
  if (uFlip) o.y = uOutHeight - 1 - o.y;
  ivec2 p = o / 2, corner = o - p * 2;
  ivec2 dir = ivec2(corner.x == 1 ? 1 : -1, corner.y == 1 ? 1 : -1);
  vec4 E4 = px(p);
  if (E4.a < 0.5) { colour = vec4(0.0); return; }
  vec3 E = E4.rgb;
  vec4 Fc = px(p + ivec2(1, 0) * dir), Hc = px(p + ivec2(0, 1) * dir);
  vec3 F = Fc.a < 0.5 ? E : Fc.rgb, H = Hc.a < 0.5 ? E : Hc.rgb;
  vec3 I = px(p + dir).rgb;
  vec3 B = px(p + ivec2(0, -1) * dir).rgb, D = px(p + ivec2(-1, 0) * dir).rgb;
  vec3 C = px(p + ivec2(1, -1) * dir).rgb, G = px(p + ivec2(-1, 1) * dir).rgb;
  vec3 F4 = px(p + ivec2(2, 0) * dir).rgb, I4 = px(p + ivec2(2, 1) * dir).rgb;
  vec3 H5 = px(p + ivec2(0, 2) * dir).rgb, I5 = px(p + ivec2(1, 2) * dir).rgb;
  float across = d(E, C) + d(E, G) + d(I, F4) + d(I, H5) + 4.0 * d(H, F);
  float along = d(H, D) + d(H, I5) + d(F, I4) + d(F, B) + 4.0 * d(E, I);
  bool edge = across < along && !eq(E, F) && !eq(E, H)
    && ((!eq(F, B) && !eq(F, C)) || (!eq(H, D) && !eq(H, G))
      || (eq(E, I) && ((!eq(F, F4) && !eq(F, I4)) || (!eq(H, H5) && !eq(H, I5)))) || eq(E, G) || eq(E, C));
  vec3 closer = d(E, F) <= d(E, H) ? F : H;
  colour = vec4(edge ? mix(E, closer, 0.5) : E, 1.0);
}`;

export class PixelArtUpscaler {
  readonly canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private source: WebGLTexture;
  private middle: { texture: WebGLTexture; framebuffer: WebGLFramebuffer; width: number; height: number };
  private uniforms: Record<'size' | 'outHeight' | 'flip', WebGLUniformLocation | null>;

  constructor() {
    const gl = this.canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: false });
    if (!gl) throw new Error(tr('WebGL 2 není dostupný.', 'WebGL 2 is not available.'));
    this.gl = gl;
    const shader = (type: number, text: string) => {
      const object = gl.createShader(type)!;
      gl.shaderSource(object, text);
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
    // One triangle covering the view.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(gl.getUniformLocation(program, 'uSource'), 0);
    this.uniforms = { size: gl.getUniformLocation(program, 'uSize'), outHeight: gl.getUniformLocation(program, 'uOutHeight'),
      flip: gl.getUniformLocation(program, 'uFlip') };
    const texture = () => {
      const object = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, object);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return object;
    };
    this.source = texture();
    this.middle = { texture: texture(), framebuffer: gl.createFramebuffer()!, width: 0, height: 0 };
  }

  /** Gives the WebGL context back (browsers keep only a few). */
  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** Draws the picture four times as large on this canvas. */
  render(picture: HTMLCanvasElement) {
    const { gl } = this;
    const width = picture.width, height = picture.height;
    if (!width || !height) return;
    if (this.canvas.width !== width * 4) this.canvas.width = width * 4;
    if (this.canvas.height !== height * 4) this.canvas.height = height * 4;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.source);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    const middle = this.middle;
    if (middle.width !== width * 2 || middle.height !== height * 2) {
      Object.assign(middle, { width: width * 2, height: height * 2 });
      gl.bindTexture(gl.TEXTURE_2D, middle.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, middle.width, middle.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, middle.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, middle.texture, 0);
    }
    // 1 × → 2 × into the middle texture, rows from the top as in the source.
    gl.bindFramebuffer(gl.FRAMEBUFFER, middle.framebuffer);
    gl.viewport(0, 0, middle.width, middle.height);
    gl.bindTexture(gl.TEXTURE_2D, this.source);
    gl.uniform2i(this.uniforms.size, width, height);
    gl.uniform1i(this.uniforms.outHeight, middle.height);
    gl.uniform1i(this.uniforms.flip, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 2 × → 4 × onto the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, middle.texture);
    gl.uniform2i(this.uniforms.size, middle.width, middle.height);
    gl.uniform1i(this.uniforms.outHeight, this.canvas.height);
    gl.uniform1i(this.uniforms.flip, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
