// Page logic: settings, recomputing both boats, playback, scores, ranking.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var KEY = "awava-pool-v1", SIDES = ["a", "b"], TIMEOUT = 3000;
  var sim = window.AWAVA && AWAVA.sim;
  if (!sim || !AWAVA.createView2D || !AWAVA.createChart || !AWAVA.runCustom) {
    $("fatal").textContent = "页面文件不完整，模拟器没有启动。请确认 web 文件夹里的 js 文件都在，再重新打开。";
    $("fatal").hidden = false; $("stage").hidden = true; document.querySelector(".results").hidden = true;
    return;
  }
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)"), darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  var clamp = function (v, lo, hi) { return Math.max(lo, Math.min(hi, v)); };
  var algoOf = function (id) { return sim.algos.find(function (a) { return a.id === id; }); };
  var sceneOf = function (id) { return sim.scenes.find(function (s) { return s.id === id; }); };

  // Text is always set through textContent, so user text cannot become markup.
  function el(tag, props) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === "text") node.textContent = props[k];
      else if (k === "class") node.className = props[k];
      else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), props[k]);
      else node.setAttribute(k, props[k]);
    });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) node.append(arguments[i]);
    return node;
  }

  // ---------- settings ----------
  var LIMITS = { mass: [0, 110], delay: [0, 150], strength: [0, 3], seed: [0, 19] };
  function freshSide(algo) { return { algo: algo, changed: {}, code: sim.customExample, draft: sim.customExample }; }
  function freshState() {
    return { mass: 45, hull: "mid", delay: 0, scene: "moving", seed: 0, strength: 1, view: "2d", speed: 1, theme: "auto", a: freshSide("off"), b: freshSide("pd") };
  }
  function load() {
    var s = freshState(), old;
    try { old = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* storage blocked or damaged */ }
    if (!old || typeof old !== "object") return s;
    Object.keys(LIMITS).forEach(function (k) { if (Number.isFinite(old[k])) s[k] = clamp(old[k], LIMITS[k][0], LIMITS[k][1]); });
    s.seed = Math.round(s.seed);
    if (sceneOf(old.scene)) s.scene = old.scene;
    if (/^(stiff|mid|soft)$/.test(old.hull)) s.hull = old.hull;
    if (old.view === "3d" && AWAVA.createView3D) s.view = "3d";
    if ([0.25, 0.5, 1, 1.5, 2].indexOf(old.speed) >= 0) s.speed = old.speed;
    if (old.theme === "light" || old.theme === "dark") s.theme = old.theme;
    SIDES.forEach(function (k) {
      var o = old[k]; if (!o || typeof o !== "object") return;
      if (algoOf(o.algo)) s[k].algo = o.algo;
      if (typeof o.code === "string") s[k].code = o.code;
      if (typeof o.draft === "string") s[k].draft = o.draft;
      sim.algos.forEach(function (a) {
        a.params.forEach(function (p) {
          var v = o.changed && o.changed[a.id] && o.changed[a.id][p.key];
          if (Number.isFinite(v)) (s[k].changed[a.id] = s[k].changed[a.id] || {})[p.key] = clamp(p.key === "N_d" ? Math.round(v) : v, p.min, p.max);
        });
      });
    });
    return s;
  }
  var saveTimer = 0;
  function saveNow() { clearTimeout(saveTimer); saveTimer = 0; try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* settings just won't be remembered */ } }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 200); }
  window.addEventListener("pagehide", function () { if (saveTimer) saveNow(); });

  var state = load(), pokes = [];
  var time = 0, playing = false, dirtyUntil = 0, dirty = true;
  // Per side: shown result, last good custom result, and what to tell the user about them.
  var run = { a: { result: null, good: null, stale: false, badCode: null }, b: { result: null, good: null, stale: false, badCode: null } };
  var current = null;   // {key, dist, duration, off} for the results on screen
  var ui = { a: {}, b: {} }, views = {}, chart = null, colors = { a: "#4a4a4a", b: "#0092ad" };

  // Only values the user moved are stored; the rest follow the weight.
  function paramsOf(side) {
    var id = state[side].algo; return Object.assign({}, sim.defaults(id, state.mass), state[side].changed[id]);
  }
  function duration() { return sceneOf(state.scene).duration; }
  function decimals(step) { var s = String(step); return s.indexOf(".") < 0 ? 0 : s.length - s.indexOf(".") - 1; }
  function show(v, step) { return String(+(+v).toFixed(Math.max(decimals(step), Math.abs(v) < 1 ? 4 : 2))); }

  var toastTimer = 0;
  function toast(text) { $("status").textContent = text; $("status").classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(function () { $("status").classList.remove("show"); }, 2600); }

  // Range + number box that agree with each other.
  function bindPair(range, num, get, set, step) {
    range.addEventListener("input", function () { set(+range.value); num.value = show(+range.value, step); });
    num.addEventListener("change", function () {
      var v = num.value.trim() === "" ? NaN : +num.value;
      if (Number.isFinite(v)) set(clamp(v, +range.min, +range.max));
      range.value = get(); num.value = show(get(), step);
    });
  }

  // Plain names for the common gains; everything else uses the simulator's own label.
  var PLAIN = { Kp: "Kp（拉回水平）", Ki: "Ki（纠正一直歪）", Kd: "Kd（刹住晃动）", kd: "kd（刹住晃动）", Kp_soft: "Kp（小角度拉回）", Kp_high: "Kp（大角度拉回）" };
  var MAIN = /^(limit|p|k[pid]|Kp_soft|Kp_high|q_roll|q_rate|rho)$/i;
  // ---------- per-side interface ----------
  function buildSide(side) {
    var U = ui[side], S = side.toUpperCase();
    U.select = el("select", { id: side + "-algo", "aria-label": S + " 船用哪个算法", onchange: function () { setAlgo(side, U.select.value); } });
    sim.algos.forEach(function (a) { U.select.append(el("option", { value: a.id, text: a.name })); });
    U.about = el("p", { class: "about", id: side + "-about" });
    U.params = el("div", { id: side + "-params" });
    U.reset = el("button", { type: "button", id: side + "-reset", text: "恢复默认参数", onclick: function () {
      delete state[side].changed[state[side].algo]; syncParams(side); changed();
    } });
    U.foot = el("div", { class: "panel-foot" }, U.reset);
    $(side + "-panel").append(el("div", { class: "panel-head" }, el("h2", { text: S + " 船" }), U.select), U.about, U.params, U.foot);

    U.view = el("div", { class: "view", id: side + "-view" });
    U.flag = el("p", { class: "boat-flag", id: side + "-flag", role: "status" }); U.flag.hidden = true;
    U.roll = el("span", { id: side + "-roll" }); U.lean = el("span"); U.left = el("span", { id: side + "-thrust-left" }); U.right = el("span", { id: side + "-thrust-right" });
    U.sum = el("b", { id: side + "-summary" });
    U.name = el("span", { id: side + "-name" });
    $(side + "-boat").append(U.view, el("figcaption", {}, el("strong", {}, S + " 船 ", U.name),
      el("span", { class: "read" }, "全程平均晃动 ", U.sum),
      // The canvas already shows these; this copy is for screen readers and tests.
      el("span", { class: "sr" }, "现在 ", U.roll, " ", U.lean, "，左侧电机 ", U.left, " µs，右侧电机 ", U.right, " µs")));
    U.view.append(U.flag);

    U.code = el("textarea", { id: side + "-code", spellcheck: "false", autocapitalize: "off", autocomplete: "off", "aria-label": S + " 船的算法代码", "aria-describedby": side + "-code-msg" });
    U.run = el("button", { type: "button", class: "primary", id: side + "-run", text: "运行", onclick: function () { runDraft(side); } });
    U.example = el("button", { type: "button", id: side + "-example", text: "换成示例", onclick: function () {
      U.code.focus(); U.code.select();
      // insertText keeps the browser's undo history.
      if (!document.execCommand("insertText", false, sim.customExample)) U.code.value = sim.customExample;
      U.code.setSelectionRange(0, 0); U.code.scrollTop = 0; onDraft(side); toast("已换成示例，按 ⌘Z 可以恢复原来的代码");
    } });
    U.msg = el("p", { class: "editor-msg", id: side + "-code-msg", role: "status" });
    var dl = el("dl");
    [["roll", "现在歪了多少度，右边低为正"], ["rate", "每秒歪多少度，往右倒为正"], ["dt", "两次计算隔多久，0.01 秒"], ["limit", "推力上限，µs"], ["s", "记忆，开始是空的，可以存东西"], ["p", "这条船的参数，例如 p.Kp"], ["return", "推力，正数把右倾推回水平"]]
      .forEach(function (r) { dl.append(el("dt", { text: r[0] }), el("dd", { text: r[1] })); });
    $(side + "-editor").append(
      el("div", { class: "editor-head" }, el("h2", { text: S + " 船：自己写算法" }), U.example, U.run), U.msg,
      el("div", { class: "editor-body" }, U.code, el("div", { class: "editor-side" }, dl,
        el("p", { class: "hint", text: "用 JavaScript 写，每 0.01 秒算一次。代码会自动保存在这台电脑上。⌘ 或 Ctrl 加回车运行；先按 Esc 再按 Tab 可以离开编辑框。" }))));
    var leave = false;
    U.code.addEventListener("input", function () { onDraft(side); });
    U.code.addEventListener("keydown", function (e) {
      if (e.isComposing) return;
      if (e.key === "Escape") { leave = true; return; }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); runDraft(side); }
      if (e.key === "Tab" && !e.shiftKey && !leave) { e.preventDefault(); document.execCommand("insertText", false, "  "); }
      if (e.key !== "Shift") leave = false;
    });
  }

  function paramRow(side, p) {
    if (PLAIN[p.key] && state[side].algo !== "custom") p = Object.assign({}, p, { label: PLAIN[p.key] });
    var id = side + "-param-" + p.key, range = el("input", { type: "range", id: id, min: p.min, max: p.max, step: p.step });
    var num = el("input", { type: "number", id: side + "-num-" + p.key, min: p.min, max: p.max, step: "any", "aria-label": p.label + (p.unit ? "，" + p.unit : "") });
    var help = el("p", { class: "hint", id: id + "-help", text: p.help || "" }); help.hidden = true;
    var label = el("label", { for: id, text: p.label + " " }, p.unit ? el("span", { class: "unit", text: p.unit }) : null);
    var btn = p.help ? el("button", { type: "button", class: "help-btn", text: "?", title: p.help, "aria-label": p.label + "是什么", "aria-expanded": "false", "aria-controls": id + "-help", onclick: function () {
      help.hidden = !help.hidden; btn.setAttribute("aria-expanded", String(!help.hidden));
    } }) : null;
    var row = el("div", { class: "param" }, el("div", { class: "param-row" }, label, btn, el("span", { class: "num" }, num)), range, help);
    bindPair(range, num, function () { return paramsOf(side)[p.key]; }, function (v) {
      if (p.key === "N_d") v = Math.round(v);        // a whole number of 10 ms steps
      var id = state[side].algo; (state[side].changed[id] = state[side].changed[id] || {})[p.key] = v;
      row.classList.add("changed"); ui[side].reset.disabled = false; changed();
    }, p.step);
    ui[side].rows.push({ p: p, row: row, range: range, num: num });
    return row;
  }

  function buildParams(side) {
    var U = ui[side], a = algoOf(state[side].algo);
    U.rows = []; U.params.textContent = ""; U.select.value = a.id;
    U.about.textContent = "";
    var outside = a.tag !== "固件" && a.id !== "off";
    U.about.append(el("span", { class: "tag", text: a.tag }), " ", outside ? el("span", { class: "tag warn-tag", text: "不在固件里" }) : "",
      " " + (a.desc || "").replace(/不在固件里[，。]/, ""));   // the badge already says it
    var main = a.params, more = [];
    if (a.params.length > 5) {      // keep the limit and the main gains in view
      main = a.params.filter(function (p) { return MAIN.test(p.key); });
      more = a.params.filter(function (p) { return main.indexOf(p) < 0; });
    }
    main.forEach(function (p) { U.params.append(paramRow(side, p)); });
    if (more.length) {
      var d = el("details", { id: side + "-more" }, el("summary", { text: "更多参数（" + more.length + " 个）" }));
      more.forEach(function (p) { d.append(paramRow(side, p)); }); U.params.append(d);
    }
    if (!a.params.length) U.params.append(el("p", { class: "hint", text: "电机不动，没有参数可以调。" }));
    U.foot.hidden = !a.params.length;
    syncParams(side); syncEditors(); syncNames();
  }
  function syncParams(side) {
    var v = paramsOf(side), ch = state[side].changed[state[side].algo] || {};
    ui[side].rows.forEach(function (r) {
      r.range.value = v[r.p.key]; r.num.value = show(v[r.p.key], r.p.step); r.row.classList.toggle("changed", r.p.key in ch);
    });
    ui[side].reset.disabled = !Object.keys(ch).length;
  }
  function syncNames() {
    SIDES.forEach(function (s) {
      var n = algoOf(state[s].algo).name; ui[s].name.textContent = n;
      $("score-head-" + s).textContent = s.toUpperCase() + " " + n;
    });
  }
  function syncEditors() {
    var open = SIDES.filter(function (s) { return state[s].algo === "custom"; });
    $("stage").dataset.editors = open.join("");
    SIDES.forEach(function (s) {
      $(s + "-editor").hidden = open.indexOf(s) < 0;
      if (ui[s].code.value !== state[s].draft) ui[s].code.value = state[s].draft;
    });
  }
  function setAlgo(side, id) { state[side].algo = id; buildParams(side); changed(); }

  function message(side, text, bad) { var m = ui[side].msg; m.textContent = text; m.classList.toggle("bad", !!bad); }
  function onDraft(side) {
    state[side].draft = ui[side].code.value; save();
    if (state[side].draft !== state[side].code) message(side, "代码改了，还没有运行。画面仍是上一次运行的代码。");
    else changed();
  }
  function runDraft(side) {
    state[side].code = state[side].draft = ui[side].code.value; run[side].badCode = null;
    message(side, "正在运行…"); changed(true);
  }

  // ---------- computing ----------
  function caseNow() {
    return { mass: state.mass, hull: state.mass > 45 ? state.hull : "mid", extraDelayMs: state.delay, scene: state.scene, seed: state.seed, strength: state.strength, pokes: pokes.slice() };
  }
  function config(c, dist, algo, params, code) {
    return { algo: algo, params: params, mass: c.mass, hull: c.hull, extraDelayMs: c.extraDelayMs, disturbance: dist, seed: c.seed, code: code, wrongWay: false };
  }
  var caseCache = [];  // newest first: shared disturbance and engine-off run per case
  function prepare(c) {
    var key = JSON.stringify(c), hit = caseCache.find(function (x) { return x.key === key; });
    if (hit) return hit;
    var dist = sim.disturbance({ scene: c.scene, seed: c.seed, strength: c.strength, pokes: c.pokes, mass: c.mass });
    hit = { key: key, c: c, dist: dist, duration: dist.length * sim.DT, off: sim.simulate(config(c, dist, "off", {}, "")) };
    caseCache.unshift(hit); caseCache.length = Math.min(caseCache.length, 6);
    return hit;
  }

  var timer = 0, ticket = 0, jobs = [];
  function changed(now) { save(); clearTimeout(timer); timer = setTimeout(recompute, now ? 0 : 60); }

  function recompute() {
    var my = ++ticket, K = prepare(caseNow());
    jobs.forEach(function (j) { j.cancel(); }); jobs = [];
    // Slow user code must not hold up the other boat: after 250 ms show what is ready.
    var busy = setTimeout(function () {
      if (my !== ticket) return;
      current = K;
      SIDES.forEach(function (s, i) { if (state[s].algo === "custom") waiting(s, K); else settle(s, work[i], K); });
      time = Math.min(time, K.duration); publish();
    }, 250);
    var work = SIDES.map(function (s) {
      var S = state[s], cfg = config(K.c, K.dist, S.algo, paramsOf(s), S.code);
      if (S.algo !== "custom") { try { return { result: sim.simulate(cfg) }; } catch (e) { return { error: "计算出错：" + e.message }; } }
      // Code that hung once is not retried on every slider move, only when the user presses 运行.
      if (run[s].badCode === S.code) return { error: run[s].badText, custom: true, code: S.code };
      var job = AWAVA.runCustom(cfg, TIMEOUT); jobs.push(job);
      return job.then(function (r) { return { result: r, error: r.error, custom: true, code: S.code }; },
        function (e) {
          if (e.kind === "timeout" && my === ticket) { run[s].badCode = S.code; run[s].badText = e.message; }
          return { error: e.message, custom: true, code: S.code };
        });
    });
    Promise.all(work).then(function (out) {
      clearTimeout(busy);
      if (my !== ticket) return;
      jobs = []; current = K;
      out.forEach(function (o, i) { settle(SIDES[i], o, K); });
      time = Math.min(time, K.duration); publish();
    });
  }

  // Same length as the new case, holding the last value, so an outdated run can still be drawn.
  function stretch(r, n) {
    if (r.n === n) return r;
    var o = Object.assign({}, r, { n: n });
    ["roll", "rate", "push", "pushL", "pushR"].forEach(function (k) { var x = new Float64Array(n); x.set(r[k].subarray(0, n)); if (r.n < n) x.fill(r[k][r.n - 1], r.n); o[k] = x; });
    return o;
  }
  function waiting(side, K) {
    var R = run[side]; R.stale = true; R.noScore = !R.good; R.result = R.good ? stretch(R.good, K.dist.length) : K.off;
    flag(side, R.good ? "正在计算…先显示上一次的结果" : "正在计算…先显示不开电机的样子");
  }
  function settle(side, o, K) {
    var R = run[side], text = "";
    R.stale = false; R.noScore = false;
    if (!o.error) {
      R.result = o.result; if (o.custom) R.good = o.result;
    } else {
      R.stale = true;
      if (o.custom && R.good) { R.result = stretch(R.good, K.dist.length); text = "这是上一次成功的结果，已过期"; }
      else if (o.result) { R.result = o.result; R.noScore = true; text = "代码出错，出错后电机已停"; }
      else { R.result = K.off; R.noScore = true; text = "没有算出结果，先显示不开电机的样子"; }
    }
    flag(side, text);
    if (!o.custom) return;
    if (o.error) message(side, o.error, true);
    else if (state[side].draft !== o.code) message(side, "代码改了，还没有运行。画面仍是上一次运行的代码。");
    else message(side, "运行成功。");
  }
  function flag(side, text) { ui[side].flag.textContent = text; ui[side].flag.hidden = !text; }

  function publish() {
    syncTime(); renderScores();
    chart.setData({ pokes: current.c.pokes, A: run.a.result, B: run.b.result, disturbance: current.dist, duration: current.duration, labelA: "A " + algoOf(state.a.algo).name, labelB: "B " + algoOf(state.b.algo).name });
    chart.setTime(time); redraw();
    if (!$("rank-pane").hidden) scheduleRank();
  }

  // ---------- scores ----------
  function fixed(v, d, unit) { return Number.isFinite(v) ? v.toFixed(d) + unit : "没有数值"; }
  // While the scene keeps pushing there is nothing to settle to.
  function noSettle() { return /^(moving|waves)$/.test(current.c.scene) || !(current.off.metrics.peak > 0.02); }
  function settleText(m) { return m.tipped ? "翻船" : noSettle() ? "不适用" : m.settle == null ? "一直没稳住" : m.settle.toFixed(1) + " 秒"; }
  function gainText(m, off) {
    if (!(off.rms > 0.02)) return "没有晃动可比";
    var g = Math.round((1 - m.rms / off.rms) * 100);
    return g > 0 ? "少晃 " + g + "%" : g < 0 ? "多晃 " + -g + "%" : "一样";
  }
  function renderScores() {
    var A = run.a, B = run.b, a = A.result.metrics, b = B.result.metrics, off = current.off.metrics, fair = !A.stale && !B.stale;
    function better(x, y, d) {     // compared as displayed, so equal-looking numbers never get a winner
      if (!fair || !Number.isFinite(x) || !Number.isFinite(y)) return "";
      var p = +x.toFixed(d), q = +y.toFixed(d); return p < q ? "a" : q < p ? "b" : "";
    }
    function row(name, text, win, word) {
      SIDES.forEach(function (s) {
        var td = $(s + "-" + name), R = run[s]; td.textContent = R.noScore ? "—" : text(R.result.metrics, s);
        td.className = R.stale ? "old" : win === s ? "best" : "";
        if (win === s) td.append(el("span", { class: "best-mark", text: word }));
      });
    }
    SIDES.forEach(function (s) { var R = run[s], m = R.result.metrics; ui[s].sum.textContent = R.noScore ? "—" : m.tipped ? "翻船" : fixed(m.rms, 2, "°"); });
    var tip = a.tipped !== b.tipped ? (a.tipped ? "b" : "a") : "", sa = a.settle == null || a.tipped ? 1e9 : a.settle, sb = b.settle == null || b.tipped ? 1e9 : b.settle;
    row("rms", function (m) { return m.tipped ? "翻船" : fixed(m.rms, 2, "°"); }, fair && tip || (a.tipped ? "" : better(a.rms, b.rms, 2)), "更稳");
    row("gain", function (m, s) { return run[s].stale ? "—" : state[s].algo === "off" ? "基准" : m.tipped ? "翻船" : gainText(m, off); }, "", "");
    row("peak", function (m) { return m.tipped ? "超过 30°" : fixed(m.peak, 1, "°"); }, fair && tip || (a.tipped ? "" : better(a.peak, b.peak, 1)), "更小");
    row("settle", settleText, noSettle() ? "" : better(sa, sb, 1), "更快");
    // An engine that is off always uses least, so that is not a win.
    row("side", function (m) { var v = Math.round(m.sideN); return v ? "约 " + Math.abs(v) + " N 向" + (v > 0 ? "右" : "左") : "几乎没有"; }, "", "");
    row("push", function (m) { return fixed(m.meanPush, 0, " µs"); }, state.a.algo === "off" || state.b.algo === "off" || tip ? "" : better(a.meanPush, b.meanPush, 0), "更省");
    $("score-note").textContent = fair ? "两条船受到的外力完全一样。" : "有一边的结果已过期或出错，暂时不比较。";
  }

  // ---------- views and playback ----------
  function readColors() { var cs = getComputedStyle(document.documentElement); colors.a = cs.getPropertyValue("--a").trim(); colors.b = cs.getPropertyValue("--b").trim(); }
  function makeViews() {
    SIDES.forEach(function (s) {
      if (views[s]) { try { views[s].destroy(); } catch (e) { console.warn(e); } views[s].canvas.remove(); }
      // A canvas can never change context type, so each view gets a new one.
      var canvas = el("canvas", { "aria-label": s.toUpperCase() + " 船的动画", role: "img" });
      ui[s].view.prepend(canvas);
      var v = state.view === "3d" ? AWAVA.createView3D(canvas) : AWAVA.createView2D(canvas);
      views[s] = { canvas: canvas, resize: v.resize.bind(v), draw: v.draw.bind(v), destroy: v.destroy.bind(v) };
      views[s].resize();
      ["pointerdown", "pointermove", "pointerup", "wheel", "dblclick", "keydown"].forEach(function (t) { canvas.addEventListener(t, function (e) { if (t !== "pointermove" || e.buttons) redraw(700); }, { passive: true }); });
    });
    $("view-2d").setAttribute("aria-pressed", String(state.view === "2d")); $("view-3d").setAttribute("aria-pressed", String(state.view === "3d"));
    redraw(300);
  }
  var frame = 0, last = 0, readAt = 0;
  function redraw(ms) { dirty = true; if (ms) dirtyUntil = Math.max(dirtyUntil, performance.now() + ms); if (!frame) { last = 0; frame = requestAnimationFrame(tick); } }

  // The only animation loop. It stops itself when nothing moves.
  function tick(now) {
    frame = 0;
    var dt = last ? Math.min((now - last) / 1000, 0.1) : 0; last = now;
    if (playing && current) {
      time += dt * state.speed;
      if (time >= current.duration) { time = current.duration; setPlaying(false); }
      dirty = true;
    }
    if (dirty && current) { drawAll(now); dirty = false; }
    if (playing || now < dirtyUntil) { if (now < dirtyUntil) dirty = true; if (!frame) frame = requestAnimationFrame(tick); }
  }
  function drawAll(now) {
    var text = !playing || now - readAt > 90; if (text) readAt = now;
    SIDES.forEach(function (s) {
      var r = run[s].result, x = clamp(time / r.dt, 0, r.n - 1), i = Math.floor(x), j = Math.min(i + 1, r.n - 1), f = x - i;
      var at = function (arr) { return arr[i] + (arr[j] - arr[i]) * f; };
      var tipped = r.tippedAt >= 0 && i >= r.tippedAt, roll = at(r.roll), L = at(r.pushL), R = at(r.pushR), off = state[s].algo === "off";
      views[s].draw({ roll: roll, push: at(r.push), pushL: L, pushR: R, limit: off ? 150 : paramsOf(s).limit || 150, off: off, tipped: tipped, mass: current.c.mass,
        waveLevel: current.c.scene === "waves" ? clamp(0.3 + 0.4 * current.c.strength, 0, 1) : 0.1, time: time, color: colors[s] });
      if (!text) return;
      var U = ui[s], shown = Math.abs(roll).toFixed(1);
      U.roll.textContent = shown + "°"; U.lean.textContent = tipped ? "翻船了" : shown === "0.0" ? "水平" : roll > 0 ? "向右歪" : "向左歪";
      U.left.textContent = Math.round(L); U.right.textContent = Math.round(R);
    });
    chart.setTime(time); if (text) syncTime();
  }
  function syncTime() {
    var d = current ? current.duration : duration(), seek = $("seek"); seek.max = d; seek.value = time;
    seek.setAttribute("aria-valuetext", time.toFixed(1) + " 秒"); $("time-label").textContent = time.toFixed(1) + " / " + d.toFixed(1) + " 秒";
  }
  function setPlaying(on) {
    if (on && current && time >= current.duration - 0.005) time = 0;
    playing = on; $("play").textContent = on ? "暂停" : "播放"; if (on) redraw(); else dirty = true;
  }
  function seekTo(t) { time = clamp(t, 0, current ? current.duration : duration()); syncTime(); redraw(); }
  function poke(size) {
    if (time > duration() - 0.2) { toast("已经到结尾了，请先从头播放再推"); return; }
    pokes.push({ t: Math.round(time * 100) / 100, size: size }); syncPokes(); changed(true);
    toast("第 " + time.toFixed(1) + " 秒把两条船往" + (size < 0 ? "左" : "右") + "推了一下" + (playing ? "" : "，点播放看效果"));
  }
  function syncPokes() {   // a shorter scene can end before a push happens
    var live = pokes.filter(function (p) { return p.t < duration() - 0.02; }).length, late = pokes.length - live;
    $("clear-pokes").disabled = !pokes.length;
    $("clear-pokes").textContent = "清除推力" + (pokes.length ? "（" + live + (late ? "，另 " + late + " 次超出时长" : "") + "）" : "");
  }

  // ---------- ranking ----------
  var LATE = [50, 100];   // ms: extra scores, show which laws depend on the delay being right
  var rankTicket = 0, rankKey = null, rankTimer = 0;
  function scheduleRank() { clearTimeout(rankTimer); if (rankKey === current.key) { markRank(); return; } rankTimer = setTimeout(runRank, 250); }
  function runRank() {
    if (!current) return;
    var K = current, my = ++rankTicket, list = sim.algos.filter(function (a) { return a.id !== "custom"; }), rows = [], i = 0;
    rankKey = K.key; $("rank-progress").classList.remove("done"); $("rank-progress").value = 0;
    (function next() {
      if (my !== rankTicket) return;
      if (i < list.length) {
        var a = list[i++]; $("rank-status").textContent = "正在计算第 " + i + " 个，共 " + list.length + " 个…";
        try {
          var base = config(K.c, K.dist, a.id, sim.defaults(a.id, K.c.mass), "");
          rows.push({ a: a, m: a.id === "off" ? K.off.metrics : sim.simulate(base).metrics, late: LATE.map(function (ms) { return a.id === "off" ? K.off.metrics : sim.simulate(Object.assign({}, base, { extraDelayMs: (base.extraDelayMs || 0) + ms })).metrics; }) });
        }
        catch (e) { rows.push({ a: a, m: null }); }
        $("rank-progress").value = i / list.length; setTimeout(next, 0); return;   // give the page a turn between runs
      }
      var score = function (r) { return !r.m ? 1e9 : (r.m.tipped ? 1e6 : 0) + r.m.rms; };
      rows.sort(function (x, y) { return score(x) - score(y); }); showRank(rows, K);
    })();
  }
  function showRank(rows, K) {
    $("rank-progress").classList.add("done");
    $("rank-status").textContent = "条件：" + K.c.mass + " kg，" + sceneOf(K.c.scene).name + "，都用默认参数。平均晃动小的排前面。改条件会自动重排。";
    var body = $("rank-body"); body.textContent = "";
    rows.forEach(function (r, i) {
      var m = r.m, tr = el("tr", { "data-algo": r.a.id });
      var td = function (t) { tr.append(el("td", { text: t })); };
      td(i + 1); tr.append(el("td", {}, r.a.name, el("span", { class: "tag", text: r.a.tag })));
      if (!m) { td("计算出错"); for (var j = 0; j < 5; j++) td("—"); }
      else {
        [m].concat(r.late).forEach(function (q) {     // compared as displayed
          var bad = q.tipped || (r.a.id !== "off" && +q.rms.toFixed(2) > +K.off.metrics.rms.toFixed(2));
          tr.append(el("td", bad ? { class: "bad" } : {}, q.tipped ? "翻船" : q.rms.toFixed(2) + "°" + (bad ? " 比不开更晃" : "")));
        });
        td(m.tipped ? "超过 30°" : m.peak.toFixed(1) + "°"); td(settleText(m)); td(m.meanPush.toFixed(0) + " µs"); }
      var cell = el("td");
      SIDES.forEach(function (s) {
        cell.append(el("button", { type: "button", id: "rank-" + r.a.id + "-" + s, "data-load": s, "aria-label": "把 " + r.a.name + " 放到 " + s.toUpperCase() + " 船（默认参数）", text: s.toUpperCase(), onclick: function () {
          delete state[s].changed[r.a.id]; setAlgo(s, r.a.id); markRank(); toast(s.toUpperCase() + " 船换成了 " + r.a.name + "，用默认参数");
        } }));
      });
      tr.append(cell); body.append(tr);
    });
    markRank();
  }
  function markRank() {
    $("rank-body").querySelectorAll("button").forEach(function (b) {
      var on = state[b.dataset.load].algo === b.closest("tr").dataset.algo; b.setAttribute("aria-pressed", String(on)); b.classList.toggle("on", on);
    });
  }
  function showTab(rank) {
    $("rank-pane").hidden = !rank; $("chart-pane").hidden = rank;
    [["rank", rank], ["tab-chart", !rank]].forEach(function (t) { $(t[0]).setAttribute("aria-selected", String(t[1])); $(t[0]).tabIndex = t[1] ? 0 : -1; });
    if (rank) { if (current) scheduleRank(); } else { chart.resize(); chart.setTime(time); }
  }

  // ---------- shared controls ----------
  function syncShared() {
    [["mass", 1], ["delay", 1], ["strength", 0.1]].forEach(function (k) { $(k[0]).value = state[k[0]]; $(k[0] + "-num").value = show(state[k[0]], k[1]); });
    $("seed").value = state.seed; $("scene").value = state.scene; $("speed").value = String(state.speed);
    $("scene-hint").textContent = sceneOf(state.scene).desc || ""; syncMass();
  }
  function syncMass() {
    var q = sim.boat(state.mass, state.hull), out = q.extrapolated;
    $("hull").value = state.hull; $("hull").disabled = state.mass <= 45;
    $("hull-hint").textContent = state.mass <= 45 ? "45 kg 以上才需要选" : "估算：自然摇晃约每秒 " + q.fn.toFixed(2) + " 次";
    $("mass-hint").textContent = q.overload ? "超载：这条船载 7 kg 设备后约剩 103 kg" : out ? "外推，不是实测" : state.mass > 0 && state.mass < 40 ? "由空船和 45 kg 的实测推算" : "这个重量附近有实测";
    $("mass-hint").classList.toggle("warn", out);
  }
  function isDark() { return state.theme === "auto" ? darkQuery.matches : state.theme === "dark"; }
  function applyTheme() {
    if (state.theme === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = state.theme;
    $("theme-toggle").textContent = isDark() ? "浅色" : "深色"; $("theme-toggle").setAttribute("aria-label", isDark() ? "换成浅色外观" : "换成深色外观");
    readColors(); if (chart) { resizeAll(); }
  }
  function resizeAll() { SIDES.forEach(function (s) { if (views[s]) views[s].resize(); }); if (!$("chart-pane").hidden) { chart.resize(); chart.setTime(time); } redraw(); }

  function wire() {
    sim.scenes.forEach(function (s) { $("scene").append(el("option", { value: s.id, text: s.name })); });
    bindPair($("mass"), $("mass-num"), function () { return state.mass; }, function (v) { state.mass = v; syncMass(); SIDES.forEach(syncParams); changed(); }, 1);
    bindPair($("delay"), $("delay-num"), function () { return state.delay; }, function (v) { state.delay = v; changed(); }, 1);
    bindPair($("strength"), $("strength-num"), function () { return state.strength; }, function (v) { state.strength = v; changed(); }, 0.1);
    $("scene").onchange = function () { state.scene = this.value; time = Math.min(time, duration()); $("scene-hint").textContent = sceneOf(state.scene).desc || ""; syncPokes(); changed(); };
    $("hull").onchange = function () { state.hull = this.value; syncMass(); changed(); };
    $("seed").onchange = function () { if (this.value.trim() !== "" && Number.isFinite(+this.value)) state.seed = clamp(Math.round(+this.value), 0, 19); this.value = state.seed; changed(); };
    $("seed-next").onclick = function () { state.seed = (state.seed + 1) % 20; $("seed").value = state.seed; changed(); };
    $("speed").onchange = function () { state.speed = +this.value; save(); };
    $("play").onclick = function () { setPlaying(!playing); redraw(); };
    $("restart").onclick = function () { seekTo(0); setPlaying(true); };
    $("seek").oninput = function () { seekTo(+this.value); };
    $("push-left").onclick = function () { poke(-1); }; $("push-right").onclick = function () { poke(1); };
    $("clear-pokes").onclick = function () { pokes = []; syncPokes(); changed(true); };
    $("swap").onclick = function () {
      var s = state.a, r = run.a; state.a = state.b; state.b = s; run.a = run.b; run.b = r;
      SIDES.forEach(buildParams); changed(true);
    };
    ["2d", "3d"].forEach(function (v) { $("view-" + v).onclick = function () { if (state.view === v) return; state.view = v; save(); makeViews(); }; });
    $("view-3d").disabled = !AWAVA.createView3D;
    $("tab-chart").onclick = function () { showTab(false); }; $("rank").onclick = function () { showTab(true); };
    document.querySelector(".tabs").addEventListener("keydown", function (e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      var rank = $("rank-pane").hidden; showTab(rank); $(rank ? "rank" : "tab-chart").focus();
    });
    $("theme-toggle").onclick = function () { state.theme = isDark() ? "light" : "dark"; applyTheme(); save(); };
    darkQuery.addEventListener("change", applyTheme);
    var armed = 0, R = $("reset-all");
    function disarm() { clearTimeout(armed); armed = 0; R.textContent = "全部重置"; R.classList.remove("confirm"); }
    R.onclick = function () {
      if (!armed) { R.textContent = "再点一次，清除设置和代码"; R.classList.add("confirm"); armed = setTimeout(disarm, 4000); return; }
      disarm(); try { localStorage.removeItem(KEY); } catch (e) { /* nothing stored */ }
      var view = state.view; state = freshState(); pokes = []; time = 0; SIDES.forEach(function (s) { run[s].good = run[s].badCode = null; });
      syncShared(); syncPokes(); SIDES.forEach(buildParams); applyTheme(); if (view !== state.view) makeViews(); showTab(false); changed(true); toast("已全部恢复成默认");
    };
    document.addEventListener("keydown", function (e) {   // space = play or pause, unless a control needs it
      if (e.key === " " && !e.target.closest("button, input, select, textarea, summary, canvas")) { e.preventDefault(); $("play").click(); }
    });
  }

  readColors(); SIDES.forEach(buildSide); wire(); syncShared(); syncPokes();
  chart = AWAVA.createChart($("chart"), { onSeek: seekTo });
  SIDES.forEach(buildParams); makeViews(); applyTheme(); recompute();
  var ro = new ResizeObserver(function () { resizeAll(); });
  [ui.a.view, ui.b.view, $("chart-pane")].forEach(function (n) { ro.observe(n); });
  window.addEventListener("resize", resizeAll);   // also covers a device pixel ratio change
  if (!reduced.matches) setPlaying(true);

  // Read-only window for tests.
  AWAVA.app = { snapshot: function () {
    return { state: JSON.parse(JSON.stringify(state)), pokes: pokes.slice(), time: time, playing: playing, animating: !!frame, caseKey: current && current.key,
      stale: { a: run.a.stale, b: run.b.stale }, metrics: current && { a: run.a.result.metrics, b: run.b.result.metrics, off: current.off.metrics } };
  }, results: function () { return current && { a: run.a.result, b: run.b.result, off: current.off, disturbance: current.dist }; } };
})();
