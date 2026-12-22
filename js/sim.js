// Virtual kayak + balancing algorithms. Port of ../sim_core.c, ../sim.py and the firmware's control laws.
// Everything lives inside the factory: it is also sent to a Worker as text.
var AWAVA_DATA = (typeof AWAVA_DATA === "undefined" && typeof require === "function") ? require("./data.js") : AWAVA_DATA;

function AWAVA_SIM_FACTORY(DATA) {
  "use strict";
  var DT = 0.01, SUB = 5, TIP = 30;
  // f(): the firmware computes in float32. f(a * b + c) with an unrounded product is the fused multiply-add the
  // C compiler emits; where it rounds the product first there is an inner f(). law1 is chaotic enough to need this.
  // Local copies: user code shares this scope's Math object and must not be able to change the push limit.
  var f = Math.fround, abs = Math.abs, trunc = Math.trunc, max = Math.max, min = Math.min;
  var DTF = f(0.01);

  // ---------- small C helpers ----------
  function cround(x) {                              // C round/lroundf: half away from zero
    var r = trunc(x);
    return abs(x - r) >= 0.5 ? r + (x < 0 ? -1 : 1) : r;
  }
  function clamp(x, lo, hi) { return max(lo, min(hi, x)); }
  function sym(x, lim) { return max(-lim, min(lim, x)); }
  function smoothstep(x, x1, x2) {                  // law4.c smoothstep_f
    var den = f(x2 - x1);
    if (den <= f(1e-6)) return abs(x) >= x1 ? 1 : 0;
    var t = clamp(f(f(abs(x) - x1) / den), 0, 1);
    return f(f(t * t) * f(3 - f(2 * t)));
  }
  function smooth(x, core, soft) {                  // balance.c smooth
    var t = Math.min(1, Math.max(0, f(f(abs(x) - core) / f(soft - core))));
    return f(f(t * t) * f(3 - f(2 * t)));
  }

  // ---------- boat model (sim.py boat()) ----------
  function profileIndex(mass) { return mass < 23 ? 0 : mass < 58 ? 1 : 2; }
  function table(x, xs, ys) {                       // np.interp
    if (x <= xs[0]) return ys[0];
    for (var i = 1; i < xs.length; i++) if (x < xs[i]) return (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]) * (x - xs[i - 1]) + ys[i - 1];
    return ys[ys.length - 1];
  }
  // Above 45 kg nothing is measured: DATA.heavy holds an estimate for the Mojito Solo hull, hull = stiff | mid | soft.
  function boatParams(mass, hull) {
    var a = DATA.empty, b = DATA.seat45, s = Math.min(mass, 45) / 45;
    function mix(x, y) { return x + (y - x) * s; }
    var ba = (a[3] + a[4]) / 2, bb = (b[3] + b[4]) / 2;
    var I = Math.max(0.5, mix(1, ba / bb));
    var K = Math.max(0.15 * a[0] * a[0], mix(a[0] * a[0], ba / bb * (b[0] * b[0])));
    var c = mix(2 * a[1] * a[0], ba / bb * 2 * b[1] * b[0]), wn = Math.sqrt(K / I);
    var near = a.map(function (v, i) { return v + (b[i] - v) * s; });
    if (mass > 45) {
      var h = DATA.heavy, g = h[hull] || h.mid;
      wn = wn * table(mass, h.mass, g.fn); I = I / table(mass, h.mass, g.accel);
    }
    var p = near.slice(), m = (near[3] + near[4]) / 2;
    p[0] = wn;
    p[1] = Math.max(0.02, c / I / 2 / p[0]);
    p[3] = near[3] / m * ba / I;
    p[4] = near[4] / m * ba / I;
    return { p: p, I: I };
  }
  var MAXLOAD = 103;    // kg: catalogue capacity 110 kg minus the 7 kg of test gear
  // Rough thruster forces from the CAD angles and the estimated torque (about 16.6 N m per 100 us, 0.36 m arm). Not measured.
  var NEWTON = 0.47, SIDE = 0.82;
  function thrustN(us) { return NEWTON * us; }
  function boat(mass, hull) {
    var q = boatParams(mass, hull);
    return { fn: q.p[0] / (2 * Math.PI), zeta: q.p[1], b18: q.p[3], b19: q.p[4], delay: q.p[5], inertia: q.I, extrapolated: mass > 50, overload: mass > MAXLOAD };
  }

  // ---------- disturbances ----------
  var scenes = [
    { id: "knock", name: "被推一下", desc: "第 1 秒船被猛推 0.15 秒，之后没有外力。看多快停下来。", duration: 10 },
    { id: "lean", name: "侧身不动", desc: "第 1 秒起人向一侧倾身并保持不动。看能不能把船扶平。", duration: 15 },
    { id: "moving", name: "人一直乱动", desc: "人不停地改变重心，方向、幅度和快慢都是随机的。", duration: 60 },
    { id: "waves", name: "连续小浪", desc: "许多不同频率的小浪叠加，一直推着船晃。", duration: 60 },
    { id: "calm", name: "平静水面", desc: "没有外力，只有你按“推左 / 推右”时才会受力。", duration: 60 }
  ];
  function smoothRamp(t, t0, T) { var x = clamp((t - t0) / T, 0, 1); return x * x * (3 - 2 * x); }
  function rng(seed) {                              // only for seeds that data.js does not hold
    var s = (seed ^ 0x9e3779b9) >>> 0;
    return function (lo, hi) {
      s = (s + 0x6d2b79f5) >>> 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return lo + (hi - lo) * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
    };
  }
  function movingList(seed) {
    if (DATA.moving[seed]) return DATA.moving[seed];
    var r = rng(seed), out = [], at = 1;
    while (at < 58) { var v = r(-1, 1), T = r(0.3, 1.5); out.push([at, T, v]); at += T + r(0.5, 3); }
    return out;
  }
  function waveList(seed) {
    if (DATA.waves[seed]) return DATA.waves[seed];
    var r = rng(seed), a = [], b = [], i;
    for (i = 0; i < 24; i++) a.push(r(0.5, 1.5));
    for (i = 0; i < 24; i++) b.push(r(0, 6.283));
    return { f: a, phase: b };
  }
  function disturbance(cfg) {
    cfg = cfg || {};
    var info = scenes.filter(function (s) { return s.id === cfg.scene; })[0] || scenes[4];
    var n = Math.round(info.duration / DT), d = new Float64Array(n), T45 = DATA.T45, k, i, t;
    var seed = Math.max(0, Math.floor(Number(cfg.seed) || 0));
    var strength = cfg.strength === undefined || !isFinite(cfg.strength) ? 1 : Number(cfg.strength);
    if (info.id === "knock") {
      for (k = 0; k < n; k++) { t = k * 0.01; if (t > 1 && t < 1.15) d[k] = T45 * 3; }
    } else if (info.id === "lean") {
      for (k = 0; k < n; k++) d[k] = T45 * smoothRamp(k * 0.01, 1, 0.6);
    } else if (info.id === "moving") {
      var list = movingList(seed), now = 0;
      for (i = 0; i < list.length; i++) {
        var m = list[i], step = m[2] - now;
        for (k = Math.max(0, Math.floor(m[0] * 100) - 1); k < n; k++) d[k] += step * smoothRamp(k * 0.01, m[0], m[1]);
        now = m[2];
      }
      for (k = 0; k < n; k++) d[k] *= T45;
    } else if (info.id === "waves") {
      var w = waveList(seed), g = T45 * 0.25 * Math.sqrt(2 / 24);
      for (k = 0; k < n; k++) {
        var sum = 0;
        for (i = 0; i < 24; i++) sum += Math.sin(2 * Math.PI * (k * 0.01 * w.f[i]) + w.phase[i]);
        d[k] = g * sum;
      }
    }
    if (strength !== 1) for (k = 0; k < n; k++) d[k] *= strength;
    (cfg.pokes || []).forEach(function (p) {         // a poke at t = 1, size 1 is exactly the knock scene
      var k0 = Math.round(p.t * 100), size = Number(p.size);
      if (!isFinite(k0) || !isFinite(size)) return;
      for (var j = Math.max(0, k0 + 1); j < Math.min(n, k0 + 15); j++) d[j] += T45 * 3 * size;
    });
    return d;
  }

  // ---------- firmware laws ----------
  // Each maker returns step(roll, rate) -> applied offset in us (before rounding).
  function finish(target, off, limit) {              // limit, zero on reversal, 500 us/s growth: sim_core.c / balance.c
    target = sym(f(target), limit);
    if (target * off < 0) target = 0;
    return sym(target, f(abs(off) + 5));
  }
  function shaped(law, limit) {
    var off = 0;
    return function (r, q) { off = finish(law(r, q, off), off, limit); return off; };
  }

  function makeLaw0(P, limit) {                      // balance.c, law 0: no filter, no slew
    var p = f(P.p);
    return function (r) { return sym(f(p * r), limit); };
  }

  function makeLaw1(P, limit) {                      // balance.c correction() + guard.c
    var kd = f(P.kd), integral0 = 0, filtRate = 0, k = 0;
    var mass = 80, radius = f(0.30), inertia = f(f(f(mass * radius) * radius) / 3);
    var horizon = f(0.05), ff1 = f(f(mass * f(9.81)) * radius), half = f(f(0.5 * horizon) * horizon);
    var c15 = f(0.15), c85 = f(0.85), rad = f(0.01745329252), c08 = f(0.8), c12 = f(1.2), c055 = f(0.55), c028 = f(0.28);
    function correction(theta, rate) {
      var prev = filtRate, filtered = f(c15 * rate + f(c85 * prev));
      filtRate = filtered;
      var weight = smooth(filtered, 3, 6), omega = f(filtered * weight);
      var alpha = f(f(f(filtered - prev) / DTF) * weight);
      var predicted = f(f(theta + horizon * omega) + half * alpha);
      var ff = f(f(100 * theta - f(ff1 * f(Math.sin(f(theta * rad))))) - inertia * alpha);
      if (abs(predicted) > c08) ff = f(ff * c12);
      var integral = sym(f(integral0 - theta * DTF), 100);
      var pid = f(f(-20 * theta + integral) - kd * omega);
      var gate = Math.max(smooth(theta, 1, 3), smooth(omega, 3, 6));
      var demand = f(f(c055 * f(c028 * ff - f(0.5 * pid))) * gate);
      if (abs(theta) < 1) integral0 = 0;
      else if (abs(demand) < limit || demand * theta < 0) integral0 = integral;
      return demand;
    }
    // guard.c
    var start = 0, last = 0, crossed = false, low = 0, high = 0, minC = 0, maxC = 0, count = 0;
    var per = [0, 0, 0], ran = [0, 0, 0];
    var tick = f(0.010), shortest = f(1 / f(1.8)), longest = f(1 / f(0.8));
    function cycle(now) {
      var period = f(f(now - start) * f(1e-6)), span = f(high - low), i;
      if (period < f(shortest - tick) || period > f(longest + tick) || span < 3 || minC > -5 || maxC < 5) { count = 0; return false; }
      per[0] = per[1]; per[1] = per[2]; ran[0] = ran[1]; ran[1] = ran[2];
      per[2] = period; ran[2] = span;
      if (count < 3) ++count;
      if (count < 3) return false;
      var mean = f(f(f(per[0] + per[1]) + per[2]) / 3), third = f(tick / 3);
      if (mean < f(shortest - third) || mean > f(longest + third)) return false;
      for (i = 0; i < 3; i++) if (abs(f(per[i] - mean)) > f(f(0.15) * mean)) return false;
      return span >= f(f(0.90) * ran[0]) && span >= f(f(0.85) * ran[1]);
    }
    function guard(now, roll, cmd) {                 // returns the gain
      if (start && now - start > 1300000) { start = 0; count = 0; }
      if (start) {
        low = Math.min(low, roll); high = Math.max(high, roll);
        minC = Math.min(minC, cmd); maxC = Math.max(maxC, cmd);
      }
      if (roll <= -1) crossed = true;
      if (crossed && roll >= 1) {
        if (start && cycle(now)) last = now;
        start = now; crossed = false; low = high = roll; minC = maxC = 0;
      }
      if (last) {
        var age = now - last;
        if (age < 2000000) return f(0.35);
        if (age < 5000000) return f(f(0.35) + f(0.65) * f(f(age - 2000000) / 3000000));
        last = 0;
      }
      return 1;
    }
    return shaped(function (r, q, off) {
      var g = guard(++k * 10000, r, off);
      return f(g * sym(correction(r, q), limit));
    }, limit);
  }

  function makeRocking(limit, always) {              // rocking.c, laws 2 and 3
    var TWO_PI = f(6.28318531), KD = f(3.2), KA = f(0.22), KBAND = f(4.8), LEAD = f(0.30), TRACK = f(4.6);
    var fLo = f(TWO_PI * f(0.6)), fHi = f(TWO_PI * f(2.6)), LEVEL_S = f(0.3), ON_S = f(0.8), OFF_DEG = f(0.2), FADE = f(0.3), GROWTH = f(1.2);
    var a = f(f(TWO_PI * 20) * DTF), accGain = f(a / f(1 + a)), TOP = f(limit + 9), DT3 = f(3 * DTF);
    var primed = false, prevRate = 0, accel = 0, band = 0, quad = 0, freq = 0, integral = 0, demand = 0;
    var onS = 0, offS = 0, mix = 0, cycles = 0, reference = 0, cutS = 0, cuts = 0, coupled = false;
    return shaped(function (roll, rate) {
      if (!primed) { prevRate = rate; freq = f(TWO_PI * f(1.2)); primed = true; }
      accel = f(accel + accGain * f(f(f(rate - prevRate) / DTF) - accel));
      prevRate = rate;
      // band_damper
      band = f(band + f(DTF * freq) * f(3 * f(rate - band) - quad));
      quad = f(quad + f(DTF * freq) * band);
      var err = f(rate - band), power = f(f(band * band + f(quad * quad)) + 1);
      freq = clamp(f(freq - f(f(f(f(f(DTF * TRACK) * freq) * err) * quad) / power)), fLo, fHi);
      var lead = f(freq * LEAD), damp = f(band * f(Math.cos(lead)) - f(quad * f(Math.sin(lead))));
      // detect
      var swing = f(f(Math.sqrt(f(band * band + f(quad * quad)))) / freq);
      if (swing > 1) onS = f(onS + DTF);
      else onS = Math.max(0, f(onS - (swing < OFF_DEG ? DT3 : DTF)));
      offS = swing < OFF_DEG ? f(offS + DTF) : 0;
      if (onS >= ON_S) { onS = ON_S; coupled = true; } else if (offS >= 3) coupled = false;
      if (always) coupled = true;
      if (cutS > 0) cutS = f(cutS - DTF);
      else if (!coupled) reference = cycles = 0;
      else if ((cycles = f(cycles + f(f(DTF * freq) / TWO_PI))) >= 2) {
        if (reference > 0 && swing > f(GROWTH * reference) && swing > 2.5) { cutS = 4; cuts++; swing = 0; }
        reference = swing; cycles = 0;
      }
      mix = clamp(f(mix + f((coupled ? DTF : -DTF) / FADE)), 0, 1);
      // rocking_update
      if (abs(demand) <= TOP || f(demand * roll) <= 0) integral = sym(f(integral + f(35 * roll) * DTF), TOP);
      integral = f(integral - f(f(f(integral * Math.max(0, f(1 - abs(roll)))) * DTF) / LEVEL_S));
      var anti = f(f(f(20 * roll + f(KD * rate)) + KA * accel) + KBAND * damp);
      var u = f(mix * anti + integral);
      demand = u;
      if (cutS > 0 || cuts >= 2) return 0;
      var size = Math.min(limit, Math.max(0, f(abs(u) - 9)));
      return u < 0 ? -size : size;
    }, limit);
  }

  function pick(P, key, base, table) {               // user's value, or the header's exact constant
    return f(P[key] === undefined ? base[table || key] : P[key]);
  }
  function decay(tau, base, tauKey, alphaKey) {      // keep the header's rounded exp() when tau is unchanged
    if (tau === base[tauKey]) return f(base[alphaKey]);
    return tau > 1e-5 ? f(Math.exp(-0.01 / tau)) : 0;
  }
  // law4.c. With `fast`, stage 3 is replaced (law4fix), everything else is the firmware's code.
  function makeLaw4(P, limit, base, dobFrac, fast) {
    var wn = f(base.omega_n), wn2 = f(wn * wn), zeta = f(base.zeta), Lth = f(base.L_theta), Lw = f(base.L_omega);
    var b0 = pick(P, "b_0", base), bs = f(b0 / f(base.b_0));
    var bR = f(f(base.b_R) * bs), bL = f(f(base.b_L) * bs);
    var nd = clamp(Math.round(P.N_d), 1, 12), kpS = f(P.Kp_soft), kpH = f(P.Kp_high), th1 = f(P.theta_soft_1), th2 = f(P.theta_soft_2);
    var kd = f(P.Kd), gam = f(P.gamma_dob === undefined ? base.gamma_dob : P.gamma_dob), quiet = f(P.quiet_us);
    var aq = decay(P.tau_q, base, "tau_q", "alpha_q"), aq1 = f(1 - aq), invTq = f(1 / Math.max(f(P.tau_q), f(0.05)));
    var au = f(base.alpha_u), au1 = f(1 - au), dmax = f(base.d_max), uDobMax = f(f(dobFrac) * limit);
    var c1 = f(f(-2 * zeta) * wn), c1p = f(f(2 * zeta) * wn), hTT = f(f(0.5 * DTF) * DTF), floorB = Math.max(b0, f(0.05)), gb = f(gam / floorB);
    var ratioPos = f(b0 / Math.max(bR, f(0.05))), ratioNeg = f(b0 / Math.max(bL, f(0.05)));
    var appPos = f(bR / floorB), appNeg = f(bL / floorB), TWO_PI = f(6.28318531), maxStep = f(500 * DTF);
    var growth = f(base.growth_ratio), tf = f(DTF * wn);
    var Ld = fast ? f(Lw / f(P.tau_fast)) : 0;
    var buf = new Float32Array(12), primed = false, th = 0, w = 0, z1 = 0, d = 0, dc = 0, lpf = 0, off = 0;
    var band = 0, quad = 0, cycles = 0, ref = 0, cutS = 0, cuts = 0;
    return function (roll, rate) {
      var clean = abs(rate) <= 120 && abs(f(rate + 128.5)) >= f(0.05), j;
      if (!primed) { th = roll; w = clean ? rate : 0; primed = true; }
      var ua = buf[0];
      // stage 1A: observer
      var a = f(f(f(c1 * w - f(wn2 * th)) - b0 * ua) + d);
      var thp = f(f(th + DTF * w) + hTT * a), wp = f(w + DTF * a);
      if (clean) {
        th = f(thp + Lth * f(roll - thp));
        w = f(wp + Lw * f(rate - wp));
      } else { th = thp; w = wp; }
      // stage 3: disturbance
      var comp;
      if (fast) {
        // What the model did not foresee in the gyro is the disturbance. Known in ~tau_fast, so the predictor
        // no longer takes a leaning person for a spring that is about to snap back.
        if (clean) d = sym(f(d + Ld * f(rate - wp)), dmax);
        dc = f(aq * dc + f(aq1 * d));
        comp = dc;
      } else {
        var phi = f(f(c1p * w + f(wn2 * th)) + b0 * ua);
        var d1 = f(z1 + w * invTq);
        z1 = f(aq * z1 + f(aq1 * f(phi - w * invTq)));
        d = sym(f(aq * d + f(aq1 * d1)), dmax);
        comp = d;
      }
      // stage 1B: predictor over the pushes in flight
      var tp = th, wq = w;
      for (j = 0; j < nd; ++j) {
        var aj = f(f(f(c1 * wq - f(wn2 * tp)) - b0 * buf[j]) + d);
        tp = f(tp + f(DTF * wq + f(hTT * aj)));
        wq = f(wq + DTF * aj);
      }
      // stage 2: PD
      var kp = f(kpS + f(kpH - kpS) * smoothstep(tp, th1, th2));
      var raw = f(kp * tp + f(kd * wq));
      lpf = f(au * lpf + f(au1 * raw));
      var cmd = f(lpf + sym(f(gb * comp), uDobMax));
      // stage 4A: growing rocking cut-off
      band = f(band + tf * f(2.5 * f(w - band) - quad));
      quad = f(quad + tf * band);
      var swing = f(f(Math.sqrt(f(band * band + f(quad * quad)))) / Math.max(wn, 1));
      if (cutS > 0) cutS = f(cutS - DTF);
      else if (swing > 1) {
        cycles = f(cycles + f(tf / TWO_PI));
        if (cycles >= 2) {
          if (ref > 0 && swing > f(growth * ref) && swing > base.growth_deg) { cutS = base.cut_duration_s; cuts++; swing = 0; }
          ref = swing; cycles = 0;
        }
      } else if (swing < f(0.3)) { ref = 0; cycles = 0; }
      // stage 4B: side asymmetry and quiet zone
      var target = 0;
      if (!(cutS > 0 || cuts >= base.max_cuts)) {
        var us = f(cmd * (cmd >= 0 ? ratioPos : ratioNeg));
        if (abs(us) > quiet) { var mag = Math.min(limit, f(abs(us) - quiet)); target = us > 0 ? mag : -mag; }
      }
      // stage 4C: reversal and slew
      if (target * off < 0) target = 0;
      off = sym(target, f(abs(off) + maxStep));
      for (j = 0; j < nd - 1; ++j) buf[j] = buf[j + 1];
      buf[nd - 1] = f(off * (off >= 0 ? appPos : appNeg));
      return off;
    };
  }

  function makePd(P, limit, base) {                  // sim_core.c law 5
    var kpS = f(P.Kp_soft), dk = f(f(P.Kp_high) - kpS), th1 = f(P.theta_soft_1), th2 = f(P.theta_soft_2), kd = f(P.Kd);
    var g = f(1 - f(base.alpha_u)), lpf = 0;
    return shaped(function (r, q) {
      var kp = f(kpS + dk * smoothstep(r, th1, th2));
      lpf = f(lpf + g * f(f(kp * r + f(kd * q)) - lpf));
      return lpf;
    }, limit);
  }

  // ---------- experimental laws (not in the firmware, float64) ----------
  // Defaults were tuned on seeds 0-9 at 0/45/70 kg with 0 and 50 ms extra delay, then softened so that they do not
  // chatter in calm water. Held-out scores (seeds 10-19): node tests/parity.scores.js
  // Observer of roll, rate and disturbance. Sees noisy roll and rate and the law's own past pushes only.
  // Its model is the firmware's load profile, not the simulated boat, so it is slightly wrong, as in reality.
  function makeEstimator(base, tauD, nd) {
    var wn2 = base.omega_n * base.omega_n, c = 2 * base.zeta * base.omega_n, Lth = base.L_theta, Lw = base.L_omega, Ld = Lw / Math.max(0.02, tauD);
    var buf = new Float64Array(24), primed = false;
    var s = { th: 0, w: 0, d: 0, thp: 0, wp: 0 };
    s.update = function (roll, rate) {
      if (!primed) { s.th = roll; s.w = rate; primed = true; }
      var a = -c * s.w - wn2 * s.th - buf[0] + s.d;
      var tp = s.th + DT * s.w + 0.5 * DT * DT * a, wp = s.w + DT * a, e = rate - wp;
      s.th = tp + Lth * (roll - tp); s.w = wp + Lw * e; s.d += Ld * e;
    };
    s.predict = function () {
      var t = s.th, w = s.w;
      for (var j = 0; j < nd; j++) { var a = -c * w - wn2 * t - buf[j] + s.d; t += DT * w + 0.5 * DT * DT * a; w += DT * a; }
      s.thp = t; s.wp = w;
    };
    s.sent = function (u) {                          // u: the push actually applied after limit and slew
      for (var j = 0; j < nd - 1; j++) buf[j] = buf[j + 1];
      buf[nd - 1] = u * (u >= 0 ? base.b_R : base.b_L);
    };
    return s;
  }
  function withEstimator(est, limit, demand) {
    var off = 0;
    return function (r, q) { est.update(r, q); off = finish(demand(r, q), off, limit); est.sent(cround(off)); return off; };
  }

  function makePid(P, limit) {
    var I = 0, lpf = 0, g = 1 - Math.exp(-DT / 0.015);
    return shaped(function (r, q, off) {
      lpf += g * (P.Kp * r + P.Kd * q - lpf);
      var u = lpf + I;
      // anti-windup: stop integrating while the output is saturated in the same direction
      if (!((u >= limit && r > 0) || (u <= -limit && r < 0))) I = sym(I + P.Ki * r * DT, limit);
      return lpf + I;
    }, limit);
  }
  function makePdBias(P, limit, base) {
    var est = makeEstimator(base, P.tau_bias, Math.round(P.N_d)), lpf = 0, g = 1 - Math.exp(-DT / 0.015);
    return withEstimator(est, limit, function (r, q) {
      lpf += g * (P.Kp * r + P.Kd * q - lpf);
      return lpf + P.gamma * est.d / (est.d >= 0 ? base.b_R : base.b_L);
    });
  }
  function lqrGains(base, qRoll, qRate, rho) {       // discrete Riccati equation, iterated to convergence
    var wn = base.omega_n, a11 = 1 - 0.5 * DT * DT * wn * wn, a12 = DT * (1 - DT * base.zeta * wn);
    var a21 = -wn * wn * DT, a22 = 1 - 2 * base.zeta * wn * DT, b1 = -base.b_0 * DT * DT / 2, b2 = -base.b_0 * DT;
    var R = Math.max(1e-6, rho) * 1e-4, p11 = qRoll, p12 = 0, p22 = qRate, k1 = 0, k2 = 0;   // rho = 1: 100 us costs as much as 1 deg
    for (var i = 0; i < 20000; i++) {
      var pb1 = p11 * b1 + p12 * b2, pb2 = p12 * b1 + p22 * b2, den = R + b1 * pb1 + b2 * pb2;
      var n1 = (pb1 * a11 + pb2 * a21) / den, n2 = (pb1 * a12 + pb2 * a22) / den;
      var m11 = p11 * a11 + p12 * a21, m12 = p11 * a12 + p12 * a22, m21 = p12 * a11 + p22 * a21, m22 = p12 * a12 + p22 * a22;
      var h1 = pb1 * a11 + pb2 * a21, h2 = pb1 * a12 + pb2 * a22;
      p11 = qRoll + a11 * m11 + a21 * m21 - h1 * n1;
      p12 = a11 * m12 + a21 * m22 - h1 * n2;
      p22 = qRate + a12 * m12 + a22 * m22 - h2 * n2;
      var done = abs(n1 - k1) + abs(n2 - k2) < 1e-10 * (1 + abs(n1) + abs(n2));
      k1 = n1; k2 = n2;
      if (done && i > 5) break;
    }
    return [-k1, -k2];                               // u = K1 * roll + K2 * rate, positive pushes back
  }
  function makeLqr(P, limit, base) {
    var K = lqrGains(base, P.q_roll, P.q_rate, P.rho), est = makeEstimator(base, P.tau_d, Math.round(P.N_d));
    return withEstimator(est, limit, function () {
      est.predict();
      return K[0] * est.thp + K[1] * est.wp + P.gamma * est.d / (est.d >= 0 ? base.b_R : base.b_L);
    });
  }

  // ---------- algorithm list ----------
  function base(mass) { return DATA.law4[profileIndex(mass)]; }
  function from(key) { return function (mass) { return base(mass)[key]; }; }
  function par(key, label, unit, min, max, step, def, help) { return { key: key, label: label, unit: unit, min: min, max: max, step: step, help: help, def: def }; }
  var LIMIT = par("limit", "最大推力", "µs", 25, 500, 5, 150, "推力最多离开中位多少微秒。越大越有力，也越耗电、越危险。");
  var KPS = par("Kp_soft", "小角度回正力", "µs/°", 0, 40, 0.01, from("Kp_soft"), "船倾斜较小时，每倾斜 1 度推多少。");
  var KPH = par("Kp_high", "大角度回正力", "µs/°", 0, 60, 0.01, from("Kp_high"), "船倾斜较大时，每倾斜 1 度推多少。");
  var TH1 = par("theta_soft_1", "开始变硬的角度", "°", 0, 10, 0.1, from("theta_soft_1"), "超过这个角度，回正力开始从小变大。");
  var TH2 = par("theta_soft_2", "完全变硬的角度", "°", 0.5, 20, 0.1, from("theta_soft_2"), "到这个角度，回正力用满大角度的数值。");
  var KD = par("Kd", "阻尼（抗晃动）", "µs/(°/s)", 0, 30, 0.01, from("Kd"), "船转得越快推得越多，用来消耗晃动。太大会因为推力延迟而自己晃起来。");
  var ND = par("N_d", "预测步数", "×10 ms", 1, 12, 1, from("N_d"), "算法认为推力晚多久才起作用，就提前预测多久。");
  var B0 = par("b_0", "推力效果估计", "°/s²/µs", 0.2, 2, 0.000005, from("b_0"), "算法以为每微秒能让船转多快。左右两侧按同一比例一起改。");
  var QUIET = par("quiet_us", "安静区", "µs", 0, 30, 0.5, from("quiet_us"), "比这更小的推力不输出，避免电机一直抖。");
  var GAM = par("gamma_dob", "扰动抵消比例", "", 0, 1.2, 0.01, from("gamma_dob"), "估计出的外力抵消多少。1 = 全部抵消，0 = 不抵消。");
  var DOBF = par("u_dob_frac", "抵消力占比上限", "", 0, 1, 0.01, from("u_dob_frac"), "抵消外力最多可以用掉最大推力的几成。");
  var TAUQ = par("tau_q", "扰动估计时间", "s", 0.05, 2, 0.001, from("tau_q"), "多久才认出有持续的外力。越小越快，也越容易受噪声影响。");
  function redo(p, def, help) { return par(p.key, p.label, p.unit, p.min, p.max, p.step, def, help || p.help); }
  function by(a, b, c) { return function (mass) { return [a, b, c][profileIndex(mass)]; }; }

  var LIST = [
    { id: "off", name: "关闭", tag: "对照", desc: "电机不动，船自己晃。用来做比较的基准。", params: [], make: function () { return function () { return 0; }; } },
    { id: "law0", name: "law0 直接比例", tag: "固件", desc: "固件原算法：倾斜多少度就按比例推多少，没有滤波、阻尼和渐变。固件上电后的默认算法。",
      params: [LIMIT, par("p", "每度推力", "µs/°", 1, 200, 1, 20, "每倾斜 1 度推多少微秒，对应固件命令 p20。")], make: makeLaw0 },
    { id: "law1", name: "law1 旧版 v2.0", tag: "固件", desc: "固件原算法：旧版前馈加 PID，发现来回晃时自动减力。小于 1 度时基本不推。其他常数是经验值，没有开放。",
      params: [LIMIT, par("kd", "阻尼系数", "", 0, 60, 1, 16, "旧版公式里的阻尼，固件默认 16（编译时设定）。")], make: makeLaw1 },
    { id: "law2", name: "law2 需要时抗晃", tag: "固件", desc: "固件原算法：平时只慢慢纠正持续倾斜，检测到来回晃动才加入抗晃动部分。内部常数写死在固件里，这里只能改最大推力。",
      params: [LIMIT], make: function (P, lim) { return makeRocking(lim, false); } },
    { id: "law3", name: "law3 一直抗晃", tag: "固件", desc: "固件原算法：与 law2 相同，但抗晃动部分始终开启。内部常数写死在固件里，这里只能改最大推力。",
      params: [LIMIT], make: function (P, lim) { return makeRocking(lim, true); } },
    { id: "law4", name: "law4 预测加抵消", tag: "固件", desc: "固件原算法：估计船的状态和外力，预测延迟后的姿态再推。已知缺点：人侧身时外力估计慢约 1 秒，会短暂推错方向。",
      params: [LIMIT, KPS, KPH, TH1, TH2, KD, TAUQ, GAM, DOBF, ND, B0, QUIET], make: function (P, lim, b) { return makeLaw4(P, lim, b, P.u_dob_frac, false); } },
    { id: "pd", name: "PD 简单回正加阻尼", tag: "对照", desc: "只用当前角度和转速，增益与 law4 相同，没有预测也不估计外力。推力比实测再晚约 100 毫秒时，可能比不开电机更晃。不在固件里。",
      params: [LIMIT, KPS, KPH, TH1, TH2, KD], make: makePd },
    { id: "pdpred", name: "PD 加预测", tag: "对照", desc: "law4 去掉外力抵消，只留预测和 PD，用来看预测单独有没有帮助。不在固件里。",
      params: [LIMIT, KPS, KPH, TH1, TH2, KD, TAUQ, ND, B0, QUIET], make: function (P, lim, b) { return makeLaw4(P, lim, b, 0, false); } },
    { id: "pid", name: "普通 PID", tag: "对照", desc: "最常见的比例、积分、微分控制，推力到顶时停止积分。推力比实测再晚约 75 毫秒以上时，可能比不开电机更晃。不在固件里。",
      params: [LIMIT, par("Kp", "比例 P", "µs/°", 0, 60, 0.1, 3, "每倾斜 1 度推多少。船自己也会回正，加上推力延迟，太大反而晃得更厉害。"), par("Ki", "积分 I", "µs/(°·s)", 0, 200, 1, 120, "倾斜一直不消失时，推力每秒增加多少。太大会来回晃。"), par("Kd", "微分 D", "µs/(°/s)", 0, 30, 0.1, 10, "船转得越快推得越多，用来消耗晃动。")], make: makePid },
    { id: "pdbias", name: "PD 加快速偏置补偿", tag: "实验", desc: "PD 之外，用陀螺仪和自己发出的推力快速算出人的重心偏了多少，并直接抵消。不做向前预测。针对人一直乱动。很怕延迟：推力比实测再晚 50 毫秒就开始变差，约 75 毫秒以上时可能比不开电机更晃。不在固件里，没有下过水。",
      params: [LIMIT, par("Kp", "回正力 P", "µs/°", 0, 40, 0.1, 2, "每倾斜 1 度推多少。船自己也会回正，这里不需要很大。"), par("Kd", "阻尼 D", "µs/(°/s)", 0, 30, 0.1, 8, "船转得越快推得越多。"), par("tau_bias", "偏置估计时间", "s", 0.03, 1, 0.01, 0.1, "多快认出重心偏移。越小反应越快，但太小会抖动或自己晃起来。"), par("gamma", "偏置抵消比例", "", 0, 1.2, 0.01, 0.96, "认出的偏移抵消多少。1 = 全部抵消。"), redo(ND, 12, "算法认为推力晚多久起作用，只用来分清哪些转动是自己推出来的。")], make: makePdBias },
    { id: "law4fix", name: "law4 修正版", tag: "实验", desc: "law4 的改进：预测时改用快速的外力估计，人侧身时不再误以为船会弹回，因此不再推错方向。推力比实测再晚 75 毫秒时在浪里不如原版，约 100 毫秒时可能比不开电机更晃。不在固件里，没有下过水。",
      params: [LIMIT, KPS, KPH, TH1, TH2, KD, par("tau_fast", "快速外力估计时间", "s", 0.03, 1, 0.01, 0.05, "预测时使用的外力多久更新一次。原版 law4 约 1 秒，是推错方向的原因。"), redo(TAUQ, 0.05, "抵消外力时再平滑多久。越小抵消越快。"), redo(GAM, 1), DOBF, ND, B0, QUIET], make: function (P, lim, b) { return makeLaw4(P, lim, b, P.u_dob_frac, true); } },
    { id: "lqr", name: "LQR 最优控制", tag: "实验", desc: "根据船的模型自动算出最合适的回正力和阻尼，再加外力估计和延迟预测。只需调“多在乎什么”。推力比实测再晚 75 毫秒左右开始变差；推力又比预计强时，可能比不开电机更晃。不在固件里，没有下过水。",
      params: [LIMIT, par("q_roll", "在乎倾斜", "", 0, 20, 0.1, 1, "越大越努力减小倾斜角度。"), par("q_rate", "在乎转动", "", 0, 2, 0.01, 0.1, "越大越努力压住转动，相当于更多阻尼。"), par("rho", "在乎省力", "", 0.05, 40, 0.05, 12, "越大推力越温和。1 表示 100 µs 的推力和 1 度倾斜一样“贵”。"), par("tau_d", "外力估计时间", "s", 0.03, 1, 0.01, 0.08, "多快认出外力。"), par("gamma", "外力抵消比例", "", 0, 1.2, 0.01, 0.98, "认出的外力抵消多少。"), redo(ND, 9)], make: makeLqr },
    { id: "custom", name: "自己写算法", tag: "自定义", desc: "在编辑框里写自己的算法，用 JavaScript。返回推力（µs），正数把向右倾斜的船推回来。",
      params: [LIMIT, par("Kp", "p.Kp", "", 0, 60, 0.1, 3, "代码里用 p.Kp 读取，含义由你决定。"), par("Ki", "p.Ki", "", 0, 100, 0.1, 1, "代码里用 p.Ki 读取，含义由你决定。"), par("Kd", "p.Kd", "", 0, 30, 0.1, 6, "代码里用 p.Kd 读取，含义由你决定。")], make: null }
  ];
  var algos = LIST.map(function (a) {
    return { id: a.id, name: a.name, tag: a.tag, desc: a.desc, params: a.params.map(function (p) {
      return { key: p.key, label: p.label, unit: p.unit, min: p.min, max: p.max, step: p.step, help: p.help };
    }) };
  });
  function find(id) { for (var i = 0; i < LIST.length; i++) if (LIST[i].id === id) return LIST[i]; return null; }
  function defaults(id, mass) {
    var a = find(id), out = {};
    if (a) a.params.forEach(function (p) { out[p.key] = typeof p.def === "function" ? p.def(mass === undefined ? 45 : mass) : p.def; });
    return out;
  }

  var customExample = [
    "// 每 10 毫秒运行一次。要用 return 返回推力（微秒）。",
    "// roll  倾斜角（度），向右倾斜为正      rate  转动速度（度/秒）",
    "// dt    时间间隔 0.01 秒                limit 最大推力（微秒）",
    "// s     记忆，开始时是空的 {}           p     参数滑块的数值",
    "// 正的推力会把向右倾斜的船推回来。",
    "",
    "// 第一次运行时，准备好记忆",
    "if (s.sum === undefined) s.sum = 0;",
    "",
    "// 积分：倾斜一直不消失，就慢慢加力（最多用一半推力）",
    "s.sum += p.Ki * roll * dt;",
    "s.sum = Math.max(-limit / 2, Math.min(limit / 2, s.sum));",
    "",
    "// 比例 + 积分 + 阻尼",
    "return p.Kp * roll + s.sum + p.Kd * rate;"
  ].join("\n");

  function explain(e) {                              // browser errors are English: say it in Chinese, keep the original
    var m = String(e && e.message || e), x;
    var t = (x = /^(\S+) is not defined/.exec(m)) ? "没有叫 " + x[1] + " 的东西，请检查拼写" :
      (x = /^(.+) is not a function/.exec(m)) ? x[1] + " 不是函数，不能这样调用" :
      /Cannot (read|set) propert/.test(m) ? "用到了还没有准备好的数据，请先给它一个初始值" :
      /Assignment to constant/.test(m) ? "const 定义的值不能修改，请改用 let" :
      /already been declared/.test(m) ? "同一个名字定义了两次" :
      /call stack/.test(m) ? "函数不停地调用自己" :
      /end of input|missing \)/.test(m) ? "少了括号或大括号" :
      /Unexpected|Invalid|missing/.test(m) ? "有多余或写错的符号" :
      /[\u4e00-\u9fff]/.test(m) ? "" : "请检查代码";
    return t ? t + "（原文：" + m + "）" : m;
  }

  // ---------- one run ----------
  function settleTime(d, th, n) {
    // Seconds from the start of the last change in the disturbance until roll stays within 0.5 deg of its final value.
    // null if the disturbance never stops changing, or the boat is still moving at the end.
    var k, last = -1, first, gap = 20;
    for (k = n - 1; k > 0; k--) if (d[k] !== d[k - 1]) { last = k; break; }
    if (last < 0 || n - last < 200) return null;
    first = last;
    for (k = last; k > 0 && first - k <= gap; k--) if (d[k] !== d[k - 1]) first = k;
    var ref = 0;
    if (abs(d[n - 1]) > 1e-9) { for (k = n - 200; k < n; k++) ref += th[k]; ref /= 200; }
    for (k = n - 1; k >= 0; k--) if (abs(th[k] - ref) > 0.5) break;
    if (k >= n - 100) return null;
    return Math.max(0, k * 0.01 - (first - 1) * 0.01);
  }

  function simulate(cfg) {
    var mass = isFinite(cfg.mass) && cfg.mass !== null && cfg.mass !== undefined ? Number(cfg.mass) : 45;
    var d = cfg.disturbance || new Float64Array(6000), n = d.length, k, s, i;
    var q = boatParams(mass, cfg.hull), p = q.p, I = q.I, algo = find(cfg.algo), error = null;
    var P = defaults(cfg.algo, mass), given = cfg.params || {};
    for (var key in given) if (P[key] === undefined || (typeof given[key] === "number" && isFinite(given[key]))) P[key] = given[key];
    var limit = f(clamp(P.limit === undefined ? 150 : P.limit, 0, 500)), step = null;
    if (!algo) error = "没有这个算法：" + cfg.algo;
    else if (algo.id === "custom") {
      var fn = null, mem = {};
      try { fn = new Function("roll", "rate", "dt", "limit", "s", "p", String(cfg.code || "")); }
      catch (e) { error = "代码写法有错误：" + explain(e); }
      if (fn) step = shaped(function (r, w) {
        var u;
        try { u = fn(r, w, DT, limit, mem, P); }
        catch (e) { error = "代码运行出错：" + explain(e); return 0; }
        if (typeof u !== "number" || !isFinite(u)) {
          error = u === undefined ? "代码没有返回推力，请检查是否写了 return。" : "代码返回的推力不是有效数字。";
          return 0;
        }
        return u;
      }, limit);
    } else step = algo.make(P, limit, base(mass));

    var roll = new Float64Array(n), rate = new Float64Array(n), push = new Float64Array(n), pushL = new Float64Array(n), pushR = new Float64Array(n);
    var force = new Float64Array(n);                 // thrust of each sent command, so pow() runs once per tick
    var x0 = 0, x1 = 0, x2 = 0, dt = 0.01 / SUB, tipped = -1, sign = cfg.wrongWay ? -1 : 1;
    var delay = p[5] + (Number(cfg.extraDelayMs) || 0) / 1000, lagK = p[6] > 1e-4 ? 1 - Math.exp(-dt / p[6]) : 1;
    var seed = (Math.floor(Number(cfg.seed) || 0) + 1) >>> 0;   // sim.py: scene i uses sensor noise seed i + 1
    function noise() {
      var a = 0;
      for (var j = 0; j < 12; ++j) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; a += seed / 4294967296; }
      return a - 6;
    }
    var c1 = -2 * p[1] * p[0], c0 = p[0] * p[0];
    for (k = 0; k < n; ++k) {
      roll[k] = x0; rate[k] = x1;
      if (abs(x0) > TIP) { tipped = k; break; }
      var r = f(cround((x0 + 0.03 * noise()) * 16) / 16), w = f(cround((x1 + 0.08 * noise()) * 16) / 16);
      var u = step ? sign * cround(step(r, w)) : 0;
      if (error) { u = 0; step = null; }
      u += 0;                                        // no negative zero
      push[k] = u;
      if (u > 0) pushR[k] = u; else pushL[k] = -u + 0;
      var mag = 100 * Math.pow(abs(u) / 100, p[7]);
      force[k] = u >= 0 ? -p[3] * mag : p[4] * mag;
      var dk = d[k] / I;
      for (s = 0; s < SUB; ++s) {
        i = Math.floor((k * 0.01 + (s + 0.5) * 0.01 / SUB - delay) / 0.01);
        var a = i < 0 ? 0 : force[i];
        x2 = lagK < 1 ? x2 + (a - x2) * lagK : a;
        x1 += dt * (c1 * x1 - p[2] * abs(x1) * x1 - c0 * x0 + x2 + dk);
        x0 += dt * x1;
      }
    }
    if (tipped >= 0) for (k = tipped + 1; k < n; ++k) { roll[k] = roll[tipped]; rate[k] = rate[tipped]; }
    var m = { rms: 0, peak: 0, settle: null, meanPush: 0, sideN: 0, tipped: tipped >= 0 }, from1 = Math.min(100, n);
    for (k = 0; k < n; ++k) { m.meanPush += abs(push[k]); m.sideN += push[k]; }
    m.sideN = n ? SIDE * thrustN(m.sideN / n) : 0;   // average sideways force on the boat, + = to starboard
    m.meanPush = n ? m.meanPush / n : 0;
    if (tipped >= 0) m.rms = m.peak = TIP;           // as in sim.py
    else if (n > from1) {
      for (k = from1; k < n; ++k) { m.rms += roll[k] * roll[k]; m.peak = Math.max(m.peak, abs(roll[k])); }
      m.rms = Math.sqrt(m.rms / (n - from1));
      m.settle = settleTime(d, roll, n);
    }
    return { algo: cfg.algo, n: n, dt: DT, roll: roll, rate: rate, push: push, pushL: pushL, pushR: pushR, tippedAt: tipped, error: error, metrics: m };
  }

  return { DT: DT, scenes: scenes, algos: algos, defaults: defaults, boat: boat, thrustN: thrustN, disturbance: disturbance, simulate: simulate, customExample: customExample, lqrGains: lqrGains };
}

var AWAVA = (typeof AWAVA === "undefined") ? {} : AWAVA;
AWAVA.sim = AWAVA_SIM_FACTORY(AWAVA_DATA);
if (typeof module !== "undefined" && module.exports) module.exports = { sim: AWAVA.sim, AWAVA_SIM_FACTORY: AWAVA_SIM_FACTORY, AWAVA_DATA: AWAVA_DATA };
