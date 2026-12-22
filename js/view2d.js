// 2D stern view, plus the small drawing helpers (AWAVA._draw) shared with view3d.js and chart.js.
var AWAVA = (typeof AWAVA === "undefined") ? {} : AWAVA;

AWAVA._draw = (function () {
  "use strict";
  var FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  var FALLBACK = {
    bg: "#eef1f3", panel: "#ffffff", ink: "#1c2730", muted: "#5d6b76", line: "#cfd7dd",
    water: "#8fc1d6", "water-deep": "#3f7f9e", a: "#c8501e", b: "#1f6fb8", warn: "#c22f2f"
  };
  var probe = null, cache = {};

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function num(v, d) { return (typeof v === "number" && isFinite(v)) ? v : d; }

  // Any CSS colour (hex, hsl, oklch, var(--x)...) -> [r,g,b] 0..255.
  function rgb(str, fallback) {
    str = String(str || "").trim();
    var m = /^var\(\s*(--[\w-]+)/.exec(str);
    if (m) str = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
    if (!str) str = fallback || "#888888";
    if (cache[str]) return cache[str];
    if (!probe) {
      var c = document.createElement("canvas");
      c.width = c.height = 1;
      probe = c.getContext("2d", { willReadFrequently: true });
    }
    probe.fillStyle = fallback || "#888888";
    probe.fillStyle = str;
    probe.fillRect(0, 0, 1, 1);
    var d = probe.getImageData(0, 0, 1, 1).data;
    return (cache[str] = [d[0], d[1], d[2]]);
  }
  function css(c, a) {
    return "rgba(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + "," + (a == null ? 1 : a) + ")";
  }
  function mix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function lum(c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }

  function theme() {
    var cs = getComputedStyle(document.documentElement), t = {};
    for (var k in FALLBACK) t[k] = rgb(cs.getPropertyValue("--" + k), FALLBACK[k]);
    t.deep = t["water-deep"];
    t.dark = lum(t.panel) < 0.4;
    return t;
  }

  // Match the backing store to the CSS size. Returns {w, h, dpr, visible}.
  function fit(canvas) {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    var visible = w > 0 && h > 0;
    var dpr = clamp(window.devicePixelRatio || 1, 1, 3);
    w = w || 260; h = h || 200;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    return { w: w, h: h, dpr: dpr, visible: visible };
  }

  // Water height in metres at (x, z). Same formula in the 3D vertex shader.
  function waveAmp(level) { return 0.005 + 0.045 * clamp(num(level, 0), 0, 1); }
  function wave(x, z, t, amp) {
    return amp * (0.5 * Math.sin(5 * x + 1.1 * t + 0.8 * z) +
                  0.3 * Math.sin(9 * x - 1.7 * t + 2 * z) +
                  0.2 * Math.sin(x + 3.1 * z - 1.3 * t));
  }

  // Body proportions relative to a 75 kg adult; null = nobody aboard.
  function person(mass) {
    mass = num(mass, 0);
    if (mass < 1) return null;
    return { h: Math.pow(mass / 75, 1 / 3), w: Math.pow(mass / 75, 0.4) };
  }
  function sink(mass) { return 0.075 * clamp(num(mass, 0), 0, 120) / 90; }  // m, extra draught

  // Drawn length of the jet arrow in metres. Fixed scale, so both boats compare directly.
  // Proportional up to JET_MAX; beyond that the arrow stops growing and gets a second head.
  var JET_MAX = 300;
  function jetLen(us) { return 0.42 * clamp(num(us, 0), 0, JET_MAX) / JET_MAX; }

  function normState(s) {
    s = s || {};
    return {
      roll: num(s.roll, 0), push: num(s.push, 0),
      pushL: s.off ? 0 : Math.max(0, num(s.pushL, 0)),
      pushR: s.off ? 0 : Math.max(0, num(s.pushR, 0)),
      limit: num(s.limit, 0), off: !!s.off, tipped: !!s.tipped,
      mass: num(s.mass, 0), standing: s.posture === "standing" && num(s.mass, 0) >= 1, waveLevel: num(s.waveLevel, 0), time: num(s.time, 0),
      color: s.color || "var(--a)"
    };
  }

  // Text in fixed-width digit cells, so a changing number does not jitter.
  function monoText(ctx, str, x, y) {
    var cell = ctx.measureText("0").width;
    for (var i = 0; i < str.length; i++) {
      var ch = str[i], w = ctx.measureText(ch).width;
      var adv = (ch >= "0" && ch <= "9") || ch === "+" || ch === "−" || ch === " " ? cell : w;
      ctx.fillText(ch, x + (adv - w) / 2, y);
      x += adv;
    }
    return x;
  }
  function fmtRoll(r) {
    var a = Math.abs(r).toFixed(1);
    return (a === "0.0" ? " " : r > 0 ? "+" : "−") + a + "°";
  }

  function pill(ctx, text, x, y, size, fill, stroke, ink) {
    ctx.font = "600 " + size + "px " + FONT;
    var w = ctx.measureText(text).width + size * 1.3, h = size * 1.75;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, h / 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.25; ctx.stroke(); }
    ctx.fillStyle = ink;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(text, x + size * 0.65, y + h / 2 + 0.5);
    ctx.textBaseline = "alphabetic";
    return h;
  }

  var GAIN = 10, SPAN = 6;  // dial: 1 deg of roll = 10 deg of needle, up to +-6 deg

  // Readout (top left), status pills, magnified dial (top right).
  function hud(ctx, W, H, s, th) {
    var col = rgb(s.color, "#c8501e");
    var pad = W < 340 ? 9 : 14;
    var big = Math.round(clamp(Math.min(W * 0.1, H * 0.15), 25, 50));
    var small = W < 340 || H < 240 ? 11 : 12.5;
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    ctx.font = "600 " + big + "px " + FONT;
    ctx.fillStyle = css(s.tipped ? th.warn : th.ink);
    var y = pad + big * 0.8;
    monoText(ctx, fmtRoll(s.roll), pad - big * 0.08, y);
    y += small + 7;
    ctx.font = small + "px " + FONT;
    ctx.fillStyle = css(th.muted);
    ctx.fillText(Math.abs(s.roll) < 0.05 ? "水平" : s.roll > 0 ? "右舷低" : "左舷低", pad + 1, y);
    y += 8;
    if (s.tipped) y += pill(ctx, "已翻", pad, y, small + 2, css(th.warn), null, lum(th.warn) > 0.55 ? "#111" : "#fff") + 5;
    if (s.off) pill(ctx, "电机关闭", pad, y, small, css(th.panel, 0.85), css(th.muted), css(th.ink));

    // Dial
    var R = clamp(Math.min(W * 0.125, H * 0.19), 32, 66);
    var half = SPAN * GAIN * Math.PI / 180;
    var cx = W - pad - R * Math.sin(half) - 8, cy = pad + R + 10;
    var i, a, over = Math.abs(s.roll) > SPAN;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R, -Math.PI / 2 - half, -Math.PI / 2 + half);
    ctx.closePath();
    ctx.fillStyle = css(th.panel, 0.82);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, R, -Math.PI / 2 - half, -Math.PI / 2 + half);
    ctx.strokeStyle = css(th.muted);
    ctx.lineWidth = 1;
    ctx.stroke();
    var n = clamp(s.roll, -SPAN, SPAN) * GAIN * Math.PI / 180;
    ctx.beginPath();  // swept wedge from zero
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R - 1, -Math.PI / 2 + Math.min(0, n), -Math.PI / 2 + Math.max(0, n));
    ctx.closePath();
    ctx.fillStyle = css(over ? th.warn : col, 0.2);
    ctx.fill();
    ctx.font = (R < 40 ? 9.5 : 10.5) + "px " + FONT;
    ctx.textAlign = "center";
    for (i = -SPAN; i <= SPAN; i++) {
      a = i * GAIN * Math.PI / 180;
      var lab = i % (R < 40 ? 6 : 2) === 0, len = i % 2 === 0 ? 7 : 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
      ctx.lineTo(cx + Math.sin(a) * (R - len), cy - Math.cos(a) * (R - len));
      ctx.strokeStyle = css(i === 0 ? th.ink : th.muted);
      ctx.stroke();
      if (lab) {
        ctx.fillStyle = css(th.muted);
        ctx.fillText(String(Math.abs(i)), cx + Math.sin(a) * (R + 8), cy - Math.cos(a) * (R + 8) + 3.5);
      }
    }
    ctx.beginPath();  // needle
    ctx.moveTo(cx - Math.cos(n) * 2.5, cy - Math.sin(n) * 2.5);
    ctx.lineTo(cx + Math.sin(n) * (R - 3), cy - Math.cos(n) * (R - 3));
    ctx.lineTo(cx + Math.cos(n) * 2.5, cy + Math.sin(n) * 2.5);
    ctx.closePath();
    ctx.fillStyle = css(over ? th.warn : col);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, 7);
    ctx.fillStyle = css(th.ink);
    ctx.fill();
    ctx.font = (R < 40 ? 10 : 11) + "px " + FONT;
    var cap = over ? "超出 ±6° 量程" : "指针放大 " + GAIN + " 倍", cw = ctx.measureText(cap).width;
    var tx = Math.min(cx, W - 4 - cw / 2);
    ctx.fillStyle = css(th.panel, 0.88);
    ctx.fillRect(tx - cw / 2 - 3, cy + 6, cw + 6, 14);
    ctx.fillStyle = css(over ? th.warn : th.muted);
    ctx.fillText(cap, tx, cy + 16);
    ctx.restore();
  }

  // Thruster pose from the CAD model, boat frame, starboard side: rotor centre, and how far the jet is turned from
  // straight down towards the keel. The rotor axis is about 35 deg above horizontal.
  var POD = { x: 0.43, y: -0.16, turn: 55 * Math.PI / 180, nx: 0.57, ny: -0.82 };

  function motorText(side, us, off, W) {
    var name = W < 340 ? side : side + "侧电机";
    return off ? name + " 关" : name + " " + Math.round(us) + " µs";
  }

  return {
    FONT: FONT, clamp: clamp, num: num, rgb: rgb, css: css, mix: mix, lum: lum, theme: theme, fit: fit,
    waveAmp: waveAmp, wave: wave, person: person, sink: sink, jetLen: jetLen, POD: POD, JET_MAX: JET_MAX, normState: normState,
    fmtRoll: fmtRoll, hud: hud, motorText: motorText
  };
})();

AWAVA.createView2D = function (canvas) {
  "use strict";
  var D = AWAVA._draw, css = D.css, mix = D.mix;
  var ctx = canvas.getContext("2d");
  var th, box, last = null, dead = false;
  var PIVOT = 0.17;   // m above the waterline: roll axis and reference line
  var ARC = 1.03;     // m, radius of the true-angle protractor

  // Boat-frame path helper: metres, y up.
  function path(pts, close) {
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (i === 0) ctx.moveTo(p[0], -p[1]);
      else if (p.length === 2) ctx.lineTo(p[0], -p[1]);
      else ctx.bezierCurveTo(p[0], -p[1], p[2], -p[3], p[4], -p[5]);
    }
    if (close) ctx.closePath();
  }
  function paint(fill, stroke, lw) {
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
  }

  function drawHull(col, px) {
    var edge = css(mix(col, [0, 0, 0], 0.5));
    // Sit-on hull: wide, flat, shallow tunnel in the middle.
    path([[-0.41, 0.17], [-0.42, 0.02, -0.36, -0.1, -0.23, -0.12], [-0.15, -0.13, -0.09, -0.085, 0, -0.085],
      [0.09, -0.085, 0.15, -0.13, 0.23, -0.12], [0.36, -0.1, 0.42, 0.02, 0.41, 0.17]], true);
    var g = ctx.createLinearGradient(0, -0.17, 0, 0.13);
    g.addColorStop(0, css(mix(col, [255, 255, 255], 0.12)));
    g.addColorStop(1, css(mix(col, [0, 0, 0], 0.28)));
    paint(g, edge, 1.4 * px);
    path([[-0.375, 0.07], [-0.2, 0.055, 0.2, 0.055, 0.375, 0.07]]);
    paint(null, css(mix(col, [0, 0, 0], 0.32), 0.7), 1.1 * px);
    // Gunwale and deck
    path([[-0.425, 0.165], [-0.425, 0.205], [-0.2, 0.235, 0.2, 0.235, 0.425, 0.205], [0.425, 0.165]], true);
    paint(css(mix(col, [255, 255, 255], 0.32)), edge, 1.2 * px);
  }

  function drawSeat(px, empty) {
    var frame = css(mix(th.muted, th.ink, 0.4)), cloth = css(mix(th.muted, th.panel, empty ? 0.35 : 0.15));
    path([[-0.2, 0.22], [-0.2, 0.29], [0.2, 0.29], [0.2, 0.22]]);
    paint(null, frame, 2 * px);
    ctx.beginPath(); ctx.roundRect(-0.215, -0.33, 0.43, 0.055, 0.02);
    paint(cloth, frame, 1.2 * px);
    ctx.beginPath(); ctx.roundRect(-0.185, -0.62, 0.37, 0.27, 0.045);
    paint(cloth, frame, 1.4 * px);
    path([[-0.1, 0.38], [-0.1, 0.59]]); paint(null, frame, 0.8 * px);
    path([[0.1, 0.38], [0.1, 0.59]]); paint(null, frame, 0.8 * px);
  }

  // Standing in front of the seat: legs first, then the shared upper body at hip height.
  var LEG = 0.84, DECK = 0.225;
  function drawLegs(b, px, line) {
    [-1, 1].forEach(function (k) {
      ctx.lineCap = ctx.lineJoin = "round";
      path([[k * 0.09, 0.02], [k * 0.135, -0.4], [k * 0.15, -LEG + 0.07]]);
      ctx.strokeStyle = line; ctx.lineWidth = 0.13; ctx.stroke();
      ctx.strokeStyle = "#56636e"; ctx.lineWidth = 0.13 - 2.2 * px; ctx.stroke();
      ctx.lineCap = "butt"; ctx.lineJoin = "miter";
      ctx.beginPath(); ctx.ellipse(k * 0.16, LEG - 0.03, 0.065, 0.04, 0, 0, 7);
      paint("#2c363e", line, 1 * px);
    });
  }

  function drawPerson(b, px, standing) {
    var line = css(th.dark ? [10, 14, 18] : mix(th.ink, [0, 0, 0], 0.2));
    var skin = "#d3a684", shirt = "#8b98a3", vest = "#4a5863", hat = "#e5dfd0";
    ctx.save();
    ctx.translate(0, -(standing ? DECK + LEG * b.h : 0.32));
    ctx.scale(b.w, b.h);
    px /= Math.sqrt(b.w * b.h);
    if (standing) drawLegs(b, px, line);
    // Knees and thighs either side of the seat
    [-1, 1].forEach(function (k) {
      if (!standing) {
        ctx.beginPath(); ctx.ellipse(k * 0.185, -0.075, 0.085, 0.075, 0, 0, 7);
        paint("#56636e", line, 1.1 * px);
      }
      // Arm: shoulder, elbow, hand on the knee
      ctx.lineCap = ctx.lineJoin = "round";
      path(standing ? [[k * 0.195, 0.5], [k * 0.31, 0.26], [k * 0.36, 0.03]] : [[k * 0.195, 0.5], [k * 0.275, 0.27], [k * 0.215, 0.12]]);
      ctx.strokeStyle = line; ctx.lineWidth = 0.088; ctx.stroke();
      ctx.strokeStyle = shirt; ctx.lineWidth = 0.088 - 2.2 * px; ctx.stroke();
      ctx.lineCap = ctx.lineJoin = "miter"; ctx.lineCap = "butt";
      ctx.beginPath(); ctx.arc(k * (standing ? 0.365 : 0.212), standing ? -0.01 : -0.115, 0.038, 0, 7);
      paint(skin, line, 1 * px);
    });
    path([[-0.05, 0.66], [-0.05, 0.56], [0.05, 0.56], [0.05, 0.66]], true);
    paint(skin, line, 1 * px);
    path([[-0.165, 0], [-0.175, 0.2, -0.18, 0.3, -0.215, 0.49], [-0.19, 0.57, -0.11, 0.575, -0.05, 0.595],
      [0.05, 0.595], [0.11, 0.575, 0.19, 0.57, 0.215, 0.49], [0.18, 0.3, 0.175, 0.2, 0.165, 0]], true);
    paint(shirt, line, 1.3 * px);
    path([[-0.17, 0.07], [-0.18, 0.25, -0.175, 0.36, -0.165, 0.555], [-0.08, 0.585, 0.08, 0.585, 0.165, 0.555],
      [0.175, 0.36, 0.18, 0.25, 0.17, 0.07]], true);
    paint(vest, line, 1.1 * px);
    path([[-0.17, 0.2], [0.17, 0.2]]); paint(null, "rgba(255,255,255,.45)", 1.6 * px);
    path([[-0.17, 0.4], [0.17, 0.4]]); paint(null, "rgba(255,255,255,.45)", 1.6 * px);
    ctx.beginPath(); ctx.ellipse(0, -0.735, 0.088, 0.112, 0, 0, 7);
    paint(skin, line, 1.2 * px);
    path([[-0.092, 0.75], [-0.095, 0.9, 0.095, 0.9, 0.092, 0.75]], true);
    paint(hat, line, 1.2 * px);
    ctx.beginPath(); ctx.ellipse(0, -0.752, 0.15, 0.022, 0, 0, 7);
    paint(hat, line, 1.2 * px);
    ctx.restore();
  }

  function drawThruster(k, us, s, col, px) {
    var x = 0, on = us > 0.5, P = D.POD;
    var metal = css(mix(th.muted, th.panel, 0.25)), dark = css(mix(th.muted, th.ink, 0.55));
    // Strut from the hull side to the pod, square to the mounting face
    path([[k * P.x, P.y], [k * (P.x - P.nx * 0.17), P.y - P.ny * 0.17]]);
    paint(null, dark, 0.036); paint(null, metal, 0.036 - 2.2 * px);
    ctx.save(); podFrame(k);
    // Duct with a propeller
    if (s.off) ctx.setLineDash([3 * px, 2.5 * px]);
    path([[x - 0.085, -0.09], [x - 0.07, -0.23], [x + 0.07, -0.23], [x + 0.085, -0.09]], true);
    paint(s.off ? css(th.panel, 0.35) : on ? css(col) : metal, s.off ? css(th.ink, 0.75) : dark, 1.5 * px);
    ctx.setLineDash([]);
    var spin = on ? Math.abs(Math.cos(s.time * 23)) * 0.6 + 0.4 : 1;
    path([[x - 0.062 * spin, -0.165], [x + 0.062 * spin, -0.165]]);
    paint(null, on ? css(mix(col, [255, 255, 255], 0.75)) : dark, 2.4 * px);
    ctx.beginPath(); ctx.ellipse(x, 0.155, 0.02, 0.042, 0, 0, 7);
    paint(dark);
    ctx.restore();
  }
  // Inside this frame the jet leaves straight down from x = 0, and the duct centre is at y = -0.165.
  function podFrame(k) {
    ctx.translate(k * D.POD.x, -D.POD.y); ctx.rotate(k * D.POD.turn); ctx.translate(0, -0.165);
  }

  function drawJet(k, us, s, px) {
    var x = 0, y0 = -0.235;
    ctx.save(); podFrame(k); jetShape(x, y0, us, s, px); ctx.restore();
  }
  function jetShape(x, y0, us, s, px) {
    if (!s.off && s.limit > 0 && s.limit <= D.JET_MAX) {  // tick at the allowed maximum, if the arrow can reach it
      var yl = y0 - D.jetLen(s.limit) - 0.012;
      path([[x - 0.1, yl], [x + 0.1, yl]]);
      ctx.setLineDash([2.5 * px, 2.5 * px]);
      paint(null, css(th.dark ? th.ink : mix(th.deep, th.ink, 0.6), 0.6), 1 * px);
      ctx.setLineDash([]);
    }
    if (us < 0.5) return;
    var L = D.jetLen(us), plume = L * 1.25 + 0.03, wide = 0.065 + plume * 0.16;
    path([[x - 0.065, y0], [x + 0.065, y0], [x + wide, y0 - plume], [x - wide, y0 - plume]], true);
    var g = ctx.createLinearGradient(0, -y0, 0, -y0 + plume);
    g.addColorStop(0, "rgba(255,255,255,.9)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    paint(g);
    ctx.setLineDash([5 * px, 6 * px]);
    ctx.lineDashOffset = -s.time * 90 * px;
    [-0.75, 0.75].forEach(function (q) {
      path([[x + q * 0.065, y0], [x + q * wide, y0 - plume]]);
      paint(null, "rgba(255,255,255,.85)", 1.3 * px);
    });
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    // Solid arrow: length proportional to the command
    var head = Math.min(L, 0.075), hw = head * 0.6, aw = Math.min(0.02, hw * 0.45);
    path([[x - aw, y0], [x + aw, y0], [x + aw, y0 - L + head], [x + hw, y0 - L + head], [x, y0 - L],
      [x - hw, y0 - L + head], [x - aw, y0 - L + head]], true);
    paint("#16222c");
    if (us > D.JET_MAX) {
      path([[x - hw, y0 - L + head * 1.9], [x + hw, y0 - L + head * 1.9], [x, y0 - L + head * 0.9]], true);
      paint("#16222c");
    }
  }

  function draw(state) {
    if (dead) return;
    if (!box) resize();
    var s = last = D.normState(state);
    var W = box.w, H = box.h, col = D.rgb(s.color, "#c8501e");
    var S = Math.min(W / 2.45, H / (s.standing ? 2.85 : 1.93)), px = 1 / S;       // S: pixels per metre
    var X0 = W / 2, Y0 = H - 0.72 * S;                        // waterline on screen
    var amp = D.waveAmp(s.waveLevel), i;
    var heave = D.wave(0, 0, s.time, amp) * 0.6;
    var rad = s.roll * Math.PI / 180;

    ctx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    ctx.fillStyle = css(th.panel);
    ctx.fillRect(0, 0, W, H);

    var surf = new Path2D(), body = new Path2D();
    for (i = 0; i <= W + 5; i += 5) {
      var yy = Y0 - D.wave((i - X0) / S, 0, s.time, amp) * S;
      if (i === 0) { surf.moveTo(i, yy); body.moveTo(i, yy); } else { surf.lineTo(i, yy); body.lineTo(i, yy); }
    }
    body.lineTo(W + 5, H); body.lineTo(0, H); body.closePath();
    var g = ctx.createLinearGradient(0, Y0, 0, H);
    g.addColorStop(0, css(th.water));
    g.addColorStop(1, css(mix(th.water, th.deep, 0.75)));
    ctx.fillStyle = g;
    ctx.fill(body);

    // Boat frame: origin at the hull reference, true roll about PIVOT, canvas rotation is clockwise-positive.
    function boatFrame() {
      ctx.save();
      ctx.translate(X0, Y0 - (PIVOT + heave) * S);
      ctx.rotate(rad);
      ctx.scale(S, S);
      ctx.translate(0, PIVOT + D.sink(s.mass));
    }
    boatFrame();
    var b = D.person(s.mass);
    drawThruster(-1, s.pushL, s, col, px);
    drawThruster(1, s.pushR, s, col, px);
    drawHull(col, px);
    if (b && s.standing) drawPerson(b, px, true);
    drawSeat(px, !b || s.standing);
    if (b && !s.standing) drawPerson(b, px, false);
    ctx.restore();

    // Water in front of the boat
    ctx.fillStyle = css(mix(th.water, th.deep, 0.3), 0.36);
    ctx.fill(body);
    ctx.strokeStyle = css(mix(th.deep, th.dark ? [255, 255, 255] : [0, 0, 0], 0.15));
    ctx.lineWidth = 1.5;
    ctx.stroke(surf);

    boatFrame();
    drawJet(-1, s.pushL, s, px);
    drawJet(1, s.pushR, s, px);
    ctx.restore();

    drawProtractor(s, col, S, X0, Y0 - (PIVOT + heave) * S, rad, W);

    // Motor labels
    var fs = W < 340 ? 11 : 12;
    var lab = th.dark ? [255, 255, 255] : [12, 24, 34];
    function motor(side, us, x, align) {
      var on = us > 0.5;
      ctx.font = (on ? "600 " : "") + fs + "px " + D.FONT;
      ctx.textAlign = align;
      ctx.fillStyle = css(lab, on ? 1 : 0.8);
      ctx.fillText(D.motorText(side, us, s.off, W), x, H - 9);
    }
    motor("左", s.pushL, 10, "left");
    motor("右", s.pushR, W - 10, "right");
    ctx.font = fs + "px " + D.FONT;
    ctx.textAlign = "center";
    ctx.fillStyle = css(lab, 0.8);
    ctx.fillText(b ? Math.round(s.mass) + " kg" + (s.standing ? " 站" : " 坐") : "空船", X0, H - 9);

    D.hud(ctx, W, H, s, th);
    if (s.tipped) {
      ctx.strokeStyle = css(th.warn);
      ctx.lineWidth = 3;
      ctx.strokeRect(1.5, 1.5, W - 3, H - 3);
    }
  }

  // True-angle (1:1) protractor: fixed horizon, ticks each 10 deg, boat line on top.
  function drawProtractor(s, col, S, cx, cy, rad, W) {
    var r = ARC * S, r0 = 0.68 * S, lim = Math.PI / 6;
    ctx.save();
    ctx.translate(cx, cy);
    [0, Math.PI].forEach(function (base) {
      ctx.beginPath();  // wedge between horizon and boat
      ctx.moveTo(Math.cos(base) * r0, Math.sin(base) * r0);
      ctx.arc(0, 0, r, base, base + rad, rad < 0);
      ctx.arc(0, 0, r0, base + rad, base, rad > 0);
      ctx.closePath();
      ctx.fillStyle = css(col, 0.22);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r, base - lim, base + lim);
      ctx.strokeStyle = css(th.ink, 0.45);
      ctx.lineWidth = 1;
      ctx.stroke();
      for (var d = -30; d <= 30; d += 5) {
        var a = base + d * Math.PI / 180, l = d % 10 === 0 ? 7 : 4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        ctx.lineTo(Math.cos(a) * (r + l), Math.sin(a) * (r + l));
        ctx.stroke();
      }
    });
    ctx.strokeStyle = css(th.ink, 0.85);
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(-r - 9, 0); ctx.lineTo(-r0, 0);
    ctx.moveTo(r0, 0); ctx.lineTo(r + 9, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.save();
    ctx.rotate(rad);
    ctx.strokeStyle = css(th.dark ? mix(col, [255, 255, 255], 0.2) : col);
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-r, 0); ctx.lineTo(-r0, 0);
    ctx.moveTo(r0, 0); ctx.lineTo(r, 0);
    ctx.stroke();
    ctx.restore();
    if (W >= 340) {
      ctx.font = "10.5px " + D.FONT;
      ctx.fillStyle = th.dark ? "rgba(255,255,255,.8)" : "rgba(12,24,34,.8)";
      ctx.textAlign = "center";
      var ty = Math.sin(lim) * r + 16;  // under the lower tip, clear of the readout
      ctx.fillText("真实 30°", -Math.cos(lim) * r - 6, ty);
    }
    ctx.restore();
  }

  function resize() {
    if (dead) return;
    th = D.theme();
    box = D.fit(canvas);
    if (last) draw(last);
  }

  if (!canvas.hasAttribute("role")) {
    canvas.setAttribute("role", "img");
    if (!canvas.hasAttribute("aria-label")) canvas.setAttribute("aria-label", "船尾视角：船身左右摇摆");
  }
  resize();
  return {
    resize: resize,
    draw: draw,
    destroy: function () { dead = true; last = null; }
  };
};
