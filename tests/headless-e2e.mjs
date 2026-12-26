import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No Chrome/Chromium binary found");
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const fullPath = path.join(ROOT, rel);
      if (!fullPath.startsWith(ROOT) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(fullPath);
      const mime = ext === ".html" ? "text/html; charset=utf-8" : ext === ".md" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8";
      res.writeHead(200, { "Content-Type": mime });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/index.html` });
    });
  });
}

async function waitForDevTools(port, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Timed out waiting for Chrome DevTools");
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (e) => reject(e));
    });
    this.ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method && this.handlers.has(msg.method)) {
        for (const fn of this.handlers.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      throw new Error("Eval exception: " + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function run() {
  const chromeBin = findChrome();
  const { server, url } = await startStaticServer();
  const debugPort = 9222 + Math.floor(Math.random() * 500);
  const userDataDir = fs.mkdtempSync("/tmp/oa-chrome-");

  const chrome = spawn(chromeBin, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    "about:blank"
  ], { stdio: "ignore" });

  let cdp = null;
  try {
    const wsUrl = await waitForDevTools(debugPort);
    cdp = new CDPClient(wsUrl);
    await cdp.ready;

    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    const externalRequests = [];

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");

    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") consoleErrors.push(JSON.stringify(p.args));
    });
    cdp.on("Log.entryAdded", (p) => {
      if (p.entry && p.entry.level === "error") consoleErrors.push(p.entry.text);
    });
    cdp.on("Runtime.exceptionThrown", (p) => {
      pageErrors.push(JSON.stringify(p.exceptionDetails));
    });
    cdp.on("Network.requestWillBeSent", (p) => {
      const reqUrl = p.request.url || "";
      if (!reqUrl.startsWith("http://127.0.0.1:") && !reqUrl.startsWith("data:") && !reqUrl.startsWith("blob:") && reqUrl !== "about:blank") {
        externalRequests.push(reqUrl);
      }
    });
    cdp.on("Network.responseReceived", (p) => {
      if (p.response.status >= 400) {
        failedRequests.push(`${p.response.status} ${p.response.url}`);
      }
    });
    cdp.on("Network.loadingFailed", (p) => {
      failedRequests.push(`FAILED ${p.errorText}`);
    });

    // Desktop viewport
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false
    });

    const loadDone = new Promise((resolve) => cdp.on("Page.loadEventFired", resolve));
    await cdp.send("Page.navigate", { url });
    await loadDone;
    await new Promise((r) => setTimeout(r, 200));

    // 1. Check initial render & desktop overflow
    const initCheck = await cdp.eval(`(() => ({
      title: document.title,
      symptomCount: document.querySelectorAll('#symptom-list input[type="checkbox"]').length,
      initialScore: document.getElementById('diag-score').textContent,
      initialPreview: document.getElementById('card-preview').textContent,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    }))()`);
    assert.equal(initCheck.symptomCount, 8);
    assert.equal(initCheck.initialScore, "100");
    assert.ok(initCheck.initialPreview.includes("【建群公约】"));
    assert.equal(initCheck.overflowX, false, "Desktop layout must not overflow horizontally");

    // 2. Module A interactive test: AI Chaos preset + apply recommendation
    const diagCheck = await cdp.eval(`(() => {
      document.getElementById('preset-ai-chaos').click();
      const score = Number(document.getElementById('diag-score').textContent);
      const level = document.getElementById('diag-level').textContent;
      const rootCause = document.getElementById('diag-root-cause').textContent;
      const actionsCount = document.querySelectorAll('#diag-actions li').length;
      document.getElementById('apply-recommendation').click();
      const agentChecked = document.getElementById('f-has-agent').checked;
      return { score, level, rootCause, actionsCount, agentChecked };
    })()`);
    assert.ok(diagCheck.score < 50, `Expected critical/low score, got ${diagCheck.score}`);
    assert.equal(diagCheck.actionsCount, 3);
    assert.match(diagCheck.rootCause, /发言权门禁/);
    assert.equal(diagCheck.agentChecked, true, "Applying AI chaos recommendation must enable Agent clause");

    // 3. Module B interactive test: fill demo & switch all 4 tabs
    const genCheck = await cdp.eval(`(() => {
      document.getElementById('gen-fill-demo').click();
      const outputs = {};
      for (const tab of ['charter', 'handoff', 'decision', 'escalation']) {
        document.querySelector('.tab-btn[data-card="' + tab + '"]').click();
        outputs[tab] = document.getElementById('card-preview').textContent;
      }
      return outputs;
    })()`);
    assert.ok(genCheck.charter.includes("【建群公约】支付网关幂等升级专项"));
    assert.ok(genCheck.charter.includes("silent_by_default"));
    assert.ok(genCheck.handoff.includes("【任务交接卡】支付网关幂等升级专项"));
    assert.ok(genCheck.decision.includes("【结论沉淀卡】支付网关幂等升级专项"));
    assert.ok(genCheck.escalation.includes("【升级与止损卡】支付网关幂等升级专项"));

    // 4. Live XSS injection test in DOM
    const xssCheck = await cdp.eval(`(() => {
      const inp = document.getElementById('f-project');
      inp.value = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>安全验收';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        xssTriggered: Boolean(window.__xss),
        preview: document.getElementById('card-preview').textContent
      };
    })()`);
    assert.equal(xssCheck.xssTriggered, false, "XSS must never execute");
    assert.ok(!/<\s*script/i.test(xssCheck.preview));
    assert.ok(xssCheck.preview.includes("安全验收"));

    // 4b. Keyboard tab navigation and copy fallback honesty
    await cdp.eval(`document.getElementById('tab-charter').click(); document.getElementById('tab-charter').focus()`);
    async function press(key) {
      await cdp.eval(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
    }
    await press("ArrowRight");
    const afterRight = await cdp.eval(`(() => ({ card: document.querySelector('.tab-btn.active').dataset.card, focus: document.activeElement.id, selected: document.getElementById('tab-handoff').getAttribute('aria-selected'), tabIndex: document.getElementById('tab-charter').tabIndex, panel: document.getElementById('card-panel').getAttribute('aria-labelledby'), preview: document.getElementById('card-preview').textContent }))()`);
    assert.equal(afterRight.card, "handoff");
    assert.equal(afterRight.focus, "tab-handoff");
    assert.equal(afterRight.selected, "true");
    assert.equal(afterRight.tabIndex, -1);
    assert.equal(afterRight.panel, "tab-handoff");
    assert.ok(afterRight.preview.includes("【任务交接卡】"));

    await press("End");
    const afterEnd = await cdp.eval(`document.querySelector('.tab-btn.active').dataset.card + "|" + document.activeElement.id`);
    assert.equal(afterEnd, "escalation|tab-escalation");

    await press("ArrowRight");
    const afterWrap = await cdp.eval(`document.querySelector('.tab-btn.active').dataset.card`);
    assert.equal(afterWrap, "charter");

    await press("ArrowLeft");
    const afterLeft = await cdp.eval(`document.querySelector('.tab-btn.active').dataset.card`);
    assert.equal(afterLeft, "escalation");

    await press("Home");
    const afterHome = await cdp.eval(`document.querySelector('.tab-btn.active').dataset.card + "|" + document.activeElement.id`);
    assert.equal(afterHome, "charter|tab-charter");

    const copyFail = await cdp.eval(`(() => {
      const btn = document.getElementById('btn-copy');
      btn.focus();
      const original = document.execCommand;
      document.execCommand = () => false;
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
      btn.click();
      const status = document.getElementById('copy-status').textContent;
      const focused = document.activeElement && document.activeElement.id;
      document.execCommand = original;
      return { status, focused };
    })()`);
    assert.match(copyFail.status, /自动复制受限/);
    assert.equal(copyFail.focused, "btn-copy");

    const copyOk = await cdp.eval(`(() => {
      document.execCommand = () => true;
      document.getElementById('btn-copy').click();
      return document.getElementById('copy-status').textContent;
    })()`);
    assert.match(copyOk, /兼容模式/);

    const injected = await cdp.eval(`(() => {
      const inp = document.getElementById('f-ssot');
      inp.value = '<a href="javascript:alert(1)">点我</a><details ontoggle=alert(1)>';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return { preview: document.getElementById('card-preview').textContent, anchors: document.querySelectorAll('#card-preview a, #card-preview details').length };
    })()`);
    assert.equal(injected.anchors, 0);
    assert.ok(!/<\s*a\b/i.test(injected.preview));
    assert.ok(!/<\s*details\b/i.test(injected.preview));
    assert.ok(!/javascript\s*:/i.test(injected.preview));

    // 4c. Wide desktop viewport (1440x900)
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false
    });
    await new Promise((r) => setTimeout(r, 150));
    const wideOverflow = await cdp.eval("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1");
    assert.equal(wideOverflow, false, "1440x900 layout must not overflow horizontally");

    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 900, deviceScaleFactor: 1, mobile: false
    });
    await new Promise((r) => setTimeout(r, 150));
    const midOverflow = await cdp.eval("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1");
    assert.equal(midOverflow, false, "1280x900 layout must not overflow horizontally");

    // 5. Mobile viewport check (390x844)
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true
    });
    await new Promise((r) => setTimeout(r, 150));
    const mobileOverflow = await cdp.eval("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1");
    assert.equal(mobileOverflow, false, "Mobile layout must not overflow horizontally");

    // 6. Zero errors & zero external requests assertions
    assert.deepEqual(consoleErrors, [], `Console errors found: ${consoleErrors.join("; ")}`);
    assert.deepEqual(pageErrors, [], `Page errors found: ${pageErrors.join("; ")}`);
    assert.deepEqual(failedRequests, [], `Failed/404 requests found: ${failedRequests.join("; ")}`);
    assert.deepEqual(externalRequests, [], `External requests found: ${externalRequests.join("; ")}`);

    console.log("HEADLESS_E2E_PASS:", JSON.stringify({
      consoleErrors: 0,
      pageErrors: 0,
      failedRequests: 0,
      externalRequests: 0,
      desktopOverflow: false,
      mobileOverflow: false,
      tabsVerified: 4,
      keyboardTabs: true,
      copyFallbackHonest: true,
      xssSafe: true
    }));
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

run().catch((err) => {
  console.error("HEADLESS_E2E_FAIL:", err);
  process.exit(1);
});
