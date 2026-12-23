// The "模拟原理" page. Text and formulas follow sim.js; every number in the tables is read from the running simulator.
// Formulas are MathML, which browsers draw themselves: no library, works offline.
(function () {
  "use strict";
  var AW = window.AWAVA = window.AWAVA || {};
  var OPS = "= + − · × / ( ) [ ] | ≈ ≤ ≥ < > , ← ∫ ∑ → ⌊ ⌋".split(" "), NAMES = ["sin", "cos", "clamp", "round", "s", "RMS"];
  function sym(t) { return t === "~" ? '<mspace width="0.17em"></mspace>' : /^[\d.]+$/.test(t) ? "<mn>" + t + "</mn>" : OPS.indexOf(t) >= 0 ? "<mo" + ("()[]|".indexOf(t) >= 0 ? ' stretchy="false"' : "") + ">" + t.replace("<", "&lt;").replace(">", "&gt;") + "</mo>" : NAMES.indexOf(t) >= 0 ? '<mi mathvariant="normal">' + t + "</mi>" : /[\u4e00-\u9fff]/.test(t) ? "<mtext>" + t + "</mtext>" : "<mi>" + t + "</mi>"; }
  // One token: x, x_sub, x^2, x_sub^2, and ' or '' for time derivatives.
  function token(t) {
    var m = /^([^_^']+)('{0,2})(?:_([^^]+))?(?:\^(.+))?$/.exec(t); if (!m) return sym(t);
    var b = sym(m[1]); if (m[2]) b = '<mover accent="true">' + b + "<mo>" + (m[2].length === 2 ? "¨" : "˙") + "</mo></mover>";
    var lo = m[3] && (/^[a-z]$/.test(m[3]) ? "<mi>" + m[3] + "</mi>" : "<mtext>" + m[3] + "</mtext>"), hi = m[4] && sym(m[4]);
    return lo && hi ? "<msubsup>" + b + lo + hi + "</msubsup>" : lo ? "<msub>" + b + lo + "</msub>" : hi ? "<msup>" + b + hi + "</msup>" : b;
  }
  function row() { return "<mrow>" + [].map.call(arguments, function (a) { return a.charAt(0) === "<" && a.length > 1 ? a : a.split(" ").filter(Boolean).map(token).join(""); }).join("") + "</mrow>"; }
  function frac(a, b) { return "<mfrac>" + row(a) + row(b) + "</mfrac>"; }
  function root() { return "<msqrt>" + row.apply(null, arguments) + "</msqrt>"; }
  function brace(x, label) { return "<munder><munder>" + row(x) + '<mo stretchy="true">⏟</mo></munder><mtext class="why">' + label + "</mtext></munder>"; }
  function sum(lo, hi) { return "<munderover><mo>∑</mo>" + row(lo) + row(hi) + "</munderover>"; }
  function math(x, block) { return "<math" + (block ? ' display="block"' : "") + ">" + x + "</math>"; }
  function eq() { return '<div class="eq" tabindex="0">' + math(row.apply(null, arguments), true) + "</div>"; }
  function $m(t) { return math(row(t)); }
  function n(v, d) { return Number(v).toFixed(d).replace(/^-/, "−"); }
  function table(head, rows, cls) {
    return '<div class="scroll"><table class="' + (cls || "") + '"><thead><tr>' + head.map(function (h) { return '<th scope="col">' + h + "</th>"; }).join("") + "</tr></thead><tbody>" +
      rows.map(function (r) { return "<tr>" + r.map(function (c, i) { return i ? "<td>" + c + "</td>" : '<th scope="row">' + c + "</th>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
  }

  function boatTable(sim) {
    var list = [sim.boat(0), sim.boat(45), sim.boat(75, "mid", "seated"), sim.boat(75, "mid", "standing")];
    function line(name, f) { return [name].concat(list.map(f)); }
    return table(["", "空船", "45 kg 配重", "75 kg 坐", "75 kg 站"], [
      line("回正 " + $m("K") + "<small>1/s²</small>", function (b) { return n(b.K, 1); }),
      line("阻尼 " + $m("c") + "<small>1/s</small>", function (b) { return n(b.c, 1); }),
      line("右侧推力效果 " + $m("b_R") + "<small>°/s² 每 µs</small>", function (b) { return n(b.b18, 2); }),
      line("左侧推力效果 " + $m("b_L") + "<small>°/s² 每 µs</small>", function (b) { return n(b.b19, 2); }),
      line("推力延迟 " + $m("L") + "<small>ms</small>", function (b) { return n(b.delay * 1000, 0); }),
      line("电机滞后 " + $m("τ") + "<small>ms</small>", function (b) { return n(b.tau * 1000, 0); }),
      line("自己晃的快慢 " + $m("f_n") + "<small>每秒几次</small>", function (b) { return n(b.fn, 2); })
    ], "numbers");
  }
  function rangeTable(R) {
    if (!R || !R.low || !R.high) return "";
    function r(p, k, d, s) { return n(R[p][k] * (s || 1), d) + "<small>" + n(R.low[p][k] * (s || 1), d) + " 到 " + n(R.high[p][k] * (s || 1), d) + "</small>"; }
    return table(["75 kg，取值和合理范围", "坐", "站"], [["K", 0], ["c", 1], ["bR", 2, 1, "b_R"], ["bL", 2, 1, "b_L"], ["delay", 0, 1000, "L"]].map(function (k) {
      return [$m(k[3] || k[0]) + (k[0] === "delay" ? "（ms）" : ""), r("seated", k[0], k[1], k[2]), r("standing", k[0], k[1], k[2])]; }), "numbers");
  }
  function kpTable(sim) {
    if (!sim.damping) return "";
    return table(["外环 Kp（Kd 都是 9）", "加上的阻尼<small>每秒晃 1 次时</small>", "推力还能再慢"], [1, 5, 10, 15, 19].map(function (kp) {
      var q = sim.damping({ algo: "cascade", params: { Kp: kp, Ki: 1, Kd: 9 }, mass: 75, posture: "seated" }), v = q ? q.ceff[5].value : 0;
      return [String(kp), '<span class="' + (v < 0 ? "warn-text" : "") + '">' + (v > 0 ? "+" : "") + n(v, 1) + "</span>", q ? n(q.marginMs, 0) + " ms" : "不适用"]; }), "numbers");
  }

  function sections(sim, D) {
    var T45 = D && D.T45 ? n(D.T45, 1) : "95.4";
    return [
    ["what", "它在模拟什么", 
      "<p>只模拟一件事：<b>船向左右两侧倾斜</b>（横摇）。船被看成一个会自己回正、在水里慢慢停下来的摆。人和水给它外力，电机按算法往回推。</p>" +
      "<p>两条船受到完全相同的外力，所以结果的差别只来自算法和参数。</p>" +
      "<p>方向约定：" + $m("θ") + " 是倾斜角，右舷低为正；" + $m("u") + " 是推力指令，正数由右侧电机推，把右倾的船推回来。</p>"],
    ["loop", "每 10 毫秒做一遍",
      '<ol class="steps">' +
      "<li><b>读传感器</b>把真实的角度和角速度加上噪声，再按传感器的精度取整。</li>" +
      "<li><b>算推力</b>把读数交给算法，得到指令 " + $m("u") + "，单位是 µs（电机控制信号偏离中位多少）。</li>" +
      "<li><b>限制推力</b>不超过上限；选“平滑输出”时还会限制变化速度。</li>" +
      "<li><b>等推力到达</b>指令要过几十毫秒才变成水里的推力。</li>" +
      "<li><b>让船动</b>用下面的方程算出 10 毫秒后的角度，回到第 1 步。</li></ol>"],
    ["boat", "船的方程",
      "<p>整个模拟的核心是这一条。左边是船转动的加速度：</p>" +
      eq("θ'' = −", brace("K θ", "水把船扶正"), "−", brace("c θ'", "水的阻尼"), "−", brace("T", "电机推力"), "+", brace("d", "人和浪")) +
      "<p>每一项都已经除以船的转动惯量，所以单位都是 °/s²，不需要单独知道惯量是多少。不开电机、没有外力时，船自己晃的快慢由 " + $m("K") + " 决定：</p>" +
      eq("f_n =", frac("<mn>1</mn>", "2 π"), root("K")) +
      "<p>下面是模拟器现在用的数值：</p>" + boatTable(sim) +
      "<p>空船和配重船还有一项很小的水阻 " + $m("− q | θ' | θ'") + "，晃得越快阻力越大。人站着时 " + $m("K") + " 变大，是因为它包含了人用脚踝撑住船的作用，<b>不代表站着更稳</b>。</p>"],
    ["thrust", "电机推力",
      "<p>指令发出后先等 " + $m("L") + "，再经过一个很短的平滑过程 " + $m("τ") + "，才成为真正的推力 " + $m("T") + "：</p>" +
      eq("τ T' = b u ( t − L ) − T") +
      "<p>" + $m("u > 0") + " 时用右侧的 " + $m("b_R") + "，" + $m("u < 0") + " 时用左侧的 " + $m("b_L") + "。水试里左侧推力偏弱，所以两边分开算。页面上的“推力再慢多少”就是加在 " + $m("L") + " 上。</p>" +
      "<p>75 kg 时推力和指令成正比。空船和 45 kg 的数据显示小推力略强一点，用指数 " + $m("p") + "（约 0.93 到 0.97）修正：</p>" +
      eq("T = 100 b ( u / 100 )^p")],
    ["sensor", "传感器",
      "<p>算法看不到真实的角度，只能看到带噪声的读数。角度噪声约 0.03°，角速度噪声约 0.08°/s，都按 1/16 取整，和船上的传感器一样：</p>" +
      eq("θ_读数 =", frac("<mn>1</mn>", "<mn>16</mn>"), "round [ 16 ( θ + 0.03 ε ) ]") +
      "<p>" + $m("ε") + " 是随机数。水试记录显示角速度比角度晚一拍，所以 75 kg 时算法拿到的是 10 毫秒前的角速度。</p>"],
    ["law", "控制算法",
      "<p>固件里的算法是把原来的 C 代码逐行翻译过来的，并用相同输入核对过结果。以水试用得最多的<b>串级 PI</b>（双环）为例，" + $m("ω") + " 是角速度读数：</p>" +
      eq("e = ω + K_p θ") + eq("I ← clamp ( I + K_i e Δt )") + eq("u = clamp ( K_d e + I )") +
      "<p>外环按倾斜角定出想要的转速 " + $m("− K_p θ") + "，内环把实际转速推到这个值。" + $m("clamp") + " 表示不超过上限。</p>" +
      "<p><b>直接输出</b>：算多少就推多少，只限制最大值，和水试的 r13 固件一样。<b>平滑输出</b>：推力每 10 毫秒最多增加 5 µs，换方向时先回到零。</p>" +
      "<p><b>带延迟预测的串级</b>会先用一个固定的船模型，推算推力到达那一刻的角度，再代入同样的公式。它不知道页面上的船被改过，所以延迟或姿势变化时会变差，和真船一样。</p>"],
    ["damping", "为什么 Kp 太高会没有阻尼感",
      "<p>假设船小幅摇晃，每秒 " + $m("f") + " 次，记 " + $m("Ω = 2 π f") + "。把延迟 " + $m("L") + " 代进串级 PI，电机给船加上的阻尼约为：</p>" +
      eq("c_电机 ≈ b K_d", "( cos ~ Ω L − K_p", frac("sin ~ Ω L", "<mi>Ω</mi>"), ")", "≈ b K_d ( 1 − K_p L )") +
      "<p>" + $m("K_p") + " 越大，括号里越小。到了零，电机就只剩“硬”，没有阻尼；变成负数，就是<b>越帮越抖</b>。这里的 " + $m("L") + " 是从读数到推力的全部延迟。</p>" +
      kpTable(sim) +
      "<p>表格和页面上的阻尼曲线用的是更完整的算法，包含电机滞后、10 毫秒一拍和角速度晚一拍。“推力还能再慢”是逐步增加延迟，直到小晃动不再停下来的那个值。</p>"],
    ["force", "人和浪的外力",
      "<p><b>假设的场景</b>由公式生成，大小是定的，不是测的。基准 " + $m("d_0") + " = " + T45 + " °/s²，相当于让 45 kg 的船静止时歪 2.5°。换重量时再除以那条船的相对惯量。</p>" +
      table(["场景", "外力"], [
        ["被推一下", "第 1 秒起，" + $m("3 d_0") + " 持续 0.15 秒"],
        ["侧身不动", "用 0.6 秒平滑升到 " + $m("d_0") + "，然后保持"],
        ["人一直乱动", "每次用 0.3 到 1.5 秒移到一个随机位置（" + $m("− d_0") + " 到 " + $m("d_0") + "），停 0.5 到 3 秒再动"],
        ["连续小浪", "24 个正弦波相加，每秒 0.5 到 1.5 次"]], "plain") +
      "<p>平滑移动用的是 " + $m("s ( x ) = x^2 ( 3 − 2 x )") + "，小浪是：</p>" +
      eq("d = 0.25 d_0", root(frac("<mn>2</mn>", "<mn>24</mn>")), sum("i = 1", "<mn>24</mn>"), "sin ( 2 π f_i t + φ_i )") +
      "<p><b>实测的场景</b>来自 75 kg 载人水试。把记录下来的动作和推力代回船的方程，反推出当时的外力，再滤掉每秒 5 次以上的部分：</p>" +
      eq("d = θ'' + c θ' + K θ + T") +
      "<p>换算法时外力不会跟着变，但真人会随着船的晃动改变动作。这是重放和真实情况最大的差别。</p>"],
    ["solve", "怎么一步步算",
      "<p>每 10 毫秒分成 5 小步，每步 " + $m("h") + " = 2 毫秒。先更新角速度，再用新的角速度更新角度：</p>" +
      eq("ω ← ω + h ( − K θ − c ω − T + d )") + eq("θ ← θ + h ω") +
      "<p>倾斜超过 30° 就算翻船，停止计算。相同的设置和随机编号，每次结果都完全一样。</p>"],
    ["fit", "数值从哪里来",
      "<p><b>空船和 45 kg</b>：来自脉冲测试。让一侧电机推一下，记录船怎么晃，再调整方程里的数值，直到算出的曲线和记录最接近。每 4 次测试留出 1 次不参与拟合，用来检验：角度曲线的吻合度（R²，1 是完全吻合）空船约 0.79，45 kg 约 0.95。</p>" +
      "<p><b>75 kg 载人</b>：人一直在动，不能直接比曲线，所以比较角速度的频谱，也就是每种快慢的晃动各有多强。坐姿的 " + $m("K") + " 由关掉电机后每秒约 0.78 次的摇晃定出。</p>" +
      rangeTable(D && D.rider) +
      "<p>站姿的数据很少，" + $m("K") + " 是几种估法之间的折中，只能看趋势。</p>" +
      "<p><b>其他重量</b>：45 kg 以下在两条实测船之间取中间值。45 kg 以上先按 Point 65 Mojito Solo 的尺寸、假设的船底形状和坐高估算 " + $m("K_估") + "，再用 75 kg 的实测值校正。75 kg 以上是：</p>" +
      eq("K ( m ) = K_75 ·", frac("K_估 ( m )", "K_估 ( 75 )")) +
      "<p>“载重后的稳性”选的就是哪一种船底估算。45 到 75 kg 之间，校正从零逐渐加到完整。</p>"],
    ["score", "成绩怎么算",
      "<p><b>平均晃动</b>是角度的均方根，不算第 1 秒：</p>" + eq("RMS =", root(frac("<mn>1</mn>", "<mi>N</mi>"), "∑ θ^2")) +
      "<p><b>抖动</b>先只留下角速度里每秒 1.6 到 4 次的部分，再算均方根。水试里算法自己引起的抖动就在这一段。<b>顶满</b>是推力达到上限的时间占比。<b>稳下来用时</b>从外力停止变化算起，到角度一直留在最终位置 0.5° 以内为止。</p>" +
      "<p><b>横推力</b>是按推进器安装角度粗算的，每 100 µs 约 47 N，其中横向约 39 N，没有实测。</p>"],
    ["check", "和真实水试差多少",
      "<p>用水试时的参数重跑仿真，外力取自别的记录，比较抖动的快慢、占比和幅度。标准在看到结果之前就定好了。</p>" +
      table(["串级 PI", "准", "大致准", "不准"], [["坐，48 段", "20", "16", "12"], ["站，8 段", "0", "5", "3"]], "numbers") +
      '<ul><li><b>可以信：</b>坐着时抖动的快慢，以及 Kp 很低和很高的差别。</li>' +
      "<li><b>要打折：</b>抖动幅度通常比实测小 13% 到 20%，个别段差两倍以上。Kp 在 9 到 19 之间时，不能可靠地排出谁抖得更少。</li>" +
      "<li><b>还不能信：</b>站姿。现有数据证明不了它对，也证明不了它错。</li></ul>" +
      "<p>大多数坐姿段落也参与过拟合，所以“准”的说服力要打些折扣。</p>" +
      "<p>水试里还用过 MPC、LQR 等固件算法，这个网页没有收录。它们引起每秒 10 到 13 次的快速猛推时，同一个船模型算出来都不准。</p>"],
    ["missing", "没有模拟的东西",
      "<ul><li>船壳、支架或传感器每秒 10 到 12 次的振动。水试里有，来源还没确认。</li>" +
      "<li>传感器角度自己漂移。水试里出现过 1 秒变 5° 以上、而陀螺仪几乎没动的情况。</li>" +
      "<li>人对船晃动的反应。试过加进去，但现有数据分辨不出来。</li>" +
      "<li>船的平移、转向和前后俯仰，电机故障，传感器掉线，螺旋桨吸入空气。</li></ul>" +
      '<p class="end"><b>所以模拟结果只能用来比较和淘汰算法，不能证明下水安全。</b></p>']
    ];
  }

  AW.renderTheory = function (box, sim, data) {
    var S = sections(sim, data);
    box.innerHTML = '<nav class="toc" aria-label="目录"><ol>' + S.map(function (s) { return '<li><a href="#theory-' + s[0] + '">' + s[1] + "</a></li>"; }).join("") + "</ol></nav>" +
      '<article>' + S.map(function (s) { return '<section id="theory-' + s[0] + '" aria-labelledby="theory-' + s[0] + '-h"><h2 id="theory-' + s[0] + '-h" tabindex="-1">' + s[1] + "</h2>" + s[2] + "</section>"; }).join("") + "</article>";
  };
})();
