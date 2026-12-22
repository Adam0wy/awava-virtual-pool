// 3D view from behind the stern. Raw WebGL 1. Needs AWAVA._draw from view2d.js.
// World axes: x = starboard, y = up, z = towards the viewer (stern), metres, y = 0 at the calm waterline.
var AWAVA = (typeof AWAVA === "undefined") ? {} : AWAVA;

AWAVA.createView3D = function (canvas) {
  "use strict";
  var D = AWAVA._draw, mix = D.mix;
  var PIVOT = 0.17, TZ = 0.45, HALF = 1.6;    // roll axis height, thruster z, half length
  var TANK = { x: 1.42, z0: -2.0, z1: 2.0, depth: 0.86 };
  var YAW0 = 0, PITCH0 = 12 * Math.PI / 180, FOV = 24 * Math.PI / 180;

  var gl = null, res = null, lost = false, dead = false, last = null, raf = 0;
  var th, box, col = null, colKey = "", parts = [], partsKey = "";
  var yaw = YAW0, pitch = PITCH0;
  var VP = new Float32Array(16), eye = [0, 0, 0];

  // ---------- overlay for the numbers and messages ----------
  var over = document.createElement("canvas"), octx = over.getContext("2d");
  over.setAttribute("aria-hidden", "true");
  over.style.cssText = "position:absolute;pointer-events:none;margin:0;padding:0;border:0;background:none;";
  function placeOverlay() {
    if (!canvas.parentNode) { over.remove(); return; }
    if (over.previousSibling !== canvas) canvas.parentNode.insertBefore(over, canvas.nextSibling);
    var w = canvas.clientWidth, h = canvas.clientHeight, st = over.style;
    st.display = w && h ? "block" : "none";
    if (!w || !h) return;
    st.left = canvas.offsetLeft + canvas.clientLeft + "px";
    st.top = canvas.offsetTop + canvas.clientTop + "px";
    st.width = w + "px"; st.height = h + "px";
    st.borderRadius = getComputedStyle(canvas).borderRadius;
  }
  function message(text) {
    D.fit(over);
    var w = box.w, h = box.h;
    octx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    octx.fillStyle = D.css(th.panel);
    octx.fillRect(0, 0, w, h);
    octx.fillStyle = D.css(th.ink);
    octx.font = "14px " + D.FONT;
    octx.textAlign = "center";
    text.split("\n").forEach(function (s, i, all) { octx.fillText(s, w / 2, h / 2 + (i - (all.length - 1) / 2) * 22, w - 16); });
  }

  // ---------- matrices (column major) ----------
  function mul(a, b, out) {
    out = out || new Float32Array(16);
    for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return out;
  }
  function trs(x, y, z, sx, sy, sz) { return new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, x, y, z, 1]); }
  var IDENT = trs(0, 0, 0, 1, 1, 1);
  // Thruster frame for side k: the jet leaves straight down from x = 0, the duct centre is at y = -0.165.
  function podFrame(k) {
    var a = -k * D.POD.turn, c = Math.cos(a), s = Math.sin(a);
    return mul(new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, k * D.POD.x, D.POD.y, TZ, 1]), trs(0, 0.165, 0, 1, 1, 1));
  }
  var POD = { "-1": podFrame(-1), "1": podFrame(1) };
  // Unit cylinder (y 0..1, radius 1) stretched from p to q.
  function limb(p, q, r, rz) {
    var d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], l = Math.hypot(d[0], d[1], d[2]) || 1e-6;
    var up = [d[0] / l, d[1] / l, d[2] / l], ref = Math.abs(up[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    var x = [up[1] * ref[2] - up[2] * ref[1], up[2] * ref[0] - up[0] * ref[2], up[0] * ref[1] - up[1] * ref[0]];
    var n = Math.hypot(x[0], x[1], x[2]); x = [x[0] / n, x[1] / n, x[2] / n];
    var z = [x[1] * up[2] - x[2] * up[1], x[2] * up[0] - x[0] * up[2], x[0] * up[1] - x[1] * up[0]];
    rz = rz || r;
    return new Float32Array([x[0] * r, x[1] * r, x[2] * r, 0, d[0], d[1], d[2], 0, z[0] * rz, z[1] * rz, z[2] * rz, 0, p[0], p[1], p[2], 1]);
  }
  // Cofactor matrix: transforms normals correctly under non-uniform scale.
  function normalMat(m) {
    return new Float32Array([
      m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8],
      m[9] * m[2] - m[10] * m[1], m[10] * m[0] - m[8] * m[2], m[8] * m[1] - m[9] * m[0],
      m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4]]);
  }

  // ---------- geometry ----------
  // Grid of points -> smooth mesh, normals from neighbouring points.
  function gridMesh(nu, nv, f) {
    var v = [], idx = [], e = 1e-3;
    for (var i = 0; i <= nu; i++) for (var j = 0; j <= nv; j++) {
      var u = i / nu, w = j / nv, p = f(u, w);
      var a = f(Math.min(1, u + e), w), b = f(Math.max(0, u - e), w), c = f(u, Math.min(1, w + e)), d = f(u, Math.max(0, w - e));
      var A = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], B = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
      var n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
      var l = Math.hypot(n[0], n[1], n[2]);
      if (l < 1e-12) n = [0, 1, 0]; else n = [n[0] / l, n[1] / l, n[2] / l];
      v.push(p[0], p[1], p[2], n[0], n[1], n[2]);
      if (i < nu && j < nv) {
        var k = i * (nv + 1) + j;
        idx.push(k, k + nv + 1, k + 1, k + 1, k + nv + 1, k + nv + 2);
      }
    }
    return { v: v, i: idx };
  }
  function sphere() {
    return gridMesh(24, 14, function (u, w) {
      var a = u * 2 * Math.PI, b = (0.002 + w * 0.996) * Math.PI;
      return [Math.sin(b) * Math.sin(a), Math.cos(b), Math.sin(b) * Math.cos(a)];
    });
  }
  function cylinder(r0, r1, caps) {
    var m = gridMesh(24, 1, function (u, w) {
      var a = u * 2 * Math.PI, r = r1 + (r0 - r1) * w;
      return [Math.sin(a) * r, 1 - w, Math.cos(a) * r];
    });
    if (caps) [[0, r0, -1], [1, r1, 1]].forEach(function (c) {
      var o = m.v.length / 6;
      m.v.push(0, c[0], 0, 0, c[2], 0);
      for (var i = 0; i <= 24; i++) {
        var a = i / 24 * 2 * Math.PI;
        m.v.push(Math.sin(a) * c[1], c[0], Math.cos(a) * c[1], 0, c[2], 0);
        if (i < 24) m.i.push(o, o + 1 + i, o + 2 + i);
      }
    });
    return m;
  }
  function cube() {
    var v = [], idx = [], n = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    n.forEach(function (f, k) {
      var a = [f[1], f[2], f[0]], b = [f[1] * a[2] - f[2] * a[1], f[2] * a[0] - f[0] * a[2], f[0] * a[1] - f[1] * a[0]];
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (q) {
        for (var i = 0; i < 3; i++) v.push((f[i] + a[i] * q[0] + b[i] * q[1]) / 2);
        v.push(f[0], f[1], f[2]);
      });
      idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    });
    return { v: v, i: idx };
  }
  // Hull lines. t = -1 bow .. +1 stern.
  function beam(t) { return 0.41 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t), t > 0 ? 3 : 2.3)), 0.72); }
  function sheer(t) { return 0.185 + (t > 0 ? 0.075 : 0.12) * Math.pow(Math.abs(t), 2.6); }
  function keel(t) { return -0.12 + 0.2 * Math.pow(Math.abs(t), 4.5); }
  function station(u) { return Math.sin((u - 0.5) * Math.PI); }   // denser near the tips
  function hull() {
    return gridMesh(56, 22, function (u, w) {
      var t = station(u), b = beam(t), g = sheer(t), k = keel(t), a = w * Math.PI, c = Math.cos(a), s = Math.sin(a);
      return [-b * (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), 0.7), g - (g - k) * Math.pow(Math.abs(s), 0.75), t * HALF];
    });
  }
  function deck() {
    return gridMesh(56, 12, function (u, w) {
      var t = station(u), q = w * 2 - 1;
      return [beam(t) * q, sheer(t) + 0.035 * (1 - q * q) * (1 - 0.6 * t * t), t * HALF];
    });
  }
  function rail() {
    return gridMesh(120, 8, function (u, w) {
      var a = u * 2 * Math.PI, t = Math.sin(a), side = Math.cos(a) < 0 ? -1 : 1, b = beam(t), q = w * 2 * Math.PI;
      return [side * (b + 0.014 * Math.cos(q)), sheer(t) + 0.016 * Math.sin(q), t * (HALF + 0.012)];
    });
  }
  // Flat patch lying just above the deck (foot well, hatch).
  function patch(z0, z1, half, lift) {
    return gridMesh(20, 8, function (u, w) {
      var z = z0 + (z1 - z0) * u, e = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(2 * u - 1), 4)), 0.25), q = (w * 2 - 1);
      var t = z / HALF, x = half * e * q, k = x / Math.max(0.05, beam(t));
      return [x, sheer(t) + 0.035 * (1 - k * k) * (1 - 0.6 * t * t) + lift, z];
    });
  }
  function torso() {  // seated trunk: waist to shoulders, y 0..1, about unit half-width
    return gridMesh(28, 14, function (u, w) {
      var a = u * 2 * Math.PI, y = 1 - w, r = 0.76 + 0.26 * Math.pow(y, 1.4);
      if (y > 0.8) r *= Math.pow(Math.max(0, 1 - Math.pow((y - 0.8) / 0.205, 2)), 0.42);
      var c = Math.cos(a), s = Math.sin(a);
      return [r * (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), 0.8), y, r * (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), 0.8)];
    });
  }
  // Tank faces: attribute = x, level (0 floor, 1 surface), z, plus normal.
  function tankFace(nu, nv, f, n) {
    var m = gridMesh(nu, nv, f);
    for (var i = 0; i < m.v.length; i += 6) { m.v[i + 3] = n[0]; m.v[i + 4] = n[1]; m.v[i + 5] = n[2]; }
    return m;
  }

  // ---------- shaders ----------
  var WAVE = "uniform float uT;uniform float uAmp;" +
    "float wave(vec2 p){return uAmp*(0.5*sin(5.0*p.x+1.1*uT+0.8*p.y)+0.3*sin(9.0*p.x-1.7*uT+2.0*p.y)+0.2*sin(p.x+3.1*p.y-1.3*uT));}";
  var SRC = {
    solid: [
      "attribute vec3 aP;attribute vec3 aN;uniform mat4 uVP,uB,uM;uniform mat3 uN;varying vec3 vN,vW;" +
      "void main(){vec4 w=uB*uM*vec4(aP,1.0);vW=w.xyz;vN=mat3(uB[0].xyz,uB[1].xyz,uB[2].xyz)*(uN*aN);gl_Position=uVP*w;}",
      "precision mediump float;varying vec3 vN,vW;uniform vec4 uC;uniform vec3 uEye;uniform float uFlat;" +
      "void main(){vec3 n=normalize(vN),v=normalize(uEye-vW);if(dot(n,v)<0.0)n=-n;" +
      "vec3 l=normalize(vec3(-0.45,0.8,0.55));float d=max(dot(n,l),0.0);" +
      "float s=pow(max(dot(n,normalize(l+v)),0.0),40.0)*0.16;" +
      "vec3 c=uC.rgb*(0.50+0.12*n.y+0.52*d)+s;gl_FragColor=vec4(mix(c,uC.rgb,uFlat),uC.a);}"],
    tank: [
      "attribute vec3 aP;attribute vec3 aN;uniform mat4 uVP;uniform float uDepth;" + WAVE + "varying vec3 vN,vW;varying float vL;" +
      "void main(){float h=wave(aP.xz);vec3 p=vec3(aP.x,mix(-uDepth,h,aP.y),aP.z);float e=0.02;" +
      "vN=aN.y>0.5?normalize(vec3(h-wave(aP.xz+vec2(e,0.0)),e,h-wave(aP.xz+vec2(0.0,e)))):aN;" +
      "vW=p;vL=aP.y;gl_Position=uVP*vec4(p,1.0);}",
      "precision mediump float;varying vec3 vN,vW;varying float vL;uniform vec3 uTop,uDeep,uEye;uniform float uTopA,uSideA,uTopFace;" +
      "void main(){vec3 n=normalize(vN);if(uTopFace>0.5){vec3 v=normalize(uEye-vW);float f=pow(1.0-max(dot(n,v),0.0),3.0);" +
      "float s=dot(n,normalize(vec3(-0.45,0.8,0.55)))-0.74;vec3 c=uTop*(1.0+1.1*s)+0.10*f;" +
      "gl_FragColor=vec4(c,clamp(uTopA+0.2*f,0.0,1.0));}" +
      "else gl_FragColor=vec4(mix(uDeep,uTop,vL*0.75),uSideA);}"],
    jet: [
      "attribute vec3 aP;attribute vec3 aN;uniform mat4 uVP,uB,uM;varying float vY;varying vec3 vP;" +
      "void main(){vY=aP.y;vP=aP;gl_Position=uVP*uB*uM*vec4(aP,1.0);}",
      "precision mediump float;varying float vY;varying vec3 vP;uniform float uT,uLen;" +
      "void main(){float a=1.0-vY;float s=0.5+0.5*sin(a*uLen*70.0-mod(uT*16.0,6.2831853)+3.0*sin(atan(vP.x,vP.z)*3.0));" +
      "gl_FragColor=vec4(1.0,1.0,1.0,(0.22+0.40*s)*vY);}"]
  };

  function program(src) {
    var p = gl.createProgram(), sh = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map(function (type, i) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src[i]); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
      return s;
    });
    gl.bindAttribLocation(p, 0, "aP"); gl.bindAttribLocation(p, 1, "aN");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    sh.forEach(function (s) { gl.deleteShader(s); });
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (var i = 0; i < n; i++) { var name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p: p, u: u };
  }
  function upload(m) {
    var o = { v: gl.createBuffer(), i: gl.createBuffer(), n: m.i.length };
    gl.bindBuffer(gl.ARRAY_BUFFER, o.v); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(m.v), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, o.i); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(m.i), gl.STATIC_DRAW);
    return o;
  }
  function init() {
    var T = TANK;
    res = {
      solid: program(SRC.solid), tank: program(SRC.tank), jet: program(SRC.jet),
      mesh: {
        sphere: upload(sphere()), cyl: upload(cylinder(1, 1, true)), cone: upload(cylinder(1, 0, true)),
        duct: upload(cylinder(0.8, 1, false)), plume: upload(cylinder(1.9, 1, false)),
        cube: upload(cube()), hull: upload(hull()), deck: upload(deck()), rail: upload(rail()), torso: upload(torso()),
        well: upload(patch(-0.78, 0.32, 0.25, 0.004)), hatch: upload(patch(-1.18, -0.92, 0.13, 0.008)),
        stowage: upload(patch(0.62, 1.2, 0.24, 0.004)),
        top: upload(tankFace(90, 90, function (u, w) { return [T.x * (2 * u - 1), 1, T.z0 + (T.z1 - T.z0) * w]; }, [0, 1, 0]))
      },
      sides: [
        { n: [0, -1, 0], at: [0, -T.depth, 0], m: upload(tankFace(1, 1, function (u, w) { return [T.x * (2 * u - 1), 0, T.z0 + (T.z1 - T.z0) * w]; }, [0, -1, 0])) },
        { n: [0, 0, 1], at: [0, 0, T.z1], m: upload(tankFace(90, 1, function (u, w) { return [T.x * (2 * u - 1), w, T.z1]; }, [0, 0, 1])) },
        { n: [0, 0, -1], at: [0, 0, T.z0], m: upload(tankFace(90, 1, function (u, w) { return [T.x * (2 * u - 1), w, T.z0]; }, [0, 0, -1])) },
        { n: [1, 0, 0], at: [T.x, 0, 0], m: upload(tankFace(90, 1, function (u, w) { return [T.x, w, T.z0 + (T.z1 - T.z0) * u]; }, [1, 0, 0])) },
        { n: [-1, 0, 0], at: [-T.x, 0, 0], m: upload(tankFace(90, 1, function (u, w) { return [-T.x, w, T.z0 + (T.z1 - T.z0) * u]; }, [-1, 0, 0])) }
      ]
    };
    gl.enable(gl.DEPTH_TEST);
    gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  function freeAll() {
    if (!res || !gl) return;
    var k, all = res.sides.map(function (s) { return s.m; });
    for (k in res.mesh) all.push(res.mesh[k]);
    all.forEach(function (m) { gl.deleteBuffer(m.v); gl.deleteBuffer(m.i); });
    ["solid", "tank", "jet"].forEach(function (n) { gl.deleteProgram(res[n].p); });
    res = null;
  }

  // ---------- boat parts (boat frame, y = 0 at the hull reference) ----------
  function buildParts(mass, standing) {
    var P = [];
    function add(mesh, m, color) { P.push({ mesh: mesh, m: m, n: normalMat(m), c: color }); }
    add("hull", IDENT, "hull"); add("deck", IDENT, "deck"); add("rail", IDENT, "dark");
    add("well", IDENT, "well"); add("stowage", IDENT, "well"); add("hatch", IDENT, "dark");
    // Seat: base, back, four frame tubes
    add("cube", trs(0, 0.295, 0.08, 0.42, 0.05, 0.4), "cloth");
    var br = [-0.17, 0.17];
    br.forEach(function (x) {
      add("cyl", limb([x * 1.1, 0.2, 0.22], [x * 1.1, 0.3, 0.22], 0.014), "dark");
      add("cyl", limb([x * 1.1, 0.2, -0.08], [x * 1.1, 0.3, -0.08], 0.014), "dark");
      add("cyl", limb([x * 1.1, 0.29, 0.27], [x * 1.1, 0.64, 0.36], 0.014), "dark");
    });
    add("cube", mul(limb([0, 0.35, 0.285], [0, 0.63, 0.355], 1, 1), trs(0, 0.5, 0, 0.37, 1, 0.03)), "cloth");
    // Thruster on each side: strut and hub (the duct is drawn separately)
    [-1, 1].forEach(function (k) {
      var P = D.POD;
      add("cyl", limb([k * P.x, P.y, TZ], [k * (P.x - P.nx * 0.19), P.y - P.ny * 0.19, TZ], 0.018), "metal");
      add("sphere", mul(POD[k], trs(0, -0.155, 0, 0.024, 0.06, 0.024)), "dark");
    });
    var b = D.person(mass);
    if (b) {
      // Standing: feet on the deck in front of the seat, hips 0.84 m (scaled) higher.
      var base = standing ? trs(0, 0.235 + 0.84 * b.h, -0.34, b.w, b.h, b.w) : trs(0, 0.32, 0.08, b.w, b.h, b.w);
      var put = function (mesh, m, c) { add(mesh, mul(base, m), c); };
      put("torso", trs(0, 0, 0.03, 0.185, 0.6, 0.115), "shirt");
      put("torso", trs(0, 0.05, 0.03, 0.19, 0.525, 0.14), "vest");
      put("cyl", trs(0, 0.57, 0.02, 0.05, 0.09, 0.05), "skin");
      put("sphere", trs(0, 0.735, 0.01, 0.09, 0.115, 0.1), "skin");
      put("sphere", trs(0, 0.775, 0.01, 0.1, 0.092, 0.11), "hat");
      put("cyl", trs(0, 0.755, 0.0, 0.155, 0.014, 0.165), "hat");
      [-1, 1].forEach(function (k) {
        var sh = [k * 0.2, 0.5, 0.03], el = [k * 0.285, 0.27, -0.02], ha = [k * 0.19, 0.17, -0.27];
        var hip = [k * 0.095, 0.07, 0.0], kn = [k * 0.16, 0.2, -0.42], ft = [k * 0.15, -0.05, -0.76];
        if (standing) { el = [k * 0.31, 0.26, 0]; ha = [k * 0.36, 0.03, -0.08]; hip = [k * 0.09, 0.02, 0.03]; kn = [k * 0.135, -0.4, -0.03]; ft = [k * 0.15, -0.79, 0.02]; }
        put("cyl", limb(sh, el, 0.05), "shirt"); put("sphere", trs(sh[0], sh[1], sh[2], 0.055, 0.055, 0.055), "shirt");
        put("sphere", trs(el[0], el[1], el[2], 0.05, 0.05, 0.05), "shirt"); put("cyl", limb(el, ha, 0.042), "skin");
        put("sphere", trs(ha[0], ha[1], ha[2], 0.045, 0.045, 0.045), "skin");
        put("cyl", limb(hip, kn, 0.078), "legs"); put("sphere", trs(kn[0], kn[1], kn[2], 0.08, 0.08, 0.08), "legs");
        put("sphere", trs(hip[0], hip[1], hip[2], 0.1, 0.08, 0.1), "legs");
        put("cyl", limb(kn, ft, 0.056), "legs"); put("sphere", trs(ft[0], ft[1], ft[2] - 0.04, 0.052, 0.05, 0.11), "dark");
      });
    }
    return P;
  }

  function colours(c) {
    var k = function (rgb, a) { return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, a == null ? 1 : a]; };
    var W = [255, 255, 255], B = [0, 0, 0];
    return {
      id: k(c), hull: k(mix(c, W, 0.05)), deck: k(mix(c, W, 0.3)), well: k(mix(c, B, 0.3)),
      dark: k([44, 54, 62]), metal: k([146, 158, 167]), cloth: k([112, 124, 133]),
      shirt: k([150, 164, 175]), vest: k([82, 98, 110]), legs: k([92, 106, 117]), skin: k([214, 170, 138]), hat: k([232, 226, 210]),
      arrow: k([22, 34, 44]), ghost: k(mix(th.panel, th.muted, 0.5), 0.45),
      ink: k(th.ink), line: k(th.dark ? mix(c, W, 0.2) : c), wedge: k(c, 0.3),
      water: k(th.water), deep: k(th.deep), limit: k(th.dark ? th.ink : mix(th.deep, th.ink, 0.6))
    };
  }

  // ---------- drawing ----------
  function bind(m) {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.v);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.i);
    gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
  }
  function solid(mesh, m, n, c, flat) {
    var u = res.solid.u;
    gl.uniformMatrix4fv(u.uM, false, m);
    gl.uniformMatrix3fv(u.uN, false, n || normalMat(m));
    gl.uniform4fv(u.uC, c);
    gl.uniform1f(u.uFlat, flat || 0);
    bind(res.mesh[mesh]);
  }
  function camera() {
    var asp = box.w / box.h, tan = Math.tan(FOV / 2);
    // Fit 2.05 m of height (2.95 m with a standing person) and 2.75 m of width at the thrusters.
    var tall = last.standing ? 2.95 : 2.05, dist = Math.max(tall / 2 / tan, 2.75 / 2 / (tan * asp)) + TZ;
    var tgt = [0, tall / 2 - 0.755, 0];
    eye = [tgt[0] + dist * Math.sin(yaw) * Math.cos(pitch), tgt[1] + dist * Math.sin(pitch), tgt[2] + dist * Math.cos(yaw) * Math.cos(pitch)];
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    var X = [cy, 0, -sy], Z = [sy * cp, sp, cy * cp], Y = [-sy * sp, cp, -cy * sp];
    var dot = function (a) { return -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]); };
    var V = new Float32Array([X[0], Y[0], Z[0], 0, X[1], Y[1], Z[1], 0, X[2], Y[2], Z[2], 0, dot(X), dot(Y), dot(Z), 1]);
    var near = Math.max(0.3, dist - 4), far = dist + 5, f = 1 / tan;
    var P = new Float32Array([f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
    mul(P, V, VP);
  }

  function render() {
    raf = 0;
    if (dead || !last) return;
    var s = last;
    if (!box || !box.visible) { resize(); if (!box.visible) return; }
    if (!gl) { message("这台设备或浏览器不支持 3D (WebGL)\n请切换到 2D 画面"); return; }
    if (lost || !res) { message("3D 画面中断了，正在恢复…"); return; }
    var c = D.rgb(s.color, "#c8501e"), key = c.join();
    if (key !== colKey || !col) { col = colours(c); colKey = key; }
    var pk = s.mass + (s.standing ? "s" : ""); if (partsKey !== pk) { parts = buildParts(s.mass, s.standing); partsKey = pk; }
    var amp = D.waveAmp(s.waveLevel), t = s.time, i;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(th.panel[0] / 255, th.panel[1] / 255, th.panel[2] / 255, 1);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    camera();

    // Boat matrix: positive roll = clockwise seen from the stern = -roll about +z, about the axis at PIVOT.
    var r = -s.roll * Math.PI / 180, cr = Math.cos(r), sr = Math.sin(r);
    var y0 = PIVOT + D.wave(0, 0, t, amp) * 0.6, ly = -(PIVOT + D.sink(s.mass));
    var B = new Float32Array([cr, sr, 0, 0, -sr, cr, 0, 0, 0, 0, 1, 0, -sr * ly, y0 + cr * ly, 0, 1]);
    var axis = new Float32Array([cr, sr, 0, 0, -sr, cr, 0, 0, 0, 0, 1, 0, 0, y0, 0, 1]);
    var level = trs(0, y0, 0, 1, 1, 1);

    var u = res.solid.u;
    gl.useProgram(res.solid.p);
    gl.uniformMatrix4fv(u.uVP, false, VP);
    gl.uniform3fv(u.uEye, eye);
    gl.uniformMatrix4fv(u.uB, false, B);
    for (i = 0; i < parts.length; i++) solid(parts[i].mesh, parts[i].m, parts[i].n, col[parts[i].c]);

    [[-1, s.pushL], [1, s.pushR]].forEach(function (q) {
      var M = POD[q[0]], us = q[1], on = us > 0.5;
      if (!s.off) {
        solid("duct", mul(M, trs(0, -0.235, 0, 0.088, 0.14, 0.088)), null, on ? col.id : col.metal);
        var a = on ? t * 23 : 0.5;  // two blades
        [0, 1].forEach(function (k) {
          var h = a + k * Math.PI / 2;
          solid("cyl", mul(M, limb([-0.07 * Math.cos(h), -0.17, -0.07 * Math.sin(h)], [0.07 * Math.cos(h), -0.17, 0.07 * Math.sin(h)], 0.012)), null, col.dark);
        });
        if (s.limit > 0 && s.limit <= D.JET_MAX) {
          var yl = -0.247 - D.jetLen(s.limit);
          solid("cube", mul(M, trs(-0.085, yl, 0, 0.05, 0.007, 0.007)), null, col.limit, 1);
          solid("cube", mul(M, trs(0.085, yl, 0, 0.05, 0.007, 0.007)), null, col.limit, 1);
        }
      }
    });

    // Reference frame just behind the stern: level dashes and ticks fixed in space, coloured bar fixed to the boat.
    var zr = TZ + 0.02;
    gl.uniformMatrix4fv(u.uB, false, level);
    for (i = 0; i < 4; i++) [-1, 1].forEach(function (k) { solid("cube", trs(k * (0.71 + i * 0.118), 0, zr, 0.075, 0.008, 0.008), null, col.ink, 1); });
    for (i = -30; i <= 30; i += 10) [0, Math.PI].forEach(function (base) {
      var a = base + i * Math.PI / 180, r0 = 1.03, r1 = i === 0 ? 1.1 : 1.075;
      solid("cyl", limb([Math.cos(a) * r0, Math.sin(a) * r0, zr], [Math.cos(a) * r1, Math.sin(a) * r1, zr], 0.005), null, col.ink, 1);
    });
    gl.uniformMatrix4fv(u.uB, false, axis);
    [-1, 1].forEach(function (k) { solid("cube", trs(k * 0.85, 0, zr, 0.34, 0.016, 0.016), null, col.line, 1); });

    gl.enable(gl.BLEND);
    if (s.off) {  // switched-off thrusters: see-through ducts
      gl.uniformMatrix4fv(u.uB, false, B);
      [-1, 1].forEach(function (k) { solid("duct", mul(POD[k], trs(0, -0.235, 0, 0.088, 0.14, 0.088)), null, col.ghost); });
    }

    // Water: far walls and floor, then near walls and surface.
    gl.depthMask(false);
    var front = [], back = [];
    res.sides.forEach(function (f) {
      var d = f.n[0] * (eye[0] - f.at[0]) + f.n[1] * (eye[1] - f.at[1]) + f.n[2] * (eye[2] - f.at[2]);
      (d > 0 ? front : back).push(f);
    });
    function tank(list, sideA) {
      var w = res.tank.u;
      gl.useProgram(res.tank.p);
      gl.uniformMatrix4fv(w.uVP, false, VP);
      gl.uniform1f(w.uT, t); gl.uniform1f(w.uAmp, amp); gl.uniform1f(w.uDepth, TANK.depth);
      gl.uniform3fv(w.uTop, col.water.slice(0, 3)); gl.uniform3fv(w.uDeep, col.deep.slice(0, 3)); gl.uniform3fv(w.uEye, eye);
      gl.uniform1f(w.uTopA, 0.42); gl.uniform1f(w.uSideA, sideA); gl.uniform1f(w.uTopFace, 0);
      list.forEach(function (f) { bind(f.m); });
      return w;
    }
    tank(back, 0.55);
    var w = tank(front, 0.26);
    gl.uniform1f(w.uTopFace, 1);
    bind(res.mesh.top);
    // Jets go on top of the water tint so they stay readable; the boat still hides them.
    var j = res.jet.u;
    gl.useProgram(res.jet.p);
    gl.uniformMatrix4fv(j.uVP, false, VP);
    gl.uniformMatrix4fv(j.uB, false, B);
    gl.uniform1f(j.uT, t % 1000);
    var jets = [[-1, s.pushL], [1, s.pushR]].filter(function (q) { return q[1] > 0.5; });
    jets.forEach(function (q) {
      var len = D.jetLen(q[1]) * 1.25 + 0.03;
      gl.uniformMatrix4fv(j.uM, false, mul(POD[q[0]], trs(0, -0.235 - len, 0, 0.07, len, 0.07)));
      gl.uniform1f(j.uLen, len);
      bind(res.mesh.plume);
    });
    gl.useProgram(res.solid.p);
    gl.uniformMatrix4fv(u.uB, false, B);
    gl.depthMask(true);
    jets.forEach(function (q) {
      var M = POD[q[0]], L = D.jetLen(q[1]), head = Math.min(L, 0.085), hr = head * 0.52, y = -0.235 - L + head;
      if (L > head) solid("cyl", mul(M, trs(0, y, 0, 0.016, L - head, 0.016)), null, col.arrow, 0.5);
      solid("cone", mul(M, trs(0, y, 0, hr, -head, hr)), null, col.arrow, 0.5);
      if (q[1] > D.JET_MAX) solid("cone", mul(M, trs(0, y + head * 0.9, 0, hr, -head, hr)), null, col.arrow, 0.5);
    });
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    drawOverlay(s);
  }

  function project(x, y, z) {
    var m = VP, w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w * box.w / 2 + box.w / 2, box.h / 2 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * box.h / 2];
  }

  function drawOverlay(s) {
    var W = box.w, H = box.h, fs = W < 340 ? 11 : 12;
    octx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    octx.clearRect(0, 0, W, H);
    D.hud(octx, W, H, s, th);
    // Motor labels follow their own side of the boat when the view is turned.
    var pl = project(-1.0, -0.62, TZ), pr = project(1.0, -0.62, TZ), moved = Math.abs(yaw - YAW0) > 0.02 || Math.abs(pitch - PITCH0) > 0.02;
    var swap = pl[0] > pr[0];
    function motor(name, us, leftSide) {
      var on = us > 0.5, txt = D.motorText(name, us, s.off, W);
      octx.font = (on ? "600 " : "") + fs + "px " + D.FONT;
      octx.textAlign = "left";
      var w = octx.measureText(txt).width, x = leftSide ? 8 : W - 8 - w - 10;
      octx.beginPath(); octx.roundRect(x, H - fs - 15, w + 10, fs + 8, 4);
      octx.fillStyle = D.css(th.panel, 0.82); octx.fill();
      octx.fillStyle = D.css(on ? th.ink : th.muted);
      octx.fillText(txt, x + 5, H - 11);
    }
    motor("左", s.pushL, !swap);
    motor("右", s.pushR, swap);
    octx.font = fs + "px " + D.FONT;
    octx.textAlign = "center";
    var mid = (s.mass < 1 ? "空船" : Math.round(s.mass) + " kg" + (s.standing ? " 站" : " 坐")) + (swap ? (W < 340 ? " · 船头看" : " · 从船头看，左右相反") : moved && W >= 340 ? " · 双击复原视角" : "");
    var mw = octx.measureText(mid).width;
    octx.beginPath(); octx.roundRect(W / 2 - mw / 2 - 5, H - fs - 15, mw + 10, fs + 8, 4);
    octx.fillStyle = D.css(th.panel, 0.82); octx.fill();
    octx.fillStyle = D.css(th.muted);
    octx.fillText(mid, W / 2, H - 11);
    if (s.tipped) {
      octx.strokeStyle = D.css(th.warn); octx.lineWidth = 3;
      octx.strokeRect(1.5, 1.5, W - 3, H - 3);
    }
  }

  function draw(state) { if (dead) return; last = D.normState(state); if (raf) { cancelAnimationFrame(raf); raf = 0; } render(); }
  function queue() { if (!raf && !dead && last) raf = requestAnimationFrame(render); }
  function resize() {
    if (dead) return;
    th = D.theme();
    col = null;
    box = D.fit(canvas);
    placeOverlay();
    D.fit(over);
    queue();
  }

  // ---------- input ----------
  var drag = null;
  function orbit(dx, dy) {
    yaw -= dx; pitch = D.clamp(pitch + dy, 3 * Math.PI / 180, 85 * Math.PI / 180);
    yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    queue();
  }
  function home() { yaw = YAW0; pitch = PITCH0; queue(); }
  var on = {
    pointerdown: function (e) {
      if (e.button > 0) return;
      drag = [e.clientX, e.clientY];
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
      canvas.style.cursor = "grabbing";
    },
    pointermove: function (e) {
      if (!drag) return;
      orbit((e.clientX - drag[0]) * 0.009, (e.clientY - drag[1]) * 0.007);
      drag = [e.clientX, e.clientY];
    },
    pointerup: function () { drag = null; canvas.style.cursor = "grab"; },
    pointercancel: function () { drag = null; canvas.style.cursor = "grab"; },
    dblclick: home,
    keydown: function (e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      var k = e.key;
      if (k === "Home") home();
      else if (k === "ArrowLeft") orbit(-0.12, 0); else if (k === "ArrowRight") orbit(0.12, 0);
      else if (k === "ArrowUp") orbit(0, 0.08); else if (k === "ArrowDown") orbit(0, -0.08);
      else return;
      e.preventDefault(); e.stopPropagation();
    },
    webglcontextlost: function (e) { e.preventDefault(); lost = true; res = null; queue(); },
    webglcontextrestored: function () { lost = false; start(); queue(); }
  };
  function start() {
    try { init(); } catch (err) {
      if (window.console) console.warn("view3d: " + err.message);
      gl = null; res = null;
    }
  }
  for (var k in on) canvas.addEventListener(k, on[k]);
  var old = { touch: canvas.style.touchAction, cursor: canvas.style.cursor };
  canvas.style.touchAction = "pan-y";
  canvas.style.cursor = "grab";
  if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;
  if (!canvas.hasAttribute("aria-label")) {
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "3D 视角：船身左右摇摆。方向键转动视角，Home 键复原");
  }
  var watcher = window.ResizeObserver ? new ResizeObserver(function () { if (!dead) { box = D.fit(canvas); placeOverlay(); D.fit(over); queue(); } }) : null;

  try { gl = canvas.getContext("webgl", { antialias: true, alpha: false, powerPreference: "low-power" }); } catch (err) { gl = null; }
  resize();
  if (gl && gl.isContextLost()) {  // canvas reused after an earlier destroy()
    lost = true;
    var ext = gl.getExtension("WEBGL_lose_context") || canvas._awavaLose;
    if (ext) setTimeout(function () { if (!dead && gl && gl.isContextLost()) ext.restoreContext(); }, 0);
  } else if (gl) {
    canvas._awavaLose = gl.getExtension("WEBGL_lose_context");
    start();
  }
  if (watcher) watcher.observe(canvas);
  if (!last && !gl) { last = D.normState({}); queue(); }

  return {
    resize: resize,
    draw: draw,
    destroy: function () {
      if (dead) return;
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      if (watcher) watcher.disconnect();
      for (var k in on) canvas.removeEventListener(k, on[k]);
      canvas.style.touchAction = old.touch;
      canvas.style.cursor = old.cursor;
      over.remove();
      if (gl && !gl.isContextLost()) {
        freeAll();
        // Release the context now; preventDefault keeps it restorable if the canvas is used again.
        canvas.addEventListener("webglcontextlost", function (e) { e.preventDefault(); }, { once: true });
        if (canvas._awavaLose) canvas._awavaLose.loseContext();
      }
      gl = null; res = null; last = null; parts = [];
    }
  };
};
