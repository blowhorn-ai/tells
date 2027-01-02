/**
 * Gooey Delete Confirm - Originkit component ported to vanilla JS
 * Original: https://www.originkit.dev/functional/gooey-delete-confirm
 * License: https://www.originkit.dev/docs/licensing
 * Ported for Blowhorn Tells compare page: no React, no Framer, no external fonts, brand tokens only.
 *
 * Tells compare-page trial: reused as-is except the integration points the
 * compare page needs - size comes from the --gooey-size CSS variable, colours
 * are read from inside the (cream) card, there is no demo auto-cycle, and a
 * confirmed delete dispatches a `gooey-delete-confirm` event on the mount.
 */

(() => {
  'use strict';

  // ── PARAMS (all timing/easing in one object, like the original) ──
  const PARAMS = {
    // Layout
    pillRatio: 217,   // pill width as % of size
    gap: 46,          // gap between pills as % of size
    stageHeight: 140, // stage height as % of size (expanded state)
    offsetY: 0,       // vertical offset

    // Timing (ms)
    collapseMs: 500,
    idleMs: 150,
    hoverMs: 400,
    expandMs: 900,
    openHoldMs: 150,
    cancelHoverMs: 350,
    phaseMs: 75,
    resumeMs: 2500,

    // Easing (cubic-bezier control points, 0-100)
    easeX1: 30,
    easeY1: 40,
    easeX2: 20,

    // Visual
    restGoo: 25,      // goo at rest as %
    bulge: 3,         // bulge as %
    squash: 3,        // press squash as %
    pull: 4,          // cursor pull as %
    hover: 50,        // hover highlight as %
    borderWidth: 3.57, // border width as % of size (1px at the 28px reference)
    shade: 30,        // shade factor
    highlight: 60,    // highlight factor
    shadowAlpha: 8,   // shadow alpha %
    shadowY: 5,       // shadow Y offset
    shadowBlur: 14,   // shadow blur
    iconSize: 62,     // trash icon size as %
    iconStroke: 7,    // trash icon stroke as %

    // Colors (overridden at runtime from brand tokens)
    // pillColor, topColor, edgeColor, cancelColor, cancelHoverColor, circleTint, confirmTint
  };

  // ── Helpers ──
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const seg = (u, a, b) => clamp((u - a) / (b - a), 0, 1);
  const smooth = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  // Cubic-bezier easing (x1,y1,x2,y2 in 0-1)
  function makeBezier(x1, y1, x2, y2) {
    const bx = t => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
    const by = t => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
    return x => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let lo = 0, hi = 1;
      for (let i = 0; i < 22; i++) {
        const mid = (lo + hi) / 2;
        if (bx(mid) < x) lo = mid; else hi = mid;
      }
      return by((lo + hi) / 2);
    };
  }

  function openState(u, fa, fb, E) {
    return {
      pa: fa + (1 - fa) * E(seg(u, 0.15, 1)),
      pb: fb + (1 - fb) * E(seg(u, 0, 0.8)),
    };
  }
  function closeState(u, fa, fb, E) {
    return {
      pa: fa * (1 - E(seg(u, 0.05, 1))),
      pb: fb * (1 - E(seg(u, 0, 0.45))),
    };
  }

  // Stadium SDF (2D canvas fallback)
  function sdStadium(px, py, s) {
    const r = Math.min(s.hw, s.hh);
    const qx = Math.abs(px - s.cx) - s.hw + r;
    const qy = Math.abs(py - s.cy) - s.hh + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  }

  function stadiumPath(ctx, s) {
    const r = Math.min(s.hw, s.hh);
    const x = s.cx - s.hw;
    const y = s.cy - s.hh;
    const w = s.hw * 2;
    const h = s.hh * 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(x + r, y + h);
    ctx.arc(x + r, y + r, r, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.closePath();
  }

  // ── WebGL shader (ported from original FRAG) ──
  const VERT = `
    attribute vec2 aPos;
    void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
  `;

  const FRAG = `
    precision highp float;
    uniform vec2 uRes;
    uniform vec4 uA;
    uniform vec4 uB;
    uniform float uK;
    uniform vec3 uColA;
    uniform vec3 uColB;
    uniform vec3 uTop;
    uniform vec3 uTopB;
    uniform vec3 uEdge;
    uniform vec4 uBg;
    uniform float uBorder;
    uniform vec3 uShadow;
    uniform vec2 uLook;

    float sdStadium(vec2 p, vec4 s) {
      float r = min(s.z, s.w);
      vec2 q = abs(p - s.xy) - s.zw + r;
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    vec2 field(vec2 p) {
      float d1 = sdStadium(p, uA);
      float d2 = sdStadium(p, uB);
      float k = max(uK, 0.001);
      float h = clamp(0.5 + 0.5 * (d2 - d1) / k, 0.0, 1.0);
      float d = mix(d2, d1, h) - k * h * (1.0 - h);
      return vec2(d, h);
    }

    void main() {
      vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
      vec2 f = field(p);
      float d = f.x;
      vec3 base = mix(uColB, uColA, f.y);
      vec3 topC = mix(uTopB, uTop, f.y);
      float hh = max(mix(uB.w, uA.w, f.y), 1.0);
      float cy = mix(uB.y, uA.y, f.y);
      float ny = (p.y - cy) / hh;

      vec3 col = mix(base, topC, (1.0 - smoothstep(-0.95, 0.1, ny)) * 0.6);
      float rim = 1.0 - smoothstep(0.0, 0.35 * hh, -d);
      float lower = smoothstep(-0.2, 1.0, ny);
      col *= 1.0 - uLook.x * 0.16 * rim * lower;
      float band = uBorder + 2.0 * max(uBorder, 1.0);
      float hl = (1.0 - smoothstep(uBorder, band, -d)) * (1.0 - smoothstep(-0.8, 0.0, ny));
      col = mix(col, vec3(1.0), clamp(hl * uLook.y * 0.8, 0.0, 1.0));
      float bm = 1.0 - smoothstep(uBorder - 0.5, uBorder + 0.5, -d);
      col = mix(col, uEdge, bm * step(0.01, uBorder));

      float a = clamp(0.5 - d, 0.0, 1.0);

      float ds = field(p - vec2(0.0, uShadow.x)).x;
      float blurR = max(uShadow.y, 1.0);
      float sh = uShadow.z * (1.0 - smoothstep(-blurR * 0.5, blurR, ds));
      float bga = uBg.a;
      vec3 bgPre = uBg.rgb * (1.0 - sh) * bga;
      float bgOut = bga + (1.0 - bga) * sh;

      gl_FragColor = vec4(col * a + bgPre * (1.0 - a), a + bgOut * (1.0 - a));
    }
  `;

  const UNIFORMS = [
    'uRes', 'uA', 'uB', 'uK', 'uColA', 'uColB', 'uTop', 'uTopB',
    'uEdge', 'uBg', 'uBorder', 'uShadow', 'uLook'
  ];

  function parseColor(input, fallback) {
    if (typeof input !== 'string') return fallback;
    let s = input.trim();
    // Handle CSS var() with fallback
    const v = s.match(/^var\([^,]+,\s*(.+)\)$/);
    if (v) s = v[1].trim();
    if (s === 'transparent') return [0, 0, 0, 0];
    if (s[0] === '#') {
      let h = s.slice(1);
      if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('');
      if (h.length === 6) h += 'ff';
      if (h.length !== 8) return fallback;
      const n = parseInt(h, 16);
      if (isNaN(n)) return fallback;
      return [
        ((n >>> 24) & 255) / 255,
        ((n >>> 16) & 255) / 255,
        ((n >>> 8) & 255) / 255,
        (n & 255) / 255,
      ];
    }
    const m = s.match(/rgba?\(([^)]+)\)/i);
    if (m) {
      const parts = m[1].split(/[\s,\/]+/).filter(Boolean);
      if (parts.length >= 3) {
        let a = parts.length > 3 ? parseFloat(parts[3]) : 1;
        if (parts[3] && parts[3].includes('%')) a /= 100;
        return [
          parseFloat(parts[0]) / 255,
          parseFloat(parts[1]) / 255,
          parseFloat(parts[2]) / 255,
          clamp(isNaN(a) ? 1 : a, 0, 1),
        ];
      }
    }
    return fallback;
  }

  const mix3 = (a, b, t) => [
    lerp(a[0], b[0], t),
    lerp(a[1], b[1], t),
    lerp(a[2], b[2], t),
  ];

  const cssOf = c => `rgba(${Math.round(clamp(c[0], 0, 1) * 255)},${Math.round(clamp(c[1], 0, 1) * 255)},${Math.round(clamp(c[2], 0, 1) * 255)},${c.length > 3 ? clamp(c[3], 0, 1) : 1})`;

  function initGL(canvas) {
    try {
      const gl = canvas.getContext('webgl', {
        premultipliedAlpha: true,
        antialias: false,
        alpha: true,
      });
      if (!gl) return null;
      const compile = (type, src) => {
        const s = gl.createShader(type);
        if (!s) throw new Error('createShader failed');
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed');
        return s;
      };
      const prog = gl.createProgram();
      if (!prog) throw new Error('createProgram failed');
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link failed');
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      const loc = {};
      for (const n of UNIFORMS) {
        const l = gl.getUniformLocation(prog, n);
        if (l === null) throw new Error(`Missing uniform ${n}`);
        loc[n] = l;
      }
      return { gl, prog, loc };
    } catch (e) {
      console.warn('GooeyDeleteConfirm: WebGL unavailable', e);
      return null;
    }
  }

  function drawLabel(ctx, text, x, y, px, color, alpha, blurPx, family, weight, spacing, maxW) {
    if (alpha <= 0.003 || px < 1 || !text) return;
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.filter = blurPx > 0.3 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
    ctx.font = `${weight} ${px}px ${family}`;
    try { ctx.letterSpacing = spacing; } catch {}
    const w = ctx.measureText(text).width;
    if (w > maxW && maxW > 0) {
      px *= maxW / w;
      ctx.font = `${weight} ${px}px ${family}`;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color;
    const m = ctx.measureText('H');
    const asc = m.actualBoundingBoxAscent || px * 0.72;
    const desc = m.actualBoundingBoxDescent || 0;
    ctx.fillText(text, x, y + (asc - desc) / 2);
    ctx.restore();
  }

  function drawTrash(ctx, x, y, s, color, alpha, blurPx, slat) {
    if (alpha <= 0.003 || s < 1) return;
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.filter = blurPx > 0.3 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
    ctx.fillStyle = color;
    const w = s * 0.84;
    const top = y - s / 2;
    const hw = w * 0.38;
    const hh = s * 0.12;
    const t = s * 0.075;
    ctx.beginPath();
    ctx.rect(x - hw / 2, top, hw, hh + t);
    ctx.rect(x - hw / 2 + t, top + t, hw - 2 * t, hh);
    ctx.fill('evenodd');
    const lidY = top + hh;
    const lidH = s * 0.13;
    ctx.beginPath();
    const r = lidH * 0.35;
    ctx.moveTo(x - w / 2 + r, lidY);
    ctx.lineTo(x + w / 2 - r, lidY);
    ctx.arcTo(x + w / 2, lidY, x + w / 2, lidY + r, r);
    ctx.lineTo(x + w / 2, lidY + lidH - r);
    ctx.arcTo(x + w / 2, lidY + lidH, x + w / 2 - r, lidY + lidH, r);
    ctx.lineTo(x - w / 2 + r, lidY + lidH);
    ctx.arcTo(x - w / 2, lidY + lidH, x - w / 2, lidY + lidH - r, r);
    ctx.lineTo(x - w / 2, lidY + r);
    ctx.arcTo(x - w / 2, lidY, x - w / 2 + r, lidY, r);
    ctx.closePath();
    ctx.fill();
    const bTop = lidY + lidH + s * 0.05;
    const bBot = y + s / 2;
    const tw = w * 0.8;
    const bw = w * 0.66;
    const rb = s * 0.08;
    ctx.beginPath();
    ctx.moveTo(x - tw / 2, bTop);
    ctx.lineTo(x + tw / 2, bTop);
    ctx.lineTo(x + bw / 2, bBot - rb);
    ctx.quadraticCurveTo(x + bw / 2, bBot, x + bw / 2 - rb, bBot);
    ctx.lineTo(x - bw / 2 + rb, bBot);
    ctx.quadraticCurveTo(x - bw / 2, bBot, x - bw / 2, bBot - rb);
    ctx.closePath();
    const sw = Math.max(0.5, s * slat);
    const sTop = bTop + s * 0.1;
    const sH = Math.max(0, bBot - bTop - s * 0.2);
    for (const dx of [-w * 0.17, 0, w * 0.17]) ctx.rect(x + dx - sw / 2, sTop, sw, sH);
    ctx.fill('evenodd');
    ctx.restore();
  }

  // ── Read brand tokens at runtime ──
  function getToken(name) {
    const root = document.documentElement;
    const val = getComputedStyle(root).getPropertyValue(`--${name}`).trim();
    return val || null;
  }

  function getAllTokens(sourceEl) {
    const root = sourceEl || document.documentElement;
    const style = getComputedStyle(root);
    const tokens = {};
    // Known token names we care about
    const names = [
      'teal-deep', 'charcoal', 'cream',
      'surface', 'surface-raised', 'surface-tint',
      'ink', 'ink-wordmark', 'line-strong'
    ];
    for (const n of names) tokens[n] = style.getPropertyValue(`--${n}`).trim() || null;
    return tokens;
  }

  function resolveFont() {
    // Use the site's display font family from tokens (Bricolage Grotesque)
    // Fall back to system font if not loaded
    return '"Bricolage Grotesque", "Instrument Sans", system-ui, sans-serif';
  }

  // Wait for fonts to be ready. `px` is derived from --gooey-size by the caller.
  async function waitForFonts(family, px) {
    if (document.fonts && document.fonts.ready) {
      try {
        await document.fonts.ready;
        // Also explicitly load the weight we need
        await document.fonts.load(`600 ${px}px ${family}`);
      } catch {}
    }
  }

  // ── Main component ──
  function mountGooeyDeleteConfirm(root) {
    const config = {
      confirmText: root.dataset.confirmText || 'Confirm',
      cancelText: root.dataset.cancelText || 'Cancel',
      speed: parseInt(root.dataset.speed || '50', 10),
    };

    // The one size input: --gooey-size, read from the mount every frame so
    // changing the variable (and only it) rescales the whole effect. The CSS
    // sizes the stage from the same variable; if it is ever missing, recover
    // the size from the stage height ratio instead of a second constant.
    const readSize = () => {
      const parsed = parseFloat(getComputedStyle(root).getPropertyValue('--gooey-size'));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
      return root.offsetHeight > 0 ? root.offsetHeight / (PARAMS.stageHeight / 100) : 0;
    };

    // Colours are re-read from tokens on the mount element every frame (see
    // below), because the mount sits inside the cream card: its tokens are
    // the card's light tokens in both colour schemes, and a theme change
    // while the page is open is picked up on the next frame.

    // Font
    const fontFamily = resolveFont();
    const fontWeight = '600';
    const letterSpacing = '-0.01em';

    const adv = {
      ...PARAMS,
      circleTint: 25,
      confirmTint: 8,
    };

    // State machine. The compare page rests closed (a collapsed trash
    // circle) until activated; there is no demo auto-cycle.
    // DESIGN_SIZE / DESIGN_FONT_SIZE are the reference dimensions the
    // original params were authored at; every rendered length scales by
    // size / DESIGN_SIZE from --gooey-size.
    const DESIGN_SIZE = 196;
    const DESIGN_FONT_SIZE = 48;
    const sim = {
      pa: 0, pb: 0,
      hc: 0, hconf: 0, hb: 0,
      dA: 0, dB: 0,
      over: 0, idle: 0,
      px: 0, py: 0,
      live: { open: false, u: 1, fa: 0, fb: 0 },
      ptr: { x: 0, y: 0, inside: false, down: false },
      gA: null, gB: null,
    };

    // DOM setup. The stage size itself is CSS: width/height are
    // calc(var(--gooey-size) * ratio) in styles.css, matching
    // (2 * pillRatio + gap) / 100 wide and stageHeight / 100 tall here.
    root.style.touchAction = 'manipulation';
    root.style.userSelect = 'none';

    // Canvases - sized to expanded dimensions
    const glCanvas = document.createElement('canvas');
    const ui = document.createElement('canvas');
    ui.className = 'gooey-canvas';
    ui.style.position = 'absolute';
    ui.style.inset = '0';
    ui.style.width = '100%';
    ui.style.height = '100%';
    ui.style.pointerEvents = 'none';
    root.appendChild(ui);

    const ctx = ui.getContext('2d');
    if (!ctx) return;

    // Accessibility: real buttons overlaid (visually hidden text, positioned over canvas pills).
    // Reuse server-rendered buttons when present (unique ids per card); only create
    // replacements for a bare mount element with no buttons in its markup.
    const pillsId = root.id ? `${root.id}-pills` : 'gooey-pills';
    let triggerBtn = root.querySelector('.gooey-trigger');
    if (!triggerBtn) {
      triggerBtn = document.createElement('button');
      triggerBtn.type = 'button';
      triggerBtn.className = 'gooey-trigger';
      triggerBtn.innerHTML = `<span class="visually-hidden">Open delete confirmation</span>`;
      root.appendChild(triggerBtn);
    }
    triggerBtn.type = 'button';
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.setAttribute('aria-controls', pillsId);
    // Keep a server-rendered label (the compare page names its slot).
    if (!triggerBtn.getAttribute('aria-label')) {
      triggerBtn.setAttribute('aria-label', 'Open delete confirmation');
    }
    triggerBtn.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:none;background:none;padding:0;cursor:pointer;';

    let pillsContainer = root.querySelector('.gooey-pills');
    if (!pillsContainer) {
      pillsContainer = document.createElement('div');
      pillsContainer.className = 'gooey-pills';
      pillsContainer.id = pillsId;
      root.appendChild(pillsContainer);
    }
    pillsContainer.id = pillsId;
    pillsContainer.removeAttribute('hidden');
    pillsContainer.style.cssText = 'position:absolute;inset:0;pointer-events:none;display:block;';
    pillsContainer.setAttribute('aria-hidden', 'true');

    let confirmBtn = pillsContainer.querySelector('.gooey-pill--confirm, .gooey-confirm');
    if (!confirmBtn) {
      confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'gooey-pill gooey-pill--confirm gooey-confirm';
      confirmBtn.innerHTML = `<span class="visually-hidden">${config.confirmText}</span>`;
      pillsContainer.appendChild(confirmBtn);
    }
    confirmBtn.type = 'button';
    confirmBtn.style.cssText = 'position:absolute;left:0;top:0;border:none;background:none;padding:0;font:inherit;color:inherit;cursor:pointer;pointer-events:auto;transform-origin:center center;';
    if (!confirmBtn.getAttribute('aria-label')) {
      confirmBtn.setAttribute('aria-label', config.confirmText);
    }

    let cancelBtn = pillsContainer.querySelector('.gooey-pill--cancel, .gooey-cancel');
    if (!cancelBtn) {
      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'gooey-pill gooey-pill--cancel gooey-cancel';
      cancelBtn.innerHTML = `<span class="visually-hidden">${config.cancelText}</span>`;
      pillsContainer.appendChild(cancelBtn);
    }
    cancelBtn.type = 'button';
    cancelBtn.style.cssText = 'position:absolute;left:0;top:0;border:none;background:none;padding:0;font:inherit;color:inherit;cursor:pointer;pointer-events:auto;transform-origin:center center;';
    if (!cancelBtn.getAttribute('aria-label')) {
      cancelBtn.setAttribute('aria-label', config.cancelText);
    }

    // Focus styles and the visually-hidden text live in styles.css
    // (.gooey-delete-confirm :focus-visible, .visually-hidden).

    // Sizing - canvas is expanded dimensions, derived from --gooey-size
    const stageSize = () => {
      const s = readSize();
      return {
        width: Math.max(1, Math.round(s * (2 * adv.pillRatio + adv.gap) / 100)),
        height: Math.max(1, Math.round(s * adv.stageHeight / 100)),
      };
    };
    let W = stageSize().width, H = stageSize().height, dpr = 1, zoom = 1;
    const readZoom = () => {
      const w = root.getBoundingClientRect().width;
      return root.offsetWidth > 0 && w > 0 ? Math.min(2, Math.max(0.1, w / root.offsetWidth)) : 1;
    };
    // Plain static fallback when the expanded stage does not fit the slot
    // head: the canvas is hidden by CSS and the pills become ordinary
    // buttons. The stage is right-aligned in the head, so it fits exactly
    // when the head is at least as wide as the stage.
    const fitHead = root.closest('.compare-slot-head');
    const updateFit = () => {
      const fits = !fitHead || root.offsetWidth === 0 || fitHead.clientWidth >= root.offsetWidth;
      root.classList.toggle('gooey-is-static', !fits);
    };
    const resize = () => {
      const stage = stageSize();
      W = Math.max(1, root.offsetWidth || stage.width);
      H = Math.max(1, root.offsetHeight || stage.height);
      updateFit();
      zoom = readZoom();
      dpr = Math.min(Math.min(2, window.devicePixelRatio || 1) * zoom, 3);
      ui.style.width = `${W * zoom}px`;
      ui.style.height = `${H * zoom}px`;
      ui.style.transform = zoom === 1 ? '' : `scale(${1 / zoom})`;
      for (const c of [glCanvas, ui]) {
        c.width = Math.max(1, Math.round(W * dpr));
        c.height = Math.max(1, Math.round(H * dpr));
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(root);
    if (fitHead) ro.observe(fitHead);

    // WebGL
    const glr = initGL(glCanvas);
    root.dataset.gooeyMounted = 'true';
    root.dataset.gooeyWebgl = glr ? 'true' : 'fallback';

    // Reduced motion
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reduced = !!mq.matches;
    const onMq = () => { reduced = !!mq.matches; };
    mq.addEventListener?.('change', onMq);

    // Hit test
    const hitTest = (x, y) => {
      if (!sim.gA) return null;
      if (sim.pb > 0.5 && sim.gB && sdStadium(x, y, sim.gB) < 0) return 'B';
      if (sdStadium(x, y, sim.gA) < 0) return 'A';
      return null;
    };

    // State transitions
    const syncOpenState = (open) => {
      triggerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      pillsContainer.style.pointerEvents = open ? 'auto' : 'none';
      pillsContainer.setAttribute('aria-hidden', open ? 'false' : 'true');
      root.classList.toggle('gooey-is-open', open);
      confirmBtn.tabIndex = open ? 0 : -1;
      cancelBtn.tabIndex = open ? 0 : -1;
    };

    const startTween = (open) => {
      sim.live = { open, u: 0, fa: sim.pa, fb: sim.pb };
      syncOpenState(open);
    };
    syncOpenState(false);

    // A press already toggles this control on the press itself: pointerdown
    // does it for mouse/touch, and Enter/Space do in onKeyDown below (their
    // preventDefault means no click should follow, but mark anyway in case a
    // browser still sends one). A click follows a real press, so it must not
    // toggle a second time. The mark is refreshed when the pointer is
    // released, so holding the press does not let it expire early, and it
    // expires PRESS_TOGGLE_MS after the press so a press whose click never
    // arrives cannot swallow a later native click.
    const PRESS_TOGGLE_MS = 1000;
    let pressToggleAt = -Infinity;
    let pointerTogglePending = false;
    const markPressToggle = () => { pressToggleAt = performance.now(); };

    // Reset straight to closed (no tween): the compare page hides the
    // control when its slot empties, and the next report in that slot must
    // start with only the trash button. Resetting only syncs the open
    // state, so it never moves focus - except when focus is on Confirm or
    // Cancel, which the reset hides: then move it to the trash button, or
    // to the slot's textarea when the control itself is hidden (the
    // compare page sets `hidden` before resetting, so it is already
    // correct here).
    const resetClosed = () => {
      const pillFocused =
        document.activeElement === confirmBtn || document.activeElement === cancelBtn;
      pointerTogglePending = false;
      pressToggleAt = -Infinity;
      sim.live = { open: false, u: 1, fa: 0, fb: 0 };
      sim.pa = 0;
      sim.pb = 0;
      syncOpenState(false);
      if (pillFocused) {
        if (!root.hidden) triggerBtn.focus();
        else root.closest('.compare-slot')?.querySelector('textarea')?.focus();
      }
    };
    root._gooeyResetClosed = resetClosed;

    const onMove = (e) => {
      // Coordinates relative to the root, whatever element is the target:
      // the invisible Confirm/Cancel buttons overlay the pills when open, so
      // pointermove over them never reaches the trigger button.
      const rect = root.getBoundingClientRect();
      sim.ptr.x = (e.clientX - rect.left) / (zoom || 1);
      sim.ptr.y = (e.clientY - rect.top) / (zoom || 1);
      sim.ptr.inside = true;
      sim.idle = 0;
    };
    const onLeave = () => {
      sim.ptr.inside = false;
    };
    const onDown = (e) => {
      onMove(e);
      sim.ptr.down = true;
      // A new press supersedes any mark left by an earlier one.
      pointerTogglePending = false;
      pressToggleAt = -Infinity;
      const hit = hitTest(sim.ptr.x, sim.ptr.y);
      if (!hit) return;
      if (!sim.live.open && hit === 'A') startTween(true);
      else if (sim.live.open) startTween(false);
      else return;
      pointerTogglePending = true;
      markPressToggle();
    };
    const onUp = (e) => {
      sim.ptr.down = false;
      if (!pointerTogglePending) return;
      pointerTogglePending = false;
      // The click follows the release, so the mark runs from here; a release
      // off the trigger sends no click to it, so drop the mark instead.
      if (!e || triggerBtn.contains(e.target)) markPressToggle();
      else pressToggleAt = -Infinity;
    };

    // Keyboard accessibility: Enter/Space on the trigger opens (focus moves
    // to Cancel, the safe default); Escape anywhere in the mount closes and
    // returns focus to the trigger, changing nothing.
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && sim.live.open) {
        e.preventDefault();
        pressToggleAt = -Infinity;
        startTween(false);
        triggerBtn.focus();
      } else if (e.target === triggerBtn && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        if (!sim.live.open) {
          startTween(true);
          cancelBtn.focus();
        } else {
          startTween(false);
        }
        markPressToggle();
      }
    };

    triggerBtn.addEventListener('pointerenter', onMove);
    triggerBtn.addEventListener('pointermove', onMove);
    triggerBtn.addEventListener('pointerleave', onLeave);
    // The overlay pill buttons sit above the trigger when open; track the
    // pointer at the root so hovering Cancel still registers (it bubbles here).
    root.addEventListener('pointerenter', onMove);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerleave', onLeave);
    triggerBtn.addEventListener('pointerdown', onDown);
    // A click with no preceding press - native activation, e.g. assistive
    // tech or el.click() - toggles here in both layouts. A click following
    // a press that already toggled (see markPressToggle) is ignored, so
    // mouse, touch and keyboard activation toggle only once.
    triggerBtn.addEventListener('click', () => {
      if (performance.now() - pressToggleAt < PRESS_TOGGLE_MS) {
        pressToggleAt = -Infinity;
        return;
      }
      startTween(!sim.live.open);
    });
    root.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    confirmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startTween(false);
      triggerBtn.focus();
      // The host page owns the delete: it listens for this event and clears
      // only its own slot. Focus moves on from the trigger in that handler.
      root.dispatchEvent(new CustomEvent('gooey-delete-confirm', { bubbles: true }));
    });
    cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      pressToggleAt = -Infinity;
      startTween(false);
      triggerBtn.focus();
    });

    // IntersectionObserver for offscreen pause
    let visible = true;
    let raf = 0;
    let last = -1;
    let zoomTick = 0;

    const frame = (now) => {
      if (!visible) { raf = 0; return; }
      raf = requestAnimationFrame(frame);
      if (++zoomTick % 30 === 0 && Math.abs(readZoom() - zoom) > zoom * 0.01) resize();
      const dt = last < 0 ? 0 : Math.min(1 / 20, (now - last) / 1000);
      last = now;

      const rate = Math.max(0, config.speed) / 50;
      const hk = Math.max(0, adv.hover) / 50;
      const E = makeBezier(
        clamp(adv.easeX1 / 100, 0, 1),
        adv.easeY1 / 100,
        clamp(adv.easeX2 / 100, 0, 1),
        1
      );
      const ms = dt * 1000 * rate;
      const still = reduced;

      {
        const L = sim.live;
        const dur = L.open ? adv.expandMs : adv.collapseMs;
        L.u = still ? 1 : Math.min(1, L.u + ms / Math.max(1, dur));
        const st = L.open ? openState(L.u, L.fa, L.fb, E) : closeState(L.u, L.fa, L.fb, E);
        sim.pa = st.pa; sim.pb = st.pb;
        const hit = sim.ptr.inside ? hitTest(sim.ptr.x, sim.ptr.y) : null;
        const kk = 1 - Math.exp(-dt * 14);
        sim.hc += ((hit === 'A' && !L.open ? 1 : 0) - sim.hc) * kk;
        sim.hconf += ((hit === 'A' && L.open ? 1 : 0) - sim.hconf) * kk;
        sim.hb += ((hit === 'B' && L.open ? 1 : 0) - sim.hb) * kk;
        const kd = 1 - Math.exp(-dt * 24);
        sim.dA += ((sim.ptr.down && hit === 'A' ? 1 : 0) - sim.dA) * kd;
        sim.dB += ((sim.ptr.down && hit === 'B' ? 1 : 0) - sim.dB) * kd;
        sim.over += ((sim.ptr.inside ? 1 : 0) - sim.over) * (1 - Math.exp(-dt * 6));
        root.style.cursor = hit ? 'pointer' : '';
      }

      // Geometry — every length derives from --gooey-size via readSize().
      const S = readSize();
      const k = S / DESIGN_SIZE;
      const half = S / 2;
      const pw = Math.max(S, (S * adv.pillRatio) / 100);
      const hs = Math.min(1, hk);

      // The stage is anchored to the head's right edge (the textarea's
      // right edge), so the resting circle sits at the stage's right edge
      // and the expanded pills fill the stage opening leftward: Confirm
      // flush left, Cancel flush right, both starting from the resting
      // circle. Nothing ever paints outside the stage/card.
      const restCx = W - half;
      const aOpenCx = pw / 2;
      const bOpenCx = W - pw / 2;

      let tx = 0, ty = 0;
      if (sim.ptr.inside && !still) {
        tx = clamp((sim.ptr.x - restCx) / Math.max(1, W / 2), -1, 1);
        ty = clamp((sim.ptr.y - H / 2) / Math.max(1, H / 2), -1, 1);
      }
      const kp = 1 - Math.exp(-dt * 5);
      sim.px += (tx - sim.px) * kp;
      sim.py += (ty - sim.py) * kp;
      const pullPx = (Math.max(0, adv.pull) / 100) * S * 0.5 * hk;
      const pullX = sim.px * pullPx;
      const cy = H / 2 + adv.offsetY * k + sim.py * pullPx * 0.6;

      const pa = clamp(sim.pa, 0, 1);
      const pb = clamp(sim.pb, 0, 1);
      const wA = Math.sin(Math.PI * pa);
      const wB = Math.sin(Math.PI * pb);
      const sq = adv.squash / 100;
      const bu = adv.bulge / 100;
      const pressA = 1 - 0.04 * sim.dA;
      const pressB = 1 - 0.04 * sim.dB;
      const A = {
        cx: lerp(restCx, aOpenCx, pa) + pullX,
        cy,
        hw: lerp(half, pw / 2, pa) * (1 + bu * wA) * pressA,
        hh: half * (1 - sq * wA) * pressA,
      };
      const B = {
        cx: lerp(A.cx - pullX, bOpenCx, pb) + pullX,
        cy,
        hw: lerp(half * 0.4, pw / 2, pb) * (1 + bu * wB) * pressB,
        hh: half * lerp(0.4, 1, pb) * (1 - sq * wB) * pressB,
      };
      sim.gA = A; sim.gB = B;

      const motion = Math.max(wA, wB);
      const gooK = S * ((adv.restGoo / 100) * 0.3 + (Math.max(0, config.speed) / 50) * 0.4 * motion);

      // Colors (resolve fresh each frame for color-scheme changes). Tokens
      // are read on the mount, inside the cream card, so they are the card's
      // light tokens in both schemes — no OS-scheme branch: a dark pill with
      // teal-deep text would fail contrast on the cream card.
      const currentTokens = getAllTokens(root);
      const currentColors = {
        pill: currentTokens['surface-raised'] || currentTokens['surface'] || null,
        accent: currentTokens['teal-deep'] || null,
        top: currentTokens['surface'] || currentTokens['cream'] || null,
        edge: currentTokens['line-strong'] || null,
        cancel: currentTokens['ink-wordmark'] || currentTokens['charcoal'] || null,
        cancelHover: currentTokens['surface-tint'] || null,
        background: currentTokens['surface'] || null,
      };

      const white = [1, 1, 1];
      const pill = parseColor(currentColors.pill, [0.976, 0.976, 0.976, 1]);
      const acc = parseColor(currentColors.accent, [0, 0.46, 0.41, 1]);
      const hcE = clamp(sim.hc * hs, 0, 1);
      const hconfE = clamp(sim.hconf * hs, 0, 1);
      const hbE = clamp(sim.hb * hs, 0, 1);
      const circlePink = mix3(white, acc, adv.circleTint / 100);
      const confirmPink = mix3(pill, acc, adv.confirmTint / 100);
      const colA = mix3(mix3(pill, circlePink, hcE), confirmPink, hconfE).map(c => c * (1 - 0.06 * sim.dA));
      const cancelHov = parseColor(currentColors.cancelHover, [0.855, 0.855, 0.855, 1]);
      const colB = mix3(pill, cancelHov, hbE).map(c => c * (1 - 0.06 * sim.dB));
      const top0 = parseColor(currentColors.top, [1, 1, 1, 1]);
      const topA = mix3(top0, colA, Math.max(hcE, hconfE) * 0.85);
      const topB = mix3(top0, colB, hbE * 0.85);
      const edge = parseColor(currentColors.edge, [0.83, 0.83, 0.83, 1]);
      const bg = parseColor(currentColors.background, [0, 0, 0, 0]); // TRANSPARENT background!

      if (glr) {
        const { gl, loc } = glr;
        gl.viewport(0, 0, glCanvas.width, glCanvas.height);
        gl.uniform2f(loc.uRes, glCanvas.width, glCanvas.height);
        gl.uniform4f(loc.uA, A.cx * dpr, A.cy * dpr, A.hw * dpr, A.hh * dpr);
        gl.uniform4f(loc.uB, B.cx * dpr, B.cy * dpr, B.hw * dpr, B.hh * dpr);
        gl.uniform1f(loc.uK, gooK * dpr);
        gl.uniform3f(loc.uColA, colA[0], colA[1], colA[2]);
        gl.uniform3f(loc.uColB, colB[0], colB[1], colB[2]);
        gl.uniform3f(loc.uTop, topA[0], topA[1], topA[2]);
        gl.uniform3f(loc.uTopB, topB[0], topB[1], topB[2]);
        gl.uniform3f(loc.uEdge, edge[0], edge[1], edge[2]);
        gl.uniform4f(loc.uBg, 0, 0, 0, 0); // TRANSPARENT background
        gl.uniform1f(loc.uBorder, (S * Math.max(0, adv.borderWidth)) / 100 * dpr);
        gl.uniform3f(loc.uShadow, adv.shadowY * k * dpr, Math.max(0, adv.shadowBlur) * k * dpr, clamp(adv.shadowAlpha / 100, 0, 1));
        gl.uniform2f(loc.uLook, adv.shade / 30, adv.highlight / 60);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      // Overlay
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, ui.width, ui.height); // Clear with transparency
      if (glr) ctx.drawImage(glCanvas, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.filter = 'none';

      if (!glr) {
        // 2D fallback - NO background fill, just pills
        ctx.fillStyle = cssOf(colB);
        stadiumPath(ctx, B); ctx.fill();
        ctx.fillStyle = cssOf(colA);
        stadiumPath(ctx, A); ctx.fill();
      }

      const blurMax = (Math.max(0, 50) / 50) * 0.07 * S;
      const fontPx = DESIGN_FONT_SIZE * k;
      const padX = half * 0.5;
      const accCss = cssOf(acc);
      const cancelCss = cssOf(parseColor(currentColors.cancel, [0.067, 0.067, 0.067, 1]));

      const iconOut = smooth(0, 0.55, pa);
      drawTrash(
        ctx,
        A.cx - (A.hw - half) * 0.85,
        A.cy,
        Math.max(1, adv.iconSize) * k * (A.hh / half),
        accCss,
        1 - iconOut,
        blurMax * iconOut,
        Math.max(1, adv.iconStroke) / 100
      );
      const confIn = smooth(0.3, 1, pa);
      drawLabel(ctx, config.confirmText, A.cx, A.cy, fontPx * lerp(0.85, 1, confIn), accCss, confIn, blurMax * (1 - confIn), fontFamily, fontWeight, letterSpacing, pw - padX * 2);
      const canIn = smooth(0.35, 1, pb);
      drawLabel(ctx, config.cancelText, B.cx, B.cy, fontPx * lerp(0.7, 1, canIn), cancelCss, canIn, blurMax * (1 - canIn), fontFamily, fontWeight, letterSpacing, pw - padX * 2);

      // Sync real buttons visibility/position (approximate hit areas)
      // Position buttons over the canvas pill areas
      const btnW = pw;
      const btnH = half * 2;
      confirmBtn.style.width = `${btnW}px`;
      confirmBtn.style.height = `${btnH}px`;
      confirmBtn.style.opacity = confIn;
      confirmBtn.style.transform = `translate(${A.cx - btnW/2}px, ${A.cy - btnH/2}px) scale(${confIn})`;
      cancelBtn.style.width = `${btnW}px`;
      cancelBtn.style.height = `${btnH}px`;
      cancelBtn.style.opacity = canIn;
      cancelBtn.style.transform = `translate(${B.cx - btnW/2}px, ${B.cy - btnH/2}px) scale(${canIn})`;
    };

    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf) { last = -1; raf = requestAnimationFrame(frame); }
    });
    io.observe(root);
    raf = requestAnimationFrame(frame);

    // No colour-scheme listener needed: tokens are re-read on the mount
    // every frame, so a theme change lands on the next frame.

    // Cleanup
    root._gooeyCleanup = () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      mq.removeEventListener?.('change', onMq);
      triggerBtn.removeEventListener('pointerenter', onMove);
      triggerBtn.removeEventListener('pointermove', onMove);
      triggerBtn.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('pointerenter', onMove);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerleave', onLeave);
      triggerBtn.removeEventListener('pointerdown', onDown);
      root.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      confirmBtn.removeEventListener('click', () => {});
      cancelBtn.removeEventListener('click', () => {});
      delete root._gooeyResetClosed;
      root.style.cursor = '';
    };

    // Wait for fonts then start (fonts load async)
    waitForFonts(fontFamily, DESIGN_FONT_SIZE * readSize() / DESIGN_SIZE).then(() => {
      // Fonts ready, next frame will draw with correct font
    });
  }

  // ── Auto-mount on any element with data-gooey-delete-confirm ──
  function init() {
    const mounts = document.querySelectorAll('[data-gooey-delete-confirm], .gooey-delete-confirm');
    for (const root of mounts) {
      if (root._gooeyMounted) continue;
      root._gooeyMounted = true;
      mountGooeyDeleteConfirm(root);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Expose for manual init
  window.GooeyDeleteConfirm = { init, mount: mountGooeyDeleteConfirm };
})();