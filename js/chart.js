// Roll and push curves for both boats on a shared time axis.
var AWAVA = (typeof AWAVA === "undefined") ? {} : AWAVA;

AWAVA.createChart = function (canvas, opts) {
  "use strict";
  opts = opts || {};
  var D = AWAVA._draw, css = D.css;
  var ctx = canvas.getContext("2d");
  var base = document.createElement("canvas"), bctx = base.getContext("2d");  // static layer
  var th, box, data = null, time = 0, hover = null, dragging = false, dead = false, raf = 0;
  var L = {}, rollAxis, pushAxis;
  var DASH = [7, 4];

  function niceStep(span, count) {
    var raw = span / count, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 && p >= 10 ? 2.5 : m <= 5 ? 5 : 10) * p;
  }
  function range(key, floor) {
    var lo = 0, hi = 0;
    [data.A, data.B].forEach(function (r) {
      var v = r && r[key];
      if (v) for (var i = 0; i < v.length; i++) { if (v[i] < lo) lo = v[i]; else if (v[i] > hi) hi = v[i]; }
    });
    // A minimum span keeps sensor-size noise from filling the plot.
    var pad = (hi - lo) * 0.05;
    return [Math.min(lo - pad, -floor), Math.max(hi + pad, floor)];
  }
  function axis(key, floor, y, h) {
    var r = range(key, floor), step = niceStep(r[1] - r[0], Math.max(2, Math.floor(h / 26)));
    var lo = Math.floor(r[0] / step + 1e-9) * step, hi = Math.ceil(r[1] / step - 1e-9) * step;
    return { lo: lo, hi: hi, step: step, y: y, h: h, at: function (v) { return y + (hi - v) / (hi - lo) * h; } };
  }
  function dur() { return data ? D.num(data.duration, 0) || lengthOf() : 0; }
  function lengthOf() { var r = data.A || data.B; return r ? r.n * r.dt : 1; }
  function xAt(t) { return L.x + (dur() ? t / dur() : 0) * L.w; }
  function tAt(x) { return D.clamp((x - L.x) / L.w, 0, 1) * dur(); }
  function sample(r, key, t) {
    if (!r || !r[key] || !r[key].length) return null;
    return r[key][D.clamp(Math.round(t / (r.dt || 0.01)), 0, r[key].length - 1)];
  }

  // Trace with first/min/max/last per pixel column, so short peaks survive.
  function trace(c, v, dt, yAt) {
    var n = v.length, col = -1, i0 = 0, lo, hi, iLo, iHi, started = false;
    function pt(i) {
      var x = xAt(i * dt), y = yAt(v[i]);
      if (started) c.lineTo(x, y); else { c.moveTo(x, y); started = true; }
    }
    function flush(end) {
      pt(i0);
      if (Math.abs(yAt(lo) - yAt(hi)) > 0.4) { pt(Math.min(iLo, iHi)); pt(Math.max(iLo, iHi)); }
      if (end !== i0) pt(end);
    }
    c.beginPath();
    for (var i = 0; i < n; i++) {
      var k = Math.floor(xAt(i * dt));
      if (k !== col) {
        if (col >= 0) flush(i - 1);
        col = k; i0 = iLo = iHi = i; lo = hi = v[i];
      } else {
        if (v[i] < lo) { lo = v[i]; iLo = i; }
        if (v[i] > hi) { hi = v[i]; iHi = i; }
      }
    }
    if (n) flush(n - 1);
  }

  function layout() {
    var W = box.w, H = box.h, small = W < 480;
    L.fs = small ? 10.5 : 11.5;
    L.x = small ? 40 : 48;
    L.w = Math.max(40, W - L.x - 12);
    L.legend = 20;
    L.strip = H < 240 ? 0 : 20;
    var top = L.legend + 6 + L.strip + (L.strip ? 4 : 0), bottom = 20, gap = L.fs + 12, cap = L.fs + 5;
    var room = H - top - cap - gap - bottom;
    L.ry = top + cap; L.rh = Math.max(30, room * 0.58);
    L.py = L.ry + L.rh + gap; L.ph = Math.max(24, room * 0.42);
    L.end = L.py + L.ph;
  }

  function text(c, s, x, y, align, color, weight) {
    c.font = (weight ? weight + " " : "") + L.fs + "px " + D.FONT;
    c.textAlign = align || "left";
    c.fillStyle = color || css(th.muted);
    c.fillText(s, x, y);
  }
  function clip(c, s, max) {
    s = String(s == null ? "" : s);
    if (c.measureText(s).width <= max) return s;
    while (s.length > 1 && c.measureText(s + "…").width > max) s = s.slice(0, -1);
    return s + "…";
  }

  function plotFrame(ax, title, unitFmt) {
    var c = bctx, v, y;
    text(c, title, L.x, ax.y - 5, "left", css(th.ink), "600");
    for (v = ax.lo; v <= ax.hi + ax.step * 1e-6; v += ax.step) {
      if (Math.abs(v) < ax.step * 1e-6) v = 0;
      y = Math.round(ax.at(v)) + 0.5;
      c.strokeStyle = v === 0 ? css(th.muted, 0.9) : css(th.line, 0.8);
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(L.x, y); c.lineTo(L.x + L.w, y); c.stroke();
      text(c, unitFmt(v), L.x - 6, y + L.fs * 0.35, "right");
    }
  }
  function sgn(v, d) {
    var s = Math.abs(v).toFixed(d);
    return (Number(s) === 0 ? "" : v > 0 ? "+" : "−") + s;
  }

  function render() {
    if (dead || !box) return;
    base.width = canvas.width; base.height = canvas.height;
    var c = bctx, i, t;
    c.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    c.fillStyle = css(th.panel);
    c.fillRect(0, 0, box.w, box.h);
    layout();
    if (!data) { text(c, "还没有数据", box.w / 2, box.h / 2, "center"); return; }
    rollAxis = axis("roll", 1, L.ry, L.rh);
    pushAxis = axis("push", 50, L.py, L.ph);

    // Disturbance: its own faint strip, no scale of its own is implied for the plots.
    var d = data.disturbance, peak = 0;
    if (L.strip && d && d.length) {
      for (i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]) || 0);
      var sy = L.legend + 6 + L.strip / 2, sh = L.strip / 2 - 1, ddt = data.A ? data.A.dt : data.B ? data.B.dt : 0.01;
      c.save();
      trace(c, d, ddt, function (v) { return sy - (peak ? v / peak : 0) * sh; });
      c.lineTo(xAt((d.length - 1) * ddt), sy); c.lineTo(L.x, sy); c.closePath();
      c.fillStyle = css(th.muted, 0.35); c.fill();
      c.strokeStyle = css(th.muted, 0.6); c.lineWidth = 1; c.stroke();
      c.restore();
      text(c, "扰动", L.x - 6, sy + 4, "right");
      // Loud moments also shade the plots behind the curves.
      if (peak) {
        c.fillStyle = css(th.muted, 0.09);
        var from = -1;
        for (i = 0; i <= d.length; i++) {
          var loud = i < d.length && Math.abs(d[i]) > 0.5 * peak;
          if (loud && from < 0) from = i;
          if (!loud && from >= 0) {
            c.fillRect(xAt(from * ddt), L.ry, Math.max(1.5, xAt(i * ddt) - xAt(from * ddt)), L.end - L.ry);
            from = -1;
          }
        }
      }
    }

    plotFrame(rollAxis, box.w < 480 ? "横摇角 (°)　正 = 右舷低" : "横摇角 (°)　正数 = 右舷低", function (v) { return sgn(v, rollAxis.step < 1 ? 1 : 0); });
    plotFrame(pushAxis, box.w < 480 ? "推力指令 (µs)　正 = 右侧电机" : "推力指令 (µs)　正数 = 右侧电机推，负数 = 左侧电机推", function (v) { return sgn(v, 0); });

    // The user's own shoves: a small marker pointing to the side that was pushed down.
    (data.pokes || []).forEach(function (p) {
      var px = xAt(p.t), up = p.size > 0, y0 = up ? L.ry + 3 : L.ry + L.rh - 3, k = up ? 1 : -1;
      c.fillStyle = css(th.ink, 0.8);
      c.beginPath(); c.moveTo(px - 5, y0 + 7 * k); c.lineTo(px + 5, y0 + 7 * k); c.lineTo(px, y0); c.closePath(); c.fill();
      c.strokeStyle = css(th.ink, 0.35); c.lineWidth = 1;
      c.beginPath(); c.moveTo(px, L.ry); c.lineTo(px, L.end); c.stroke();
    });

    // Time axis
    var step = niceStep(dur(), Math.max(3, Math.floor(L.w / 70)));
    for (t = 0; t <= dur() + 1e-6; t += step) {
      var x = Math.round(xAt(t)) + 0.5;
      c.strokeStyle = css(th.line, 0.55);
      c.beginPath(); c.moveTo(x, L.ry); c.lineTo(x, L.ry + L.rh); c.moveTo(x, L.py); c.lineTo(x, L.end + 3); c.stroke();
      var last = t + step > dur() + 1e-6;
      text(c, String(+t.toFixed(2)) + (last ? " 秒" : ""), last ? Math.min(x + 16, box.w - 3) : x, L.end + 15, last ? "right" : "center");
    }

    // Curves: A solid, B dashed on top, so A shows through the gaps when they coincide.
    [["A", th.a], ["B", th.b]].forEach(function (p) {
      var r = data[p[0]];
      if (!r) return;
      [["roll", rollAxis], ["push", pushAxis]].forEach(function (q) {
        var v = r[q[0]];
        if (!v || !v.length) return;
        c.save();
        c.beginPath(); c.rect(L.x, q[1].y - 2, L.w + 1, q[1].h + 4); c.clip();
        c.lineJoin = "round";
        c.setLineDash(p[0] === "B" ? DASH : []);
        trace(c, v, r.dt || 0.01, q[1].at);
        c.strokeStyle = css(p[1]);
        c.lineWidth = p[0] === "A" ? 2.2 : 2;
        c.stroke();
        c.restore();
      });
      if (r.tippedAt >= 0) {
        var tx = xAt(r.tippedAt * (r.dt || 0.01)), ty = rollAxis.at(r.roll[r.tippedAt]);
        c.strokeStyle = css(th.warn); c.lineWidth = 2.5;
        c.beginPath();
        c.moveTo(tx - 5, ty - 5); c.lineTo(tx + 5, ty + 5); c.moveTo(tx + 5, ty - 5); c.lineTo(tx - 5, ty + 5);
        c.stroke();
        var left = tx > L.x + L.w - 60;
        text(c, p[0] + " 已翻", tx + (left ? -9 : 9), ty + (r.roll[r.tippedAt] > 0 ? 14 : -7) + (p[0] === "B" ? (ty < L.ry + 30 ? 13 : -13) : 0),
          left ? "right" : "left", css(th.warn), "600");
      }
    });

    // Legend with line samples
    var lx = L.x, half = L.w / 2;
    [["A", th.a, data.labelA], ["B", th.b, data.labelB]].forEach(function (p) {
      c.strokeStyle = css(p[1]); c.lineWidth = 2.4;
      c.setLineDash(p[0] === "B" ? DASH : []);
      c.beginPath(); c.moveTo(lx, 12); c.lineTo(lx + 29, 12); c.stroke();
      c.setLineDash([]);
      c.font = "600 " + L.fs + "px " + D.FONT;
      var name = p[2] == null ? "" : String(p[2]);
      if (name.indexOf(p[0]) !== 0) name = p[0] + "　" + name;
      name = clip(c, name, half - 48);
      text(c, name, lx + 35, 16, "left", css(th.ink), "600");
      lx += Math.min(half, 35 + c.measureText(name).width + 24);
    });
  }

  function overlay() {
    raf = 0;
    if (dead || !box) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(base, 0, 0);
    if (!data) return;
    ctx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    var x = xAt(D.clamp(time, 0, dur()));
    ctx.strokeStyle = css(th.ink); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x, L.ry - 2); ctx.lineTo(x, L.end); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 5, L.ry - 8); ctx.lineTo(x + 5, L.ry - 8); ctx.lineTo(x, L.ry - 1); ctx.closePath();
    ctx.fillStyle = css(th.ink); ctx.fill();
    dots(time);
    if (hover != null) tooltip(hover);
  }

  function dots(t) {
    [["A", th.a], ["B", th.b]].forEach(function (p) {
      [["roll", rollAxis], ["push", pushAxis]].forEach(function (q) {
        var v = sample(data[p[0]], q[0], t);
        if (v == null) return;
        ctx.beginPath();
        if (p[0] === "A") ctx.arc(xAt(t), q[1].at(v), 4, 0, 7);
        else ctx.rect(xAt(t) - 3.5, q[1].at(v) - 3.5, 7, 7);
        ctx.fillStyle = css(p[1]); ctx.fill();
        ctx.strokeStyle = css(th.panel); ctx.lineWidth = 1.5; ctx.stroke();
      });
    });
  }

  function tooltip(t) {
    var x = xAt(t);
    ctx.strokeStyle = css(th.muted); ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x, L.ry); ctx.lineTo(x, L.end); ctx.stroke();
    ctx.setLineDash([]);
    dots(t);
    var lh = L.fs + 6, w = 142, h = lh * 3 + 10;
    var bx = x + 12 + w > box.w - 4 ? x - 12 - w : x + 12, by = L.ry + 4;
    bx = Math.max(2, bx);
    ctx.beginPath(); ctx.roundRect(bx, by, w, h, 5);
    ctx.fillStyle = css(th.panel, 0.96); ctx.fill();
    ctx.strokeStyle = css(th.line); ctx.stroke();
    text(ctx, t.toFixed(2) + " 秒", bx + 8, by + lh, "left");
    [["A", th.a], ["B", th.b]].forEach(function (p, i) {
      var y = by + lh * (i + 2), r = sample(data[p[0]], "roll", t), u = sample(data[p[0]], "push", t);
      ctx.strokeStyle = css(p[1]); ctx.lineWidth = 2.4;
      ctx.setLineDash(i ? [5, 3] : []);
      ctx.beginPath(); ctx.moveTo(bx + 8, y - 4); ctx.lineTo(bx + 21, y - 4); ctx.stroke();
      ctx.setLineDash([]);
      text(ctx, p[0], bx + 26, y, "left", css(th.ink), "600");
      text(ctx, r == null ? "–" : sgn(r, 2) + "°", bx + 82, y, "right", css(th.ink));
      text(ctx, u == null ? "–" : sgn(u, 0) + " µs", bx + w - 8, y, "right", css(th.ink));
    });
  }

  function queue() { if (!raf && !dead) raf = requestAnimationFrame(overlay); }

  function local(e) { return e.clientX - canvas.getBoundingClientRect().left; }
  function seek(t) {
    time = D.clamp(t, 0, dur());
    if (opts.onSeek) opts.onSeek(time);
    queue();
  }
  var on = {
    pointerdown: function (e) {
      if (!data || e.button > 0) return;
      dragging = true;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
      seek(tAt(local(e)));
    },
    pointermove: function (e) {
      if (!data) return;
      var x = local(e), inside = x >= L.x - 4 && x <= L.x + L.w + 4;
      hover = inside || dragging ? tAt(x) : null;
      if (dragging) seek(hover); else queue();
    },
    pointerup: function (e) { dragging = false; if (e.pointerType === "touch") hover = null; queue(); },
    pointercancel: function () { dragging = false; hover = null; queue(); },
    pointerleave: function () { if (!dragging) { hover = null; queue(); } },
    keydown: function (e) {
      if (!data || e.altKey || e.ctrlKey || e.metaKey) return;
      var k = e.shiftKey ? 1 : 0.1;
      var t = e.key === "ArrowLeft" ? time - k : e.key === "ArrowRight" ? time + k :
        e.key === "Home" ? 0 : e.key === "End" ? dur() : null;
      if (t == null) return;
      e.preventDefault(); e.stopPropagation();
      seek(t);
    }
  };
  for (var k in on) canvas.addEventListener(k, on[k]);
  var oldTouch = canvas.style.touchAction, oldCursor = canvas.style.cursor;
  canvas.style.touchAction = "pan-y";
  canvas.style.cursor = "crosshair";
  if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;
  if (!canvas.hasAttribute("aria-label")) {
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "横摇角和推力曲线。左右方向键移动时间，按住 Shift 每次 1 秒");
  }

  function resize() {
    if (dead) return;
    th = D.theme();
    box = D.fit(canvas);
    render();
    overlay();
  }
  resize();
  return {
    resize: resize,
    setData: function (d) { data = d && (d.A || d.B) ? d : null; hover = data ? hover : null; render(); queue(); },
    setTime: function (t) { t = D.num(t, 0); if (t !== time) { time = t; queue(); } },
    destroy: function () {
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      for (var k in on) canvas.removeEventListener(k, on[k]);
      canvas.style.touchAction = oldTouch;
      canvas.style.cursor = oldCursor;
      base.width = base.height = 0;
      data = null;
    }
  };
};
