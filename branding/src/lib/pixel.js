/*
 * Recipe Enhancements: a tiny pixel-art engine shared by every branding page.
 *
 * Art is drawn on small canvases (1 canvas pixel = 1 art pixel) and scaled up
 * with nearest-neighbour sampling, so every output image stays crisp.
 * Everything is deterministic: random texture uses a seeded generator.
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------- palette
  const C = {
    ink: '#0b111c',        // outlines

    // Blueprint blues: walls, panels, headers, badges.
    b0: '#0a1626',
    b1: '#0e2038',
    b2: '#12304f',
    b3: '#174067',
    b4: '#1d5382',
    b5: '#24669c',
    b6: '#3181bd',
    b7: '#55a5da',
    b8: '#8fd0f5',

    white: '#ffffff',
    chalk: '#eaf4ff',
    chalkDim: '#bdd3ea',
    chalkDark: '#7f9dbd',
    chalkDeep: '#4d6a8c',

    cyan: '#4fd0ff',
    cyanLight: '#b4efff',
    cyanDark: '#1f93cf',

    // Workbench wood.
    plank: '#d8a86a',
    plankDark: '#c08550',
    woodLight: '#b9834c',
    wood: '#94602f',
    woodDark: '#663f20',
    woodDeep: '#3f2614',

    // Stone: cool greys.
    s1: '#23272f',
    s2: '#343a44',
    s3: '#4a515d',
    s4: '#666e7a',
    s5: '#858d98',
    s6: '#a7aeb7',
    s7: '#c9ced4',

    gold: '#f6c443',
    goldLight: '#fff0a0',
    goldDark: '#c2861b',
    goldDeep: '#7e5017',

    flame: '#ff8a2b',
    flameHot: '#ffcb4d',
    flameCore: '#fff4c8',
    ember: '#d8462a',
  };

  // ----------------------------------------------------------------- random
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------------------------------------------------------------- canvas
  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    return c;
  }

  function px(ctx, x, y, color) {
    if (!color) return;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, 1, 1);
  }

  function rect(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }

  /** Nearest-neighbour upscale of an art canvas into a new canvas. */
  function scaled(src, s) {
    const c = canvas(src.width * s, src.height * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /** Shades a hex colour by factor `f` (below 1 darkens, above 1 lightens). */
  function shade(hex, f) {
    return '#' + [0, 2, 4].map((i) => Math.max(0, Math.min(255,
      Math.round(parseInt(hex.slice(1 + i, 3 + i), 16) * f))).toString(16).padStart(2, '0')).join('');
  }

  /** Mixes two hex colours: 0 gives `a`, 1 gives `b`. */
  function mix(a, b, t) {
    return '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
      .toString(16).padStart(2, '0')).join('');
  }

  // ------------------------------------------------------------- dithering
  const BAYER4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5],
  ];

  /** Picks between two colours using an ordered dither (t in 0..1). */
  function dither(x, y, t, a, b) {
    return (BAYER4[y & 3][x & 3] + 0.5) / 16 < t ? b : a;
  }

  /** Vertical gradient through `stops` (array of colours) with ordered dithering. */
  function vGradient(ctx, x0, y0, w, h, stops) {
    const n = stops.length - 1;
    for (let y = 0; y < h; y++) {
      const f = (y / Math.max(1, h - 1)) * n;
      const i = Math.min(n - 1, Math.floor(f));
      const t = f - i;
      for (let x = 0; x < w; x++) {
        px(ctx, x0 + x, y0 + y, dither(x0 + x, y0 + y, t, stops[i], stops[i + 1]));
      }
    }
  }

  /** Soft circular glow made of dithered rings, drawn only where `mask` allows. */
  function glow(ctx, cx, cy, radius, colors, mask, squash = 1) {
    const n = colors.length;
    for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
      for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
        if (mask && !mask(x, y)) continue;
        const d = Math.hypot(x + 0.5 - cx, (y + 0.5 - cy) / squash) / radius;
        if (d >= 1) continue;
        const f = (1 - d) * n; // 0 at the rim, n at the centre
        const i = Math.floor(f);
        const t = f - i;
        if (i === 0) {
          if ((BAYER4[y & 3][x & 3] + 0.5) / 16 < t) px(ctx, x, y, colors[0]);
        } else {
          px(ctx, x, y, dither(x, y, t, colors[i - 1], colors[Math.min(i, n - 1)]));
        }
      }
    }
  }

  // ---------------------------------------------------------------- sprites
  /**
   * A sprite from an ASCII map. `.` and space are transparent; every other
   * character is looked up in `pal`.
   */
  function sprite(rows, pal) {
    const w = rows[0].length;
    rows.forEach((r, i) => {
      if (r.length !== w) throw new Error(`sprite row ${i} is ${r.length} wide, expected ${w}`);
      [...r].forEach((ch) => {
        if (ch !== '.' && ch !== ' ' && !(ch in pal)) throw new Error(`no colour for '${ch}'`);
      });
    });
    const data = rows.map((r) => [...r].map((ch) => (ch === '.' || ch === ' ' ? null : pal[ch])));
    return { w, h: rows.length, data };
  }

  /**
   * A shaded sprite from an inside-test: pixels touching the outside on the top
   * or left get the light shade, on the bottom or right the dark shade, and a
   * one-pixel outline is added around the shape (so the sprite grows by 2).
   */
  function bevel(w, h, inside, col) {
    const ins = (x, y) => x >= 0 && y >= 0 && x < w && y < h && inside(x, y);
    const data = [];
    for (let y = -1; y <= h; y++) {
      const row = [];
      for (let x = -1; x <= w; x++) {
        let c = null;
        if (ins(x, y)) {
          if (!ins(x, y - 1) || !ins(x - 1, y)) c = col.light || col.fill;
          else if (!ins(x, y + 1) || !ins(x + 1, y)) c = col.dark || col.fill;
          else c = col.fill;
          if (col.paint) c = col.paint(x, y, c) || c;
        } else if (col.outline && (ins(x - 1, y) || ins(x + 1, y) || ins(x, y - 1) || ins(x, y + 1))) {
          c = col.outline;
        }
        row.push(c);
      }
      data.push(row);
    }
    return { w: w + 2, h: h + 2, data };
  }

  /** Shaded sprite from a mask drawn with `#` (inside) and `.` (outside). */
  function mask(rows, col) {
    const w = rows[0].length;
    return bevel(w, rows.length, (x, y) => rows[y][x] === '#', col);
  }

  function draw(ctx, spr, x, y, opts = {}) {
    for (let j = 0; j < spr.h; j++) {
      for (let i = 0; i < spr.w; i++) {
        const c = spr.data[j][opts.flip ? spr.w - 1 - i : i];
        if (c) px(ctx, x + i, y + j, opts.tint || c);
      }
    }
  }

  /** Stacks sprites into one: each part is [sprite, x, y]; later parts sit on top. */
  function compose(w, h, parts) {
    const data = Array.from({ length: h }, () => Array(w).fill(null));
    parts.forEach(([spr, ox, oy]) => spr.data.forEach((row, j) => row.forEach((c, i) => {
      const X = ox + i, Y = oy + j;
      if (c && X >= 0 && Y >= 0 && X < w && Y < h) data[Y][X] = c;
    })));
    return { w, h, data };
  }

  /** Adds a one-pixel outline around every opaque pixel (the sprite grows by 2). */
  function outline(spr, color = C.ink) {
    const at = (x, y) => (x >= 0 && y >= 0 && x < spr.w && y < spr.h ? spr.data[y][x] : null);
    const data = [];
    for (let y = -1; y <= spr.h; y++) {
      const row = [];
      for (let x = -1; x <= spr.w; x++) {
        const c = at(x, y);
        row.push(c || (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1) ? color : null));
      }
      data.push(row);
    }
    return { w: spr.w + 2, h: spr.h + 2, data };
  }

  /** Moves row `y` of a sprite `by(y)` pixels to the right, for things that swing. What leaves the sprite is gone. */
  function lean(spr, by) {
    return { ...spr, data: spr.data.map((row, y) => row.map((_, x) => row[x - by(y)] || null)) };
  }

  /** Draws a sprite onto its own canvas, scaled by `s`. */
  function spriteCanvas(spr, s) {
    const c = canvas(spr.w, spr.h);
    draw(c.getContext('2d'), spr, 0, 0);
    return scaled(c, s);
  }

  /**
   * A sprite from an ASCII map of materials: each character names a material
   * ({ fill, light, dark }). Pixels on the top or left edge of the shape get the
   * light shade, on the bottom or right edge the dark shade, and the shape gets
   * a one-pixel outline (so the sprite grows by 2). `flat` lists characters that
   * keep their fill colour wherever they are (for hand-placed details).
   */
  function shaded(rows, mats, opts = {}) {
    const h = rows.length, w = rows[0].length;
    rows.forEach((r, i) => { if (r.length !== w) throw new Error(`row ${i} is ${r.length} wide, expected ${w}`); });
    const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h && rows[y][x] !== '.' ? rows[y][x] : null);
    const flat = opts.flat || '';
    const data = [];
    for (let y = -1; y <= h; y++) {
      const row = [];
      for (let x = -1; x <= w; x++) {
        const ch = at(x, y);
        let c = null;
        if (ch) {
          const m = mats[ch];
          if (!m) throw new Error(`no material for '${ch}'`);
          if (flat.includes(ch)) c = m.fill;
          else if (!at(x, y - 1) || !at(x - 1, y)) c = m.light || m.fill;
          else if (!at(x, y + 1) || !at(x + 1, y)) c = m.dark || m.fill;
          else c = m.fill;
        } else if (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) {
          c = opts.outline === undefined ? C.ink : opts.outline;
        }
        row.push(c);
      }
      data.push(row);
    }
    return { w: w + 2, h: h + 2, data };
  }

  /** Rounded-rectangle frame: clears the corners and draws a 1px outline. */
  function frame(ctx, w, h, r, outlineColor, inner) {
    const inside = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return false;
      const cx = x < r ? r : x >= w - r ? w - r : x + 0.5;
      const cy = y < r ? r : y >= h - r ? h - r : y + 0.5;
      return Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!inside(x, y)) ctx.clearRect(x, y, 1, 1);
        else if (!inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) px(ctx, x, y, outlineColor);
        else if (inner && (!inside(x, y - 2) || !inside(x - 2, y) || !inside(x + 2, y))) px(ctx, x, y, inner);
      }
    }
    return inside;
  }

  // ---------------------------------------------------------- block textures
  /*
   * One block face per kind of stone, drawn from a few colours and a pattern.
   * None of these are Minecraft's textures: they only share the colours.
   */
  const STONES = {
    stone:       { fill: '#858b93', light: '#a9afb6', dark: '#5f656e', a: '#737a83', b: '#959ba3', pattern: 'streaks' },
    cobblestone: { fill: '#8b9097', light: '#b1b6bc', dark: '#565c65', a: '#636973', b: '#a2a7ae', pattern: 'cobble' },
    granite:     { fill: '#a56f58', light: '#cf9a80', dark: '#74473a', a: '#8b5a48', b: '#bd8871', pattern: 'specks' },
    diorite:     { fill: '#c3c6ca', light: '#eef0f2', dark: '#8b9097', a: '#9ba0a7', b: '#dfe2e5', pattern: 'specks' },
    andesite:    { fill: '#7d8580', light: '#a3aba5', dark: '#575e5a', a: '#69716c', b: '#929a94', pattern: 'specks' },
    deepslate:   { fill: '#4d505b', light: '#717582', dark: '#30323b', a: '#3f424c', b: '#5e626f', pattern: 'layers' },
    blackstone:  { fill: '#38323d', light: '#5b5262', dark: '#1f1b23', a: '#2a252e', b: '#474050', pattern: 'cobble' },
    tuff:        { fill: '#6b7467', light: '#8f9989', dark: '#485045', a: '#59624f', b: '#7d8777', pattern: 'streaks' },
    calcite:     { fill: '#dcdfda', light: '#ffffff', dark: '#a9aea9', a: '#c5cac4', b: '#eef0ec', pattern: 'specks' },
    basalt:      { fill: '#55565e', light: '#7c7d86', dark: '#35363d', a: '#45464e', b: '#696a73', pattern: 'columns' },
    dripstone:   { fill: '#8c6a58', light: '#b28c76', dark: '#624838', a: '#775747', b: '#9f7b67', pattern: 'streaks' },
    bricks:      { fill: '#7e848c', light: '#a5abb2', dark: '#50565f', a: '#5b616a', b: '#959ba3', pattern: 'bricks' },
    smooth:      { fill: '#a0a5ab', light: '#c6cad0', dark: '#747a82', a: '#989da4', b: '#a9aeb4', pattern: 'smooth' },
  };

  /** Any stone will do: the kind that takes the place of another one for a while. */
  const SWAP = {
    granite: 'smooth', cobblestone: 'dripstone', deepslate: 'granite', calcite: 'basalt',
    andesite: 'bricks', blackstone: 'stone', diorite: 'deepslate', tuff: 'calcite',
  };

  /** How a pattern colours pixel (x, y) of an n×n face: 'a' darker, 'b' lighter or null. */
  const PATTERNS = {
    specks: (x, y, r) => (r < 0.22 ? 'a' : r < 0.4 ? 'b' : null),
    streaks: (x, y, r) => ((x + y * 3 + (y % 2) * 2) % 7 < 2 ? 'a' : r < 0.16 ? 'b' : null),
    layers: (x, y, r) => (y % 3 === 1 && r < 0.75 ? 'a' : y % 3 === 2 && r < 0.3 ? 'b' : null),
    columns: (x, y, r) => (x % 3 === 1 ? 'a' : x % 3 === 2 && r < 0.4 ? 'b' : null),
    smooth: (x, y, r) => (r < 0.06 ? 'a' : null),
    bricks: (x, y) => (y % 4 === 3 || (x + (Math.floor(y / 4) % 2) * 3) % 6 === 4 ? 'a' : y % 4 === 0 ? 'b' : null),
    cobble: (x, y) => {
      const row = Math.floor(y / 3), k = (x + row * 2) % 5;
      return y % 3 === 2 || k === 4 ? 'a' : y % 3 === 0 && k < 2 ? 'b' : null;
    },
  };

  /** Colour of pixel (x, y) on an endless wall of one kind of stone (no bevel). */
  function stoneTexture(kind, seed = 3) {
    const s = STONES[kind];
    return (x, y) => {
      const r = rng(x * 131 + y * 977 + seed * 53)();
      const p = PATTERNS[s.pattern](x, y, r);
      return p ? s[p] : s.fill;
    };
  }

  /** One block of stone: a bevelled n×n face, without an outline. */
  function stoneBlock(kind, n = 8) {
    const s = STONES[kind], tex = stoneTexture(kind);
    const data = [];
    for (let y = 0; y < n; y++) {
      const row = [];
      for (let x = 0; x < n; x++) {
        const tl = x === 0 || y === 0, br = x === n - 1 || y === n - 1;
        row.push(tl && !br ? s.light : br && !tl ? s.dark : tl ? s.fill : tex(x, y));
      }
      data.push(row);
    }
    return { w: n, h: n, data };
  }

  /** A block of planks. */
  function planksBlock(n = 10) {
    const data = [];
    for (let y = 0; y < n; y++) {
      const row = [];
      for (let x = 0; x < n; x++) {
        const seam = y % 3 === 2 || (y < n - 1 && x === (Math.floor(y / 3) % 2 ? 6 : 3));
        row.push(x === n - 1 || y === n - 1 ? C.wood : seam ? C.wood : y % 3 === 0 ? '#e3ba80' : C.plank);
      }
      data.push(row);
    }
    return { w: n, h: n, data };
  }

  /** A block of stained glass: see-through, with a frame and a glint. `under` shows through. */
  function glassBlock(col, n = 10, under = C.b1) {
    const data = [];
    for (let y = 0; y < n; y++) {
      const row = [];
      for (let x = 0; x < n; x++) {
        const edge = x === 0 || y === 0 || x === n - 1 || y === n - 1;
        const glint = (x + y === 5 && x > 1 && y > 1) || (x + y === 6 && x > 2 && y > 1 && x < 5) || (x + y === n + 3 && x > n - 4 && x < n - 1 && y < n - 1);
        row.push(edge ? (x === 0 || y === 0 ? shade(col, 1.2) : col) : glint ? '#ffffff' : mix(under, col, 0.5));
      }
      data.push(row);
    }
    return { w: n, h: n, data };
  }

  /** A solid block of metal: a bright plate with a stepped bevel. */
  function metalBlock(col, n = 10) {
    const data = [];
    for (let y = 0; y < n; y++) {
      const row = [];
      for (let x = 0; x < n; x++) {
        const tl = x === 0 || y === 0, br = x === n - 1 || y === n - 1;
        row.push(tl && !br ? col.light : br && !tl ? col.dark : tl ? col.fill : y % 3 === 0 ? col.dim : (x + y) % 6 === 0 ? col.light : col.fill);
      }
      data.push(row);
    }
    return { w: n, h: n, data };
  }

  const IRON = { fill: '#d9dde2', light: '#ffffff', dark: '#8d949e', dim: '#b9bfc7' };
  const GOLD = { fill: C.gold, light: C.goldLight, dark: C.goldDark, dim: '#e0a531' };

  // ---------------------------------------------------------------- sprites
  const S = {};

  /** A crafting table: a grid on top, a saw and a hammer hanging on the front. */
  S.craftingTable = () => sprite([
    'oooooooooooooooo',
    'oTtTtTtTTtTtTtTo',
    'otDtttDttttDttto',
    'oTDDDDDDDDDDDDTo',
    'otttDtttDtttDtto',
    'oDDDDDDDDDDDDDDo',
    'oWwwwwwwWwwwwwwo',
    'oWwsswwwWwwhhwwo',
    'oWwsSswwWwwhHwwo',
    'oWwwsSswWwwlhwwo',
    'oWwwwsSwWwwlwwwo',
    'oWwwwwswWwwlwwwo',
    'oWwwwwwwWwwlwwwo',
    'oWwwwwwwWwwwwwwo',
    'oWWWWWWWWWWWWWWo',
    'oooooooooooooooo',
  ], {
    o: C.ink, T: '#e3ba80', t: C.plank, D: C.woodDark, W: C.woodDark, w: C.wood,
    s: C.s6, S: C.white, h: C.s4, H: C.s6, l: C.plank,
  });

  /** A furnace, built from any kind of stone, with a fire going. */
  S.furnace = (kind = 'cobblestone') => {
    const s = STONES[kind], tex = stoneTexture(kind);
    const rows = [
      'oooooooooooooooo',
      'oLLLLLLLLLLLLLmo',
      'oL............Do',
      'oL..kkkkkkkk..Do',
      'oL..kKKKKKKk..Do',
      'oL............Do',
      'oLLLLLLLLLLLLLDo',
      'oDDDDDDDDDDDDDDo',
      'oL...kkkkkk...Do',
      ...[
        ['kkkekkkk', 'kefeefek', 'kfhffhfk', 'kfchhcfk', 'khcwwchk'],
        ['kkkkkekk', 'keekfefk', 'kffhfhfk', 'kfhchcfk', 'khcwwchk'],
        ['kkekkekk', 'kefkefek', 'kfhfffhk', 'kfchhcfk', 'khcwwchk'],
        ['kkkkkkkk', 'kekeefkk', 'kfefhffk', 'kfhchhfk', 'khcwwchk'],
      ][Math.floor(clock.at / 3) % 4].map((fire) => `oL..${fire}..Do`),
      'omDDDDDDDDDDDDDo',
      'oooooooooooooooo',
    ];
    const pal = { o: C.ink, L: s.light, D: s.dark, m: s.fill, k: '#191316', K: '#2b2226', e: C.ember, f: C.flame, h: C.flameHot, c: C.flameCore, w: C.white };
    const data = rows.map((r, y) => [...r].map((ch, x) => (ch === '.' ? tex(x, y) : pal[ch])));
    return { w: 16, h: 16, data };
  };

  /** A lantern hanging from a chain of `chain` pixels. `swing` (-1 to 1) moves it to the side. */
  S.lantern = (chain = 4, swing = 0) => lean(sprite([
    ...Array.from({ length: chain }, (_, i) => (i % 2 ? '....o....' : '....g....')),
    '...ooo...',
    '..ogggo..',
    '.ooooooo.',
    ...[
      ['.ogffhgo.', '.ofhcwfo.', '.ofcwcfo.', '.ofhcffo.'],
      ['.ogfhfgo.', '.ofhwcfo.', '.ofcwcho.', '.offchfo.'],
    ][Math.floor(clock.at / 6) % 2],
    '.ogggggo.',
    '.ooooooo.',
  ], { o: C.ink, g: C.s3, f: C.flame, h: C.flameHot, c: C.flameCore, w: C.white }), (y) => Math.round(swing * Math.min(1, y / chain)));

  // ---- item icons, about 12×12 with their outline
  S.bottle = () => sprite([
    '...oooo...',
    '...oppo...',
    '...oggo...',
    '..oogcoo..',
    '.ogwggcco.',
    'ogwgggggco',
    'ogwgggggco',
    'ogggggggco',
    'ogggggggco',
    '.ogggggco.',
    '..oooooo..',
  ], { o: C.ink, p: C.plankDark, g: '#7fb4d6', w: C.white, c: '#c4e6f7' });

  S.leather = () => shaded([
    '.##...##.',
    '#########',
    '#########',
    '.#######.',
    '.#######.',
    '#########',
    '#########',
    '.##...##.',
  ], { '#': { fill: '#b5613a', light: '#dd8b5c', dark: '#7f3d22' } });

  S.ingot = (col = IRON) => shaded([
    '...TTTTTTT',
    '..LLLLLLLR',
    '.LLLLLLLRR',
    'FFFFFFFRRR',
    'FFFFFFFRR.',
    'DDDDDDDR..',
  ], {
    T: { fill: col.light }, L: { fill: col.fill }, F: { fill: col.dim }, R: { fill: col.dark }, D: { fill: shade(col.dim, 0.85) },
  }, { flat: 'TLFRD' });

  S.nugget = (col = GOLD) => mask([
    '..##.',
    '.####',
    '#####',
    '####.',
    '.##..',
  ], { fill: col.fill, light: col.light, dark: col.dark, outline: C.ink });

  S.stick = () => sprite([
    '........oo',
    '.......olo',
    '......olwo',
    '.....olwo.',
    '....olwo..',
    '...olwo...',
    '..olwo....',
    '.olwo.....',
    'olwo......',
    'oo........',
  ], { o: C.ink, l: C.plank, w: C.wood });

  /** A tripwire hook: a wooden block with a metal ring sticking out. */
  S.hook = () => sprite([
    '..oooo....',
    '..oPpo....',
    '..oPpo....',
    '..oPpooo..',
    '..oPpgLgo.',
    '..oPpoogLo',
    '..oPpo.ogo',
    '..oPpoogLo',
    '..oPpgLgo.',
    '..oooooo..',
  ], { o: C.ink, P: C.plank, p: C.wood, g: C.s5, L: C.s7 });

  /** A saddle from the front: the seat, two flaps and a pair of stirrups. */
  S.saddle = () => sprite([
    '.....ooooo.....',
    '....oLLLRRo....',
    '..oooLRRRDooo..',
    '.oLLLRRRRRRRDo.',
    'oLLRRRRRRRRRRDo',
    'oLRRRDDDDDRRRDo',
    'oLRRDoooooLRRDo',
    'oLRRDo...oLRRDo',
    'oLRRDo...oLRRDo',
    '.oDDo.....oDDo.',
    '.obo.......obo.',
    'osSso.....osSso',
    'osoSo.....osoSo',
    'osssso...osssso',
    '.oooo.....oooo.',
  ], { o: C.ink, L: '#e38a55', R: '#b85530', D: '#7d351d', b: '#8a4526', s: C.s6, S: C.white });

  /** Horse armor: head plate, neck and body with a coloured trim. */
  S.horseArmor = (col = IRON, trim = '#c84b4b') => shaded([
    '..##..........',
    '.####.........',
    '######........',
    '##.####.......',
    '....###########',
    '....##########T',
    '....TT########T',
    '....##TTTTTTTTT',
    '....###########',
    '....###....###.',
    '....###....###.',
    '....##......##.',
  ].map((r) => r.padEnd(15, '.')), {
    '#': { fill: col.fill, light: col.light, dark: col.dark }, T: { fill: trim, light: trim, dark: trim },
  });

  /** Oak stairs, seen from the side. */
  S.stairs = () => shaded([
    'TTTTTT......',
    'PPPPPP......',
    'PPSPPP......',
    'SSSSSS......',
    'PPPPPSTTTTTT',
    'PPPPPSPPPPPP',
    'SSSSSSSSSSSS',
    'PPPSPPPPPSPP',
    'PPPSPPPPPSPP',
    'DDDDDDDDDDDD',
  ], { T: { fill: '#f0cc96' }, P: { fill: C.plank }, S: { fill: C.wood }, D: { fill: C.woodDark } }, { flat: 'TPSD' });

  /** A golden bell under a wooden beam. `swing` is -1, 0 or 1, and the clapper trails behind. */
  S.bell = (swing = 0) => lean(sprite([
    'oooooooooooooo',
    'oPPPPPPPPPPPPo',
    'oppppppppppppo',
    'oooooosgoooooo',
    '....ooggoo....',
    '...oLLgggdo...',
    '...oLggggdo...',
    '...oLggggdo...',
    '...oLggggdo...',
    '..oLLggggddo..',
    '.oLLggggggddo.',
    '.oddddddddddo.',
    '..ooooGGoooo..',
    '.....oGdo.....',
    '......oo......',
  ], { o: C.ink, P: C.plank, p: C.wood, s: C.s5, g: C.gold, G: C.goldLight, L: C.goldLight, d: C.goldDark }), (y) => (y < 5 ? 0 : y < 12 ? swing : -swing));

  /** Something for the footer: a zombie's head, front on. */
  S.zombie = (blink = false) => sprite([
    'oooooooooooo',
    'oLLLLLLLLLgo',
    'oLggGggggggo',
    'oggggggGgggo',
    'ogGggggggggo',
    blink ? 'ogGggggGgggo' : 'okkkggggkkko',
    'okkkggggkkko',
    'ogggDDDDgggo',
    'ogGgDDDDgggo',
    'oggddddddGgo',
    'odgggggggddo',
    'oooooooooooo',
  ], { o: C.ink, g: '#5f9a52', G: '#4f8544', L: '#7cb86c', d: '#3c6a35', D: '#4a7c40', k: '#18241a' });

  /** The head it turns into: brown hair, blue eyes. `look` is 'closed' or 'left' for something else than straight ahead. */
  S.playerHead = (look) => sprite([
    'oooooooooooo',
    'ohhhhhhhhhho',
    'ohHhhhhHhhho',
    'ohhhhhhhhhho',
    'ohsssssssSho',
    'osssssssssSo',
    { closed: 'osSSssssSSSo', left: 'osBwssssBwSo' }[look] || 'oswBssssBwSo',
    'ossssNNsssSo',
    'ossmnnnnmsSo',
    'ossmmmmmmsSo',
    'osSmmmmmmSSo',
    'oooooooooooo',
  ], { o: C.ink, h: '#4a2f1b', H: '#5f3f26', s: '#cf9a77', S: '#ad7a5b', w: C.white, B: '#4a5fd0', N: '#a86c50', n: '#a86c50', m: '#4a2f1b' });

  /** Three little pots of dye. */
  S.dye = (col) => sprite([
    '..oooo..',
    '.oLccco.',
    'oLcccddo',
    'oWWWWWwo',
    'oWWWWwwo',
    '.oWWwwo.',
    '..oooo..',
  ], { o: C.ink, L: shade(col, 1.3), c: col, d: shade(col, 0.72), W: C.chalk, w: C.chalkDim });

  // ---- section icons
  // Four-pointed twinkle star, gold.
  S.star = () => mask([
    '....#....',
    '....#....',
    '...###...',
    '..#####..',
    '#########',
    '..#####..',
    '...###...',
    '....#....',
    '....#....',
  ], { fill: C.gold, light: C.goldLight, dark: C.goldDark, outline: C.ink });

  S.sparkle = (color = C.cyan, core = C.white, rim = C.b6) => sprite([
    '..a..',
    '..b..',
    'abcba',
    '..b..',
    '..a..',
  ], { a: rim, b: color, c: core });

  S.arrow = () => mask([
    '..#####..',
    '..#####..',
    '..#####..',
    '..#####..',
    '#########',
    '.#######.',
    '..#####..',
    '...###...',
    '....#....',
  ], { fill: C.cyan, light: C.cyanLight, dark: C.cyanDark, outline: C.ink });

  S.tray = () => mask([
    '#.........#',
    '#.........#',
    '###########',
  ], { fill: C.chalk, light: C.white, dark: C.chalkDark, outline: C.ink });

  /** A right-pointing arrow, like the one between a crafting grid and its result. */
  S.next = () => mask([
    '....#...',
    '....##..',
    '#######.',
    '########',
    '#######.',
    '....##..',
    '....#...',
  ], { fill: C.chalk, light: C.white, dark: C.chalkDark, outline: C.ink });

  /** The mod's mark: a bright plus. `n` is its size, `t` how thick its arms are. */
  S.plus = (n = 6, t = 2, col = { fill: C.cyan, light: C.cyanLight, dark: C.cyanDark }) => {
    const a = (n - t) / 2;
    return bevel(n, n, (x, y) => (x >= a && x < a + t) || (y >= a && y < a + t), { ...col, outline: C.ink });
  };

  S.question = () => mask([
    '.#####.',
    '###.###',
    '##...##',
    '....###',
    '...###.',
    '..###..',
    '..##...',
    '.......',
    '..##...',
    '..##...',
  ], { fill: C.chalk, light: C.white, dark: C.chalkDark, outline: C.ink });

  /** A shield with a tick, for the versions with long-term support. `ticked` is how many columns of the tick are drawn. */
  S.shield = (ticked = 8) => bevel(12, 14, (x, y) => {
    const X = Math.abs(x + 0.5 - 6);
    return y < 8 ? X <= 6 : X <= 6 - (y - 7) * 0.92;
  }, {
    fill: C.b6, light: C.b8, dark: C.b4, outline: C.ink,
    paint: (x, y) => ([[2, 6], [3, 7], [4, 8], [5, 7], [6, 6], [7, 5], [8, 4], [9, 3], [2, 7], [3, 8], [4, 9], [5, 8], [6, 7], [7, 6], [8, 5], [9, 4]]
      .some(([a, b]) => a === x && b === y && a - 2 < ticked) ? C.white : null),
  });

  S.puzzle = () => mask([
    '....####........',
    '...######.......',
    '...######.......',
    '....####........',
    '############....',
    '############....',
    '############....',
    '############.##.',
    '..##############',
    '..##############',
    '..##############',
    '..##############',
    '############.##.',
    '############....',
    '############....',
    '############....',
  ], { fill: C.cyan, light: C.cyanLight, dark: C.cyanDark, outline: C.ink });

  S.bubble = (typed = 3) => {
    const inside = (x, y) => {
      const X = x + 0.5, Y = y + 0.5;
      const inRect = (X >= 1 && X <= 14 && Y >= 0 && Y <= 9) && !(
        (X < 2 && Y < 1) || (X > 13 && Y < 1) || (X < 2 && Y > 8) || (X > 13 && Y > 8));
      const tail = Y > 9 && Y <= 12 && X >= 3 && X <= 3 + (12 - Y) * 1.4 + 0.5;
      return inRect || tail;
    };
    const dots = [[4, 4], [5, 4], [4, 5], [5, 5], [7, 4], [8, 4], [7, 5], [8, 5], [10, 4], [11, 4], [10, 5], [11, 5]].slice(0, typed * 4);
    return bevel(15, 12, inside, {
      fill: C.chalk, light: C.white, dark: C.chalkDark, outline: C.ink,
      paint: (x, y) => (dots.some(([a, b]) => a === x && b === y) ? C.b3 : null),
    });
  };

  S.hammer = () => {
    const head = mask([
      '.##########.',
      '############',
      '############',
      '.##########.',
    ], { fill: C.s6, light: C.s7, dark: C.s4, outline: C.ink });
    const handle = mask(['##', '##', '##', '##', '##', '##', '##', '##'],
      { fill: C.wood, light: C.plank, dark: C.woodDark, outline: C.ink });
    return compose(head.w, head.h + handle.h - 1, [[handle, 5, head.h - 1], [head, 0, 0]]);
  };

  /** A rolled-out blueprint: a grid and a sketch on blue paper. `sketched` is how many columns of the sketch are drawn. */
  S.blueprint = (sketched = 8) => sprite([
    '.oooooooooooo.',
    'oWWWWWWWWWWWwo',
    'owbbbbbbbbbbwo',
    'owbccccccccbwo',
    'owbcbbcbbccbwo',
    'owbcbbcbbccbwo',
    'owbccccccccbwo',
    'owbcbbcbbccbwo',
    'owbcbbcbbccbwo',
    'owbccccccccbwo',
    'owbbbbbbbbbbwo',
    'owwwwwwwwwwwwo',
    '.oooooooooooo.',
  ].map((row) => [...row].map((ch, x) => (ch === 'c' && x - 3 >= sketched ? 'b' : ch)).join('')), { o: C.ink, W: C.white, w: C.chalkDim, b: C.b5, c: C.b8 });

  // ------------------------------------------------------------- movement
  /** Where the loop is: frame `at` of `frames`. `show` sets it and everything that moves reads it. A PNG is frame 0. */
  const clock = { at: 0, frames: 24 };

  /** A sine wave from -1 to 1 that fits `times` whole periods into 24 frames. It is 0 on the first frame. */
  function sway(times = 1) {
    return Math.sin(2 * Math.PI * clock.at * times / 24);
  }

  /** How far (0..1) something is on its way that starts over `times` times per loop. It is `phase` on the first frame. */
  function loop(times = 1, phase = 0) {
    return ((clock.at * times / clock.frames + phase) % 1 + 1) % 1;
  }

  /** How far (0..1) something is that happens once per loop, from `start` and for `length` (both parts of the loop). */
  function during(start, length) {
    return Math.max(0, Math.min(1, (loop() - start) / length));
  }

  /** A flame that breathes: -1 low, 0 as on the PNG, 1 high. */
  function flicker() {
    return Math.round(0.9 * sway() + 0.9 * sway(3));
  }

  /** A shine that sweeps over a sprite once per loop, from the top left. `t` is how far it is. */
  function glint(spr, t = loop(), color = '#ffffff', keep = C.ink) {
    const at = Math.round(t * (spr.w + spr.h + 6)) - 3;
    return { w: spr.w, h: spr.h, data: spr.data.map((row, y) => row.map((c, x) => (
      c && c !== keep && at > 0 && x + y >= at && x + y < at + 3 ? mix(c, color, x + y === at + 1 ? 0.6 : 0.3) : c))) };
  }

  /**
   * Sparks above a fire, one per [x, y, colour] on the first frame. They rise from `base` to `top`, where they burn
   * out, `times` times per loop.
   */
  function sparks(ctx, list, base, top, times = 1, mask = () => true) {
    list.forEach(([x, y, color], i) => {
      const t = loop(times, (base - y) / (base - top)), Y = base - Math.round(t * (base - top));
      const X = x + Math.round(1.2 * (Math.sin(2 * Math.PI * loop(2) + i) - Math.sin(i)));
      if (mask(X, Y)) px(ctx, X, Y, clock.at > 0 && t > 0.85 ? C.ember : color);
    });
  }

  /** A sparkle that shrinks to its core and grows back, `times` times per 24 frames. It is full on the first frame. */
  function twinkle(ctx, spr, x, y, times = 1) {
    const reach = Math.round(1 + 1.4 * Math.cos(2 * Math.PI * clock.at * times / 24)), m = (spr.w - 1) / 2;
    for (let j = 0; j < spr.h; j++) for (let i = 0; i < spr.w; i++) {
      if (Math.hypot(i - m, j - m) <= reach) px(ctx, x + i, y + j, spr.data[j][i]);
    }
  }

  /** Paints the art `scale` times as big into `into`, and lets the renderer ask for every other frame of the loop. */
  function show(w, h, scale, paint, frames = 1, into = document.getElementById('art')) {
    const big = canvas(w * scale, h * scale), out = big.getContext('2d');
    out.imageSmoothingEnabled = false;
    into.prepend(big);
    global.FRAMES = frames;
    global.renderFrame = (at) => {
      clock.at = at;
      clock.frames = frames;
      const art = canvas(w, h);
      paint(art.getContext('2d', { willReadFrequently: true }));
      out.clearRect(0, 0, big.width, big.height);
      out.drawImage(art, 0, 0, big.width, big.height);
    };
    global.renderFrame(0);
    ready();
  }

  // ------------------------------------------------------------- scenery
  /** Blueprint paper: a faint square grid every `n` pixels, a little stronger every fourth line. */
  function grid(ctx, x0, y0, w, h, n, minor, major, mask) {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const gx = x % n === 0, gy = y % n === 0;
        if ((!gx && !gy) || (mask && !mask(x, y))) continue;
        const M = (gx && x % (n * 4) === 0) || (gy && y % (n * 4) === 0);
        px(ctx, x, y, M ? major : minor);
      }
    }
  }

  /** Workshop floor boards, `h` rows from `y0` down. */
  function boards(ctx, x0, y0, w, h, inside, lit) {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        if (!inside(x, y)) continue;
        const row = Math.floor((y - y0 - 1) / 3), k = (y - y0 - 1) % 3;
        let col;
        if (y === y0) col = lit && lit(x, y) ? '#d99a5c' : '#9a6536';
        else if (k === 2 || (x + row * 13) % 27 === 0) col = C.woodDeep;
        else col = k === 0 ? '#6b4324' : '#583519';
        px(ctx, x, y, col);
      }
    }
  }

  /** An inventory slot: sunken, dark, `n` pixels wide with its border. */
  function slot(ctx, x, y, n, col = { bg: C.b1, dark: C.b0, light: C.b5 }) {
    rect(ctx, x, y, n, n, col.bg);
    rect(ctx, x, y, n, 1, col.dark);
    rect(ctx, x, y, 1, n, col.dark);
    rect(ctx, x, y + n - 1, n, 1, col.light);
    rect(ctx, x + n - 1, y, 1, n, col.light);
  }

  // ------------------------------------------------------------- the mod icon
  /**
   * A furnace pieced together from every stone lying around, which is what the
   * mod is about. Seen from slightly above; 24×23 plus the outline.
   */
  S.patchworkFurnace = (lick = () => 0) => {
    const W = 24, H = 23;
    const data = Array.from({ length: H }, () => Array(W).fill(null));
    const set = (x, y, c) => { if (y >= 0 && y < H && x >= 0 && x < W) data[y][x] = c; };
    // One stone of the front, w×h, with a dark joint along its right and bottom edge.
    const block = (kind, x0, y0, w, h) => {
      const s = STONES[kind], tex = stoneTexture(kind);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const tl = x === 0 || y === 0, br = x === w - 1 || y === h - 1;
        set(x0 + x, y0 + y, br ? s.dark : tl ? s.light : tex(x0 + x, y0 + y));
      }
    };
    // The top, tapering a little towards the back.
    const tops = ['diorite', 'granite', 'smooth', 'tuff'];
    for (let y = 0; y < 4; y++) {
      const inset = 2 - Math.floor(y / 2) ;
      for (let x = inset; x < W - inset; x++) {
        const s = STONES[tops[Math.min(3, Math.floor((x - inset) / ((W - 2 * inset) / 4)))]];
        set(x, y, y === 0 ? s.fill : y === 3 ? s.light : s.b);
      }
    }
    // The front, course by course.
    block('granite', 0, 4, 8, 6); block('calcite', 8, 4, 9, 6); block('deepslate', 17, 4, 7, 6);
    block('andesite', 0, 10, 5, 6); block('tuff', 19, 10, 5, 6);
    block('blackstone', 0, 16, 5, 7); block('granite', 19, 16, 5, 7);
    // The mouth, with an arched top and a proper fire in it.
    const fire = [
      '..kkkkkkkkkk..',
      '.kkkkkkkkkkkk.',
      'kkkkkekkkkkkkk',
      'kkkkeekkkekkkk',
      'kkekefekeekkkk',
      'kkeefffeefekek',
      'kkefhffffhfeek',
      'kefhhffhfhhfek',
      'kefhchhchchhfe',
      'efhccwccwcchfe',
      'fhccwwwwwwcchf',
      'LLLLLLLLLLLLLL',
      'DDDDDDDDDDDDDD',
    ];
    const pal = { k: '#191316', e: C.ember, f: C.flame, h: C.flameHot, c: C.flameCore, w: C.white, L: STONES.smooth.light, D: STONES.smooth.dark };
    // `lick(i)` is how much taller the flames are in column i.
    fire.forEach((r, j) => [...r].forEach((ch, i) => {
      if (ch === '.') set(5 + i, 10 + j, STONES[i < 7 ? 'andesite' : 'tuff'].dark);
      else if (j > 10) set(5 + i, 10 + j, pal[ch]);
      else set(5 + i, 10 + j, pal[fire[Math.max(0, Math.min(10, j + lick(i)))][i]] || pal.k);
    }));
    return outline({ w: W, h: H, data });
  };

  /** The icon moves in icon.gif: this many frames, then it starts over. The first frame is icon.png. */
  const ICON_FRAMES = 24;

  /** The mod icon: the patchwork furnace on blueprint paper, with a bright plus. */
  function icon(f = 0) {
    // Two waves run through the fire in opposite directions. Both start at 0, so the first frame is the fire as drawn.
    const turn = 2 * Math.PI * f / ICON_FRAMES;
    const lick = (i) => Math.round(1.1 * (Math.sin(2 * turn + i * 0.9) - Math.sin(i * 0.9)) + 0.8 * (Math.sin(3 * turn - i * 1.7) - Math.sin(-i * 1.7)));
    const W = 32, H = 32;
    const sub = canvas(W, H);
    const c = sub.getContext('2d', { willReadFrequently: true });
    rect(c, 0, 0, W, H, C.b3);
    const inside = frame(c, W, H, 3, C.ink, null);
    const inner = (x, y) => inside(x, y) && x > 0 && y > 0 && x < W - 1 && y < H - 1;
    vGradient(c, 1, 1, W - 2, H - 2, [C.b2, C.b3, C.b4]);
    glow(c, 14, 18, 20, [C.b3, C.b4, C.b5], inner);
    // The grid on the paper, a shade lighter than whatever is under it.
    const read = () => {
      const d = c.getImageData(0, 0, W, H).data;
      return (x, y) => '#' + [0, 1, 2].map((k) => d[(y * W + x) * 4 + k].toString(16).padStart(2, '0')).join('');
    };
    let at = read();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (inner(x, y) && (x % 6 === 3 || y % 6 === 4)) px(c, x, y, shade(at(x, y), 1.28));
    }

    // The furnace, with its shadow on the paper.
    const art = S.patchworkFurnace(lick), ax = 2, ay = 6;
    at = read();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const row = art.data[y - ay - 1];
      if (inner(x, y) && row && row[x - ax - 2]) px(c, x, y, shade(at(x, y), 0.5));
    }
    draw(c, art, ax, ay);
    // Sparks, as far as the top of the arch.
    [[12, 2], [16, 9], [14, 16]].forEach(([x, start], i) => {
      const age = f - start;
      if (age >= 0 && age < 5) px(c, x + Math.round(Math.sin(age + i)), 21 - age, age < 3 ? C.flameHot : C.ember);
    });
    // The plus bobs up and down, and a glint runs over it.
    const plus = S.plus(9, 3), py = 1 + (f > 5 && f < 18 ? 1 : 0), glint = f * 2 - 8;
    draw(c, plus, 20, py);
    plus.data.forEach((row, j) => row.forEach((col, i) => {
      if (col && col !== C.ink && (i + j === glint || i + j === glint + 1)) px(c, 20 + i, py + j, C.white);
    }));

    // Bevelled edge: lit along the top and left, in shadow along the bottom and right.
    frame(c, W, H, 3, C.ink, null);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!inner(x, y)) continue;
      const tl = !inner(x - 1, y) || !inner(x, y - 1), br = !inner(x + 1, y) || !inner(x, y + 1);
      if (tl && !br) px(c, x, y, C.b7);
      else if (br && !tl) px(c, x, y, C.b1);
    }
    return sub;
  }

  /** Marks the page as finished once fonts are loaded (the renderer waits on this). */
  function ready() {
    document.fonts.ready.then(() => requestAnimationFrame(() => { document.body.dataset.ready = '1'; }));
  }

  function param(name, fallback) {
    const v = new URLSearchParams(location.search).get(name);
    return v === null ? fallback : v;
  }

  global.PX = {
    C, STONES, SWAP, IRON, GOLD, S,
    rng, canvas, px, rect, scaled, shade, mix, dither, vGradient, glow,
    sprite, bevel, mask, shaded, draw, compose, outline, spriteCanvas,
    stoneTexture, stoneBlock, planksBlock, glassBlock, metalBlock, slot, grid, boards,
    clock, sway, loop, during, flicker, glint, sparks, twinkle, show,
    frame, icon, ready, param,
  };
})(window);
