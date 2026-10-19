/**
 * ASCII post-processing pass.
 * Adapted from egorshest/webgl-ascii-hero (MIT, © 2025): https://github.com/egorshest/webgl-ascii-hero
 * Changes: state lives on the instance instead of module globals, unused CRT/glitch/wave options are
 * removed, glyph colour is a slowly drifting ramp through the brand palette, and a `reveal` uniform
 * fades characters in from the centre.
 */
import { BlendFunction, Effect } from 'postprocessing'
import { CanvasTexture, ClampToEdgeWrapping, Color, LinearFilter, Uniform, Vector2, Vector3 } from 'three'
import type { WebGLRenderer, WebGLRenderTarget } from 'three'

// Sparse → dense, so brightness maps onto visual weight.
const GLYPHS = ['.', ':', '-', '=', '+', '*', '#', '%', '@', '0', 'O', 'N', 'M', 'W', 'B', 'X']

function glyphAtlas(chars: string[], size = 64) {
  const canvas = document.createElement('canvas')
  canvas.width = size * chars.length
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#fff'
  ctx.font = `${size - 2}px "DM Mono", ui-monospace, monospace`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  chars.forEach((c, i) => ctx.fillText(c, i * size + size / 2, size / 2))
  const tex = new CanvasTexture(canvas)
  tex.minFilter = tex.magFilter = LinearFilter
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping
  return tex
}

const fragmentShader = /* glsl */ `
uniform float cellSize;
uniform float time;
uniform vec2 resolution;
uniform vec2 mousePos;
uniform float mouseGlowRadius;
uniform float mouseGlowIntensity;
uniform float contrastAdjust;
uniform float reveal;
uniform sampler2D glyphAtlas;
uniform float glyphTiles;
uniform vec3 bgColor;

// Brand palette: periwinkle, lilac, pink, peach, sky — and back to periwinkle so the ramp loops.
const vec3 P0 = vec3(0.4235, 0.4941, 0.8824);
const vec3 P1 = vec3(0.7765, 0.5333, 0.9216);
const vec3 P2 = vec3(0.9843, 0.6353, 0.8157);
const vec3 P3 = vec3(1.0000, 0.7686, 0.6431);
const vec3 P4 = vec3(0.5725, 0.7255, 0.8902);

vec3 ramp(float t) {
  float x = fract(t) * 5.0;
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  if (x < 1.0) return mix(P0, P1, f);
  if (x < 2.0) return mix(P1, P2, f);
  if (x < 3.0) return mix(P2, P3, f);
  if (x < 4.0) return mix(P3, P4, f);
  return mix(P4, P0, f);
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec2 cellCount = resolution / cellSize;
  vec2 cellCoord = floor(uv * cellCount);
  vec2 cellUV = (cellCoord + 0.5) / cellCount;
  vec4 cellColor = texture(inputBuffer, cellUV);

  // Background detection uses raw luminance so empty space stays empty.
  float rawLum = dot(cellColor.rgb, vec3(0.299, 0.587, 0.114));
  vec3 c = (cellColor.rgb - 0.5) * contrastAdjust + 0.5;
  // Not inverted (unlike the original): on a dark page, lit faces should read as dense, bright glyphs.
  float brightness = dot(c, vec3(0.299, 0.587, 0.114));
  // Gamma < 1 spreads mid-tones across more glyphs so faces show a gradient, not a wall of X.
  float glyphB = clamp(pow(brightness, 1.35) * 1.1, 0.0, 1.0);

  // Intro: characters appear in a ring growing from the centre.
  vec2 centred = (uv - 0.5) * vec2(resolution.x / resolution.y, 1.0);
  float ring = smoothstep(reveal * 1.2, reveal * 1.2 - 0.15, length(centred));

  float charValue = 0.0;
  if (rawLum >= 0.06 && brightness >= 0.04) {
    float tile = clamp(floor(glyphB * glyphTiles), 0.0, glyphTiles - 1.0);
    vec2 local = fract(uv * cellCount) * 0.96 + 0.02;
    charValue = texture(glyphAtlas, vec2((tile + local.x) / glyphTiles, local.y)).r;
  }

  // Colour drifts with position, lighting and time, so the object looks like it is catching coloured light.
  float t = brightness * 0.35 + uv.x * 0.45 + uv.y * 0.15 + time * 0.045;
  vec3 col = ramp(t) * charValue * ring * (0.65 + 0.35 * smoothstep(0.2, 0.9, brightness)) * 1.15;

  vec2 px = uv * resolution;
  float glow = exp(-length(px - mousePos) / mouseGlowRadius) * mouseGlowIntensity;
  col += P3 * glow * charValue;

  // Soft halo behind the object, fading to exactly bgColor at the canvas edge.
  float halo = smoothstep(0.5, 0.0, length(centred)) * 0.07;
  outputColor = vec4(bgColor + ramp(time * 0.03) * halo + col, 1.0);
}
`

export interface AsciiOptions {
  cellSize: number
  /** Must match the CSS background behind the canvas so the edges are invisible. */
  background: string
  contrast: number
}

export class AsciiEffect extends Effect {
  readonly resolution = new Vector2(1, 1)
  readonly mouse = new Vector2(-9999, -9999)
  private atlas: CanvasTexture
  private clock = 0
  private revealTarget = 1
  /** Seconds the intro reveal takes; 0 skips it (reduced motion). */
  revealDuration = 1.6

  constructor({ cellSize, background, contrast }: AsciiOptions) {
    const atlas = glyphAtlas(GLYPHS)
    const bg = new Color(background)
    super('AsciiEffect', fragmentShader, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform>([
        ['cellSize', new Uniform(cellSize)],
        ['time', new Uniform(0)],
        ['resolution', new Uniform(new Vector2(1, 1))],
        ['mousePos', new Uniform(new Vector2(-9999, -9999))],
        ['mouseGlowRadius', new Uniform(150)],
        ['mouseGlowIntensity', new Uniform(0.9)],
        ['contrastAdjust', new Uniform(contrast)],
        ['reveal', new Uniform(0)],
        ['glyphAtlas', new Uniform(atlas)],
        ['glyphTiles', new Uniform(GLYPHS.length)],
        ['bgColor', new Uniform(new Vector3(bg.r, bg.g, bg.b))],
      ]),
    })
    this.atlas = atlas
  }

  update(_renderer: WebGLRenderer, _input: WebGLRenderTarget, dt = 0) {
    const u = this.uniforms
    const reveal = u.get('reveal')!
    reveal.value = this.revealDuration <= 0
      ? this.revealTarget
      : Math.min(this.revealTarget, reveal.value + dt / this.revealDuration)
    this.clock += dt
    u.get('time')!.value = this.clock
    ;(u.get('resolution')!.value as Vector2).copy(this.resolution)
    // Mouse glow follows the pointer with easing rather than snapping.
    const m = u.get('mousePos')!.value as Vector2
    if (m.x < -9000 || this.mouse.x < -9000) m.copy(this.mouse)
    else m.lerp(this.mouse, Math.min(1, dt * 10))
  }

  dispose() {
    this.atlas.dispose()
    super.dispose()
  }
}
