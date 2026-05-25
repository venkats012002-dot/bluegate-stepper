'use client';

import { useEffect, useRef } from 'react';

const GLYPHS = ['अ','आ','इ','ई','उ','ऊ','ऋ','ॠ','ऌ','ए','ऐ','ओ','औ'];
const ATLAS_CELL = 128;

export interface ShaderConfig {
  cols: number;
  scale: number;          // 0..1 (fraction of canvas)
  brightness: number;     // -0.5..0.5
  contrast: number;       // 0.2..2.2
  windStrength: number;   // 0..3
  falloffRadius: number;  // px (CSS)
  heaviness: number;      // 0..1
}

const DEFAULTS: ShaderConfig = {
  cols: 60,
  scale: 0.62,
  brightness: -36 / 200,
  contrast: 112 / 100,
  windStrength: 25 / 100,
  falloffRadius: 40,
  heaviness: 23 / 100,
};

interface Cell {
  gx: number; gy: number;
  x: number; y: number;
  vx: number; vy: number;
  density: number;
  state: 'grid' | 'regen';
  regenTimer: number;
  flickerPhase: number;
  flickerRate: number;
  flickerOffset: number;
  alpha: number;
}

interface Particle {
  x: number; y: number;
  vx: number; vy: number;
  glyph: number;
  alpha: number;
}

interface ShaderHandle {
  dispose: () => void;
}

function startShader(
  canvas: HTMLCanvasElement,
  svgString: string,
  config: ShaderConfig,
  fontFamily: string,
): ShaderHandle {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: false,
    antialias: true,
  });
  if (!gl) return { dispose: () => {} };

  const cssW = canvas.clientWidth || parseFloat(canvas.style.width) || canvas.width;
  const cssH = canvas.clientHeight || parseFloat(canvas.style.height) || canvas.height;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(cssW * dpr);
  canvas.height = Math.floor(cssH * dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);

  const state = {
    cellW: 0, cellH: 0,
    gridCols: 0, gridRows: 0,
    cells: null as Cell[] | null,
    particles: [] as Particle[],
    mouseX: -9999, mouseY: -9999,
    mouseVX: 0, mouseVY: 0,
    lastMouseX: -9999, lastMouseY: -9999,
    svgCanvas: null as HTMLCanvasElement | null,
    svgData: null as Uint8ClampedArray | null,
    atlasTexture: null as WebGLTexture | null,
  };

  const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v;

  async function buildGlyphAtlas() {
    await document.fonts.load(`500 ${ATLAS_CELL * 0.74}px ${fontFamily}`);
    await document.fonts.ready;

    const size = ATLAS_CELL;
    const densities: { idx: number; ink: number }[] = [];

    for (let i = 0; i < GLYPHS.length; i++) {
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.font = `500 ${size * 0.74}px ${fontFamily}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(GLYPHS[i], size / 2, size / 2 + size * 0.04);
      const data = ctx.getImageData(0, 0, size, size).data;
      let ink = 0;
      for (let p = 3; p < data.length; p += 4) ink += data[p];
      densities.push({ idx: i, ink });
    }
    densities.sort((a, b) => a.ink - b.ink);
    const sortedIdx = densities.map(d => d.idx);

    const atlas = document.createElement('canvas');
    atlas.width = size * GLYPHS.length;
    atlas.height = size;
    const ctx = atlas.getContext('2d')!;
    ctx.font = `500 ${size * 0.74}px ${fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    for (let i = 0; i < GLYPHS.length; i++) {
      ctx.fillText(GLYPHS[sortedIdx[i]], i * size + size / 2, size / 2 + size * 0.04);
    }
    return atlas;
  }

  function rasterizeSVG(svg: string, w: number, h: number): Promise<HTMLCanvasElement> {
    return new Promise((resolve, reject) => {
      const blob = new Blob([svg], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d')!;
        const srcW = img.width || 250;
        const srcH = img.height || 250;
        const srcAspect = srcW / srcH;
        const maxW = w * config.scale;
        const maxH = h * config.scale;
        let drawW: number, drawH: number;
        if (srcAspect > maxW / maxH) {
          drawW = maxW; drawH = drawW / srcAspect;
        } else {
          drawH = maxH; drawW = drawH * srcAspect;
        }
        const dx = (w - drawW) / 2;
        const dy = (h - drawH) / 2;
        ctx.drawImage(img, dx, dy, drawW, drawH);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('SVG load failed')); };
      img.src = url;
    });
  }

  async function ensureSVGRaster() {
    const raster = await rasterizeSVG(svgString, canvas.width, canvas.height);
    state.svgCanvas = raster;
    state.svgData = raster.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  }

  function buildGrid() {
    const w = canvas.width;
    const h = canvas.height;
    const cellW = w / config.cols;
    const cellH = cellW * 1.35;
    const gridCols = config.cols;
    const gridRows = Math.ceil(h / cellH) + 1;
    state.cellW = cellW; state.cellH = cellH;
    state.gridCols = gridCols; state.gridRows = gridRows;

    const cells: Cell[] = new Array(gridCols * gridRows);
    const data = state.svgData;
    const now = performance.now();

    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < gridCols; c++) {
        const px = (c + 0.5) * cellW;
        const py = (r + 0.5) * cellH;
        let density = 0;
        if (data) {
          const sx = Math.max(0, Math.floor(px - cellW * 0.25));
          const ex = Math.min(w - 1, Math.floor(px + cellW * 0.25));
          const sy = Math.max(0, Math.floor(py - cellH * 0.25));
          const ey = Math.min(h - 1, Math.floor(py + cellH * 0.25));
          let sum = 0, count = 0;
          const stepX = Math.max(1, Math.floor((ex - sx) / 3));
          const stepY = Math.max(1, Math.floor((ey - sy) / 3));
          for (let yy = sy; yy <= ey; yy += stepY) {
            for (let xx = sx; xx <= ex; xx += stepX) {
              sum += data[(yy * w + xx) * 4 + 3];
              count++;
            }
          }
          density = count > 0 ? (sum / count) / 255 : 0;
        }
        cells[r * gridCols + c] = {
          gx: px, gy: py, x: px, y: py,
          vx: 0, vy: 0, density,
          state: 'grid', regenTimer: 0,
          flickerPhase: now - Math.random() * 400,
          flickerRate: 90 + Math.random() * 260,
          flickerOffset: 0,
          alpha: density > 0.04 ? 1 : 0,
        };
      }
    }
    state.cells = cells;
  }

  const vsSrc = `#version 300 es
  precision highp float;
  layout(location=0) in vec2 a_corner;
  layout(location=1) in vec2 a_pos;
  layout(location=2) in float a_glyph;
  layout(location=3) in float a_alpha;
  uniform vec2 u_resolution;
  uniform vec2 u_cellSize;
  uniform float u_numGlyphs;
  out vec2 v_uv;
  out float v_alpha;
  void main(){
    vec2 pix = a_pos + a_corner * u_cellSize;
    vec2 clip = (pix / u_resolution) * 2.0 - 1.0;
    clip.y = -clip.y;
    gl_Position = vec4(clip, 0.0, 1.0);
    float u = (a_corner.x + 0.5 + a_glyph) / u_numGlyphs;
    float v = (a_corner.y + 0.5);
    v_uv = vec2(u, v);
    v_alpha = a_alpha;
  }`;
  const fsSrc = `#version 300 es
  precision highp float;
  in vec2 v_uv;
  in float v_alpha;
  uniform sampler2D u_atlas;
  uniform vec3 u_color;
  out vec4 outColor;
  void main(){
    vec4 t = texture(u_atlas, v_uv);
    float a = t.a * v_alpha;
    outColor = vec4(u_color * a, a);
  }`;

  function compile(src: string, type: number) {
    const s = gl!.createShader(type)!;
    gl!.shaderSource(s, src); gl!.compileShader(s);
    if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) {
      const info = gl!.getShaderInfoLog(s);
      throw new Error(`Shader compile: ${info}`);
    }
    return s;
  }
  const vs = compile(vsSrc, gl.VERTEX_SHADER);
  const fs = compile(fsSrc, gl.FRAGMENT_SHADER);
  const program = gl.createProgram()!;
  gl.attachShader(program, vs); gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Link: ${gl.getProgramInfoLog(program)}`);
  }

  const uniforms = {
    res: gl.getUniformLocation(program, 'u_resolution'),
    cell: gl.getUniformLocation(program, 'u_cellSize'),
    numGlyphs: gl.getUniformLocation(program, 'u_numGlyphs'),
    color: gl.getUniformLocation(program, 'u_color'),
    atlas: gl.getUniformLocation(program, 'u_atlas'),
  };

  const STRIDE = 4;
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);

  const quadBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5,
  ]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const instanceBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
  const F = 4;
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE * F, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, STRIDE * F, 2 * F);
  gl.vertexAttribDivisor(2, 1);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STRIDE * F, 3 * F);
  gl.vertexAttribDivisor(3, 1);
  gl.bindVertexArray(null);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  function uploadAtlas(atlasCanvas: HTMLCanvasElement) {
    if (state.atlasTexture) gl!.deleteTexture(state.atlasTexture);
    const tex = gl!.createTexture()!;
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, atlasCanvas);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    state.atlasTexture = tex;
  }

  function cellGlyphIndex(cell: Cell) {
    const N = GLYPHS.length;
    let d = cell.density;
    d = d + config.brightness;
    d = 0.5 + (d - 0.5) * config.contrast;
    d = clamp(d, 0, 1);
    let idx = Math.floor(d * (N - 1) + 0.5);
    idx = clamp(idx + cell.flickerOffset, 0, N - 1);
    return idx;
  }

  function detachCell(cell: Cell, mvx: number, mvy: number) {
    cell.state = 'regen';
    cell.regenTimer = 1.0 + Math.random() * 1.0;
    state.particles.push({
      x: cell.x, y: cell.y,
      vx: cell.vx * 0.4 + mvx * 0.35 + (Math.random() - 0.5) * 120,
      vy: cell.vy * 0.4 + mvy * 0.35 + Math.random() * 80,
      glyph: cellGlyphIndex(cell), alpha: 1,
    });
    cell.vx = 0; cell.vy = 0; cell.x = cell.gx; cell.y = cell.gy; cell.alpha = 0;
  }

  function updateCells(dt: number, now: number) {
    if (!state.cells) return;
    const radius = config.falloffRadius * dpr;
    const radius2 = radius * radius;
    const mx = state.mouseX, my = state.mouseY;
    const mvx = state.mouseVX, mvy = state.mouseVY;
    const cursorSpeed = Math.hypot(mvx, mvy);
    const wind = config.windStrength;
    const detachThreshold = 1200;

    for (let i = 0; i < state.cells.length; i++) {
      const cell = state.cells[i];
      if (cell.density < 0.04) continue;
      if (cell.state === 'regen') {
        cell.regenTimer -= dt;
        if (cell.regenTimer <= 0) {
          cell.state = 'grid';
          cell.x = cell.gx; cell.y = cell.gy; cell.vx = 0; cell.vy = 0;
        }
        continue;
      }
      if (mx > -9000) {
        const dx = cell.gx - mx;
        const dy = cell.gy - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < radius2) {
          const d = Math.sqrt(d2) + 0.0001;
          const falloff = 1 - d / radius;
          const f2 = falloff * falloff;
          const nx = dx / d, ny = dy / d;
          const pushForce = (200 + cursorSpeed * 0.6) * f2 * wind;
          cell.vx += nx * pushForce * dt;
          cell.vy += ny * pushForce * dt;
          cell.vx += mvx * f2 * wind * 0.04 * dt;
          cell.vy += mvy * f2 * wind * 0.04 * dt;
          const gust = cursorSpeed * f2 * wind;
          if (gust > detachThreshold && falloff > 0.25) {
            detachCell(cell, mvx, mvy);
            continue;
          }
        }
      }
      const sx = cell.gx - cell.x;
      const sy = cell.gy - cell.y;
      cell.vx += sx * 35 * dt;
      cell.vy += sy * 35 * dt;
      const damp = Math.pow(0.04, dt);
      cell.vx *= damp; cell.vy *= damp;
      cell.x += cell.vx * dt; cell.y += cell.vy * dt;
      if (now - cell.flickerPhase > cell.flickerRate) {
        cell.flickerPhase = now;
        const r = Math.random();
        cell.flickerOffset = r < 0.33 ? -1 : r > 0.66 ? 1 : 0;
      }
      if (cell.alpha < 1) cell.alpha = Math.min(1, cell.alpha + dt * 2.2);
    }
  }

  function updateParticles(dt: number) {
    const gravity = 1600;
    const limit = canvas.height + state.cellH * 2;
    const vDrag = Math.exp(-config.heaviness * 4.6 * dt);
    const hDrag = Math.pow(0.3, dt);
    const out: Particle[] = [];
    for (const p of state.particles) {
      p.vy += gravity * dt;
      p.vy *= vDrag;
      p.vx *= hDrag;
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.y < limit) out.push(p);
    }
    state.particles = out;
  }

  function render() {
    if (!gl) return;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!state.cells || !state.atlasTexture) return;

    let total = 0;
    for (let i = 0; i < state.cells.length; i++) {
      const c = state.cells[i];
      if (c.density < 0.04) continue;
      if (c.state !== 'grid') continue;
      if (c.alpha <= 0.01) continue;
      total++;
    }
    total += state.particles.length;
    if (total === 0) return;

    const data = new Float32Array(total * STRIDE);
    let off = 0;
    for (let i = 0; i < state.cells.length; i++) {
      const c = state.cells[i];
      if (c.density < 0.04) continue;
      if (c.state !== 'grid') continue;
      if (c.alpha <= 0.01) continue;
      data[off++] = c.x; data[off++] = c.y;
      data[off++] = cellGlyphIndex(c); data[off++] = c.alpha;
    }
    for (const p of state.particles) {
      data[off++] = p.x; data[off++] = p.y;
      data[off++] = p.glyph; data[off++] = p.alpha;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.useProgram(program);
    gl.uniform2f(uniforms.res, canvas.width, canvas.height);
    gl.uniform2f(uniforms.cell, state.cellW * 1.05, state.cellH * 1.05);
    gl.uniform1f(uniforms.numGlyphs, GLYPHS.length);
    gl.uniform3f(uniforms.color, 0.91, 0.91, 0.91);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.atlasTexture);
    gl.uniform1i(uniforms.atlas, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, total);
    gl.bindVertexArray(null);
  }

  // --- Mouse on canvas itself ---
  function onMouseMove(e: MouseEvent) {
    const rect = canvas.getBoundingClientRect();
    state.mouseX = (e.clientX - rect.left) * dpr;
    state.mouseY = (e.clientY - rect.top) * dpr;
  }
  function onMouseLeave() {
    state.mouseX = -9999; state.mouseY = -9999;
  }
  canvas.addEventListener('mousemove', onMouseMove);
  canvas.addEventListener('mouseleave', onMouseLeave);

  let rafId = 0;
  let lastT = performance.now();
  let disposed = false;

  function frame() {
    if (disposed) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (state.lastMouseX > -9000 && state.mouseX > -9000) {
      state.mouseVX = (state.mouseX - state.lastMouseX) / Math.max(dt, 0.001);
      state.mouseVY = (state.mouseY - state.lastMouseY) / Math.max(dt, 0.001);
    } else {
      state.mouseVX = 0; state.mouseVY = 0;
    }
    state.lastMouseX = state.mouseX; state.lastMouseY = state.mouseY;
    updateCells(dt, now);
    updateParticles(dt);
    render();
    rafId = requestAnimationFrame(frame);
  }

  (async () => {
    try {
      const atlas = await buildGlyphAtlas();
      if (disposed) return;
      uploadAtlas(atlas);
      await ensureSVGRaster();
      if (disposed) return;
      buildGrid();
      rafId = requestAnimationFrame(frame);
    } catch (e) {
      console.error('shader init failed', e);
    }
  })();

  return {
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      if (state.atlasTexture) gl.deleteTexture(state.atlasTexture);
      gl.deleteBuffer(quadBuf);
      gl.deleteBuffer(instanceBuf);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

export interface AsciiShaderProps {
  width: number;
  height: number;
  svg: string;
  fontFamily: string;
  config?: Partial<ShaderConfig>;
  style?: React.CSSProperties;
  className?: string;
}

export function AsciiShader({ width, height, svg, fontFamily, config, style, className }: AsciiShaderProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const finalConfig: ShaderConfig = { ...DEFAULTS, ...config };
    const ctrl = startShader(canvas, svg, finalConfig, fontFamily);
    return () => ctrl.dispose();
  }, [svg, width, height, fontFamily, config]);

  return (
    <canvas
      ref={ref}
      style={{ width, height, display: 'block', ...style }}
      className={className}
    />
  );
}
