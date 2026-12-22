// Runs user-written control code in a throw-away Worker, never on the page's thread.
var AWAVA = (typeof AWAVA === "undefined") ? {} : AWAVA;
(function () {
  "use strict";
  var sourceUrl = null;

  function workerMain() {
    // Pasted code has no business on the network.
    ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "indexedDB", "caches"].forEach(function (k) {
      try { Object.defineProperty(self, k, { value: undefined, configurable: false }); } catch (e) { /* not present */ }
    });
    var post = self.postMessage.bind(self);
    self.onmessage = function (e) {
      try { post({ id: e.data.id, result: SIM.simulate(e.data.cfg) }); }
      catch (err) { post({ id: e.data.id, error: String((err && err.message) || err) }); }
    };
  }

  function getUrl() {
    if (!sourceUrl) {
      var src = "var AWAVA_SIM_FACTORY = " + AWAVA_SIM_FACTORY.toString() + ";\n" +
        "var SIM = AWAVA_SIM_FACTORY(" + JSON.stringify(AWAVA_DATA) + ");\n(" + workerMain.toString() + ")();";
      sourceUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    }
    return sourceUrl;
  }

  function fail(message, kind) { var e = new Error(message); e.kind = kind; return e; }

  // Resolves with a simulate() result. The promise also has cancel().
  AWAVA.runCustom = function (cfg, timeoutMs) {
    var ms = timeoutMs || 3000, worker = null, timer = 0, finish;
    var promise = new Promise(function (resolve, reject) {
      finish = function (err, result) {
        clearTimeout(timer);
        if (worker) { worker.terminate(); worker = null; }
        if (err) reject(err); else resolve(result);
      };
      if (typeof Worker === "undefined" || typeof Blob === "undefined") {
        finish(fail("这个浏览器不能在后台运行程序，所以不能使用自定义算法。请换用新版 Chrome。", "unsupported")); return;
      }
      try { worker = new Worker(getUrl()); }
      catch (e) { finish(fail("后台运行环境打不开，自定义算法没有运行。请换用新版 Chrome。", "unsupported")); return; }
      var id = Math.random();
      worker.onmessage = function (e) {
        var m = e.data;
        if (!m || m.id !== id) return;
        if (m.error) return finish(fail("程序出错：" + m.error, "error"));
        var r = m.result;
        if (!r || !r.roll || !r.metrics || !(r.n > 0) || r.roll.length !== r.n) return finish(fail("程序没有给出有效结果。", "error"));
        finish(null, r);
      };
      worker.onerror = function (e) { if (e.preventDefault) e.preventDefault(); finish(fail("程序出错：" + (e.message || "原因不明"), "error")); };
      worker.onmessageerror = function () { finish(fail("程序的结果传不回来。", "error")); };
      timer = setTimeout(function () {
        finish(fail("运行超过 " + (ms / 1000) + " 秒，已强制停止。代码里可能有停不下来的循环，请检查 while 或 for。", "timeout"));
      }, ms);
      try { worker.postMessage({ id: id, cfg: cfg }); }
      catch (e) { finish(fail("数据送不进后台运行环境。", "error")); }
    });
    promise.cancel = function () { finish(fail("已取消", "cancelled")); };
    return promise;
  };
})();
