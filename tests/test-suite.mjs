import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { baselineHtml, compareInputs, loadEngine } from "./differential-defang.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_PATH = path.join(ROOT, "index.html");
const html = fs.readFileSync(INDEX_PATH, "utf8");

function loadEngineFromHtml(sourceHtml) {
  const match = sourceHtml.match(/<script\s+id="oa-engine">([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain <script id=\"oa-engine\">");
  const sandbox = { globalThis: {} };
  sandbox.window = sandbox.globalThis;
  vm.runInNewContext(match[1], sandbox);
  assert.ok(sandbox.globalThis.OACollabEngine, "OACollabEngine must be attached to globalThis");
  return sandbox.globalThis.OACollabEngine;
}

const Engine = loadEngineFromHtml(html);

test("Diagnosis: empty selection returns healthy score 100 and 3 actions", () => {
  const res = Engine.diagnoseGroup([]);
  assert.equal(res.score, 100);
  assert.equal(res.level, "healthy");
  assert.equal(res.levelLabel, "健康可控");
  assert.equal(res.matchedCount, 0);
  assert.equal(res.actions.length, 3);
  assert.equal(res.hasAgentRisk, false);
});

test("Diagnosis: non-array or invalid IDs are handled safely", () => {
  const resNull = Engine.diagnoseGroup(null);
  assert.equal(resNull.score, 100);
  assert.equal(resNull.level, "healthy");

  const resUnknown = Engine.diagnoseGroup(["nonexistent_symptom"]);
  assert.equal(resUnknown.score, 100);
  assert.equal(resUnknown.matchedCount, 0);
});

test("Diagnosis: severity bands and highest-weight root cause selection", () => {
  // Mild: single low-weight symptom (no_ssot = 12 => score 88)
  const mild = Engine.diagnoseGroup(["no_ssot"]);
  assert.equal(mild.score, 88);
  assert.equal(mild.level, "mild");
  assert.equal(mild.levelLabel, "轻度熵增");

  // Moderate: scroll_hell (18) + bad_handoff (16) => score 66
  const moderate = Engine.diagnoseGroup(["bad_handoff", "scroll_hell"]);
  assert.equal(moderate.score, 66);
  assert.equal(moderate.level, "moderate");
  assert.equal(moderate.levelLabel, "中度失控");
  assert.match(moderate.rootCause, /过程吞没结论/);
  assert.equal(moderate.recommendedCard, "decision");
  assert.equal(moderate.actions.length, 3);

  // Critical: ai_spam (24) + no_dri (22) + red_zone_risk (20) => score 34
  const critical = Engine.diagnoseGroup(["no_dri", "red_zone_risk", "ai_spam"]);
  assert.equal(critical.score, 34);
  assert.equal(critical.level, "critical");
  assert.equal(critical.levelLabel, "重度瘫痪");
  assert.match(critical.rootCause, /发言权门禁/);
  assert.equal(critical.hasAgentRisk, true);
});

test("Diagnosis: all symptoms selected clamps score at 0", () => {
  const allIds = Engine.SYMPTOMS.map((s) => s.id);
  const res = Engine.diagnoseGroup(allIds);
  assert.equal(res.score, 0);
  assert.equal(res.level, "critical");
  assert.equal(res.matchedCount, allIds.length);
  assert.equal(res.actions.length, 3);
});

test("Card Generator: all 4 card types and platform styles work cleanly", () => {
  const base = {
    projectName: "订单核对自动化",
    dri: "林远",
    deadline: "2026-12-31 18:00",
    goal: "日终自动核对账单并输出差异表",
    ssot: "https://wiki.example.com/recon",
    receiver: "@DevBot",
    dod: "1. 单测通过\n2. 输出差异统计",
    decisions: "1. 每天 09:00 自动跑批",
    nonGoals: "不做历史 2024 年数据回刷",
    decider: "陈工",
    blocker: "接口限流超 4 小时未解决",
    defaultAction: "启用只读降级缓存",
    hasAgent: true,
    agentName: "@ReconBot"
  };

  const expectedTitles = {
    charter: "【建群公约】订单核对自动化",
    handoff: "【任务交接卡】订单核对自动化",
    decision: "【结论沉淀卡】订单核对自动化",
    escalation: "【升级与止损卡】订单核对自动化"
  };

  for (const [cardType, title] of Object.entries(expectedTitles)) {
    const out = Engine.generateCard({ ...base, cardType, platform: "feishu" });
    assert.equal(out.cardType, cardType);
    assert.ok(out.markdown.includes(title), `Missing title for ${cardType}`);
    assert.ok(out.markdown.includes("@林远"), `Missing DRI mention for ${cardType}`);
    assert.ok(out.markdown.includes("@ReconBot"), `Missing agent clause for ${cardType}`);
    assert.ok(out.filename.startsWith(`oa-${cardType}-`) && out.filename.endsWith(".md"));
  }

  for (const platform of ["feishu", "dingtalk", "wecom", "slack"]) {
    const out = Engine.generateCard({ ...base, cardType: "charter", platform });
    assert.equal(out.platformKey, platform);
    assert.ok(out.markdown.length > 100);
  }
});

test("Card Generator: hasAgent=false omits agent protocol block", () => {
  const out = Engine.generateCard({
    cardType: "charter",
    projectName: "纯人类周会群",
    dri: "王明",
    hasAgent: false
  });
  assert.ok(!out.markdown.includes("silent_by_default"));
  assert.ok(!out.markdown.includes("ignore_bot_messages"));
});

test("Card Generator: empty/null input produces clean fallback with no undefined/null", () => {
  const out = Engine.generateCard(null);
  assert.equal(out.cardType, "charter");
  assert.ok(!out.markdown.includes("undefined"));
  assert.ok(!out.markdown.includes("null"));
  assert.ok(out.markdown.includes("<项目/专项名称>"));
  assert.ok(out.markdown.includes("<待指定唯一主责人>"));
});

test("Security: XSS payloads and control characters are defanged", () => {
  const payload = '<script>alert("xss")</script><img src=x onerror=alert(1)>\u0000正常标题';
  const out = Engine.generateCard({
    cardType: "handoff",
    projectName: payload,
    dri: "<script>evil()</script>张三",
    goal: "<svg onload=alert(1)>目标"
  });
  assert.ok(!/<\s*script/i.test(out.markdown), "Must strip <script> tags");
  assert.ok(!/<\s*img/i.test(out.markdown), "Must strip <img> tags");
  assert.ok(!/<\s*svg/i.test(out.markdown), "Must strip <svg> tags");
  assert.ok(!out.markdown.includes("\u0000"), "Must strip NUL control bytes");
  assert.ok(out.markdown.includes("正常标题"));
});

test("Offline HTML Integrity: zero external CDN/script/stylesheet/image dependencies", () => {
  assert.match(html, /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="data:image\/svg\+xml,/);
  assert.ok(!/<script[^>]+src=["']https?:\/\//i.test(html), "No external <script src>");
  assert.ok(!/<link[^>]+href=["']https?:\/\//i.test(html), "No external <link href>");
  assert.ok(!/<img[^>]+src=["']https?:\/\//i.test(html), "No external <img src>");
  assert.ok(!/url\(["']?https?:\/\//i.test(html), "No external CSS url()");
  assert.ok(!html.includes("innerHTML"), "UI must not use innerHTML to eliminate DOM XSS");
});

test("Docs & SKILL Structure Integrity: all deliverables exist and meet required sections", () => {
  const requiredFiles = [
    "README.md",
    "SKILL.md",
    "LICENSE",
    "playbook/01-axioms-and-antipatterns.md",
    "playbook/02-templates.md",
    "playbook/03-human-agent-group-protocol.md"
  ];
  for (const rel of requiredFiles) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing required file: ${rel}`);
    const content = fs.readFileSync(full, "utf8");
    assert.ok(content.length > 400, `File too short: ${rel}`);
  }

  const skill = fs.readFileSync(path.join(ROOT, "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: oa-group-collab-playbook\ndescription: /);
  assert.match(skill, /Silent by Default/);
  assert.match(skill, /Red Zone/);

  const doc01 = fs.readFileSync(path.join(ROOT, "playbook/01-axioms-and-antipatterns.md"), "utf8");
  for (let i = 1; i <= 6; i++) {
    assert.ok(doc01.includes(`## 模式 ${i}：`), `doc01 missing 模式 ${i}`);
  }

  const doc02 = fs.readFileSync(path.join(ROOT, "playbook/02-templates.md"), "utf8");
  for (let i = 1; i <= 4; i++) {
    assert.ok(doc02.includes(`## 模板 ${i}：`), `doc02 missing 模板 ${i}`);
  }
});

test("Security: prototype keys cannot select card types or platforms", () => {
  for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    const byType = Engine.generateCard({ cardType: key, projectName: "原型键" });
    assert.equal(byType.cardType, "charter", `cardType ${key} must fall back`);
    assert.equal(typeof byType.cardLabel, "string");
    assert.ok(byType.markdown.includes("【建群公约】原型键"));
    assert.ok(byType.filename.startsWith("oa-charter-"));

    const byPlatform = Engine.generateCard({ platform: key, projectName: "原型键", dri: "林远" });
    assert.equal(byPlatform.platformKey, "feishu", `platform ${key} must fall back`);
    assert.equal(byPlatform.platformLabel, "飞书");
    assert.ok(!byPlatform.markdown.includes("undefined"));
    assert.ok(byPlatform.markdown.includes("@林远"));
  }
});

test("Security: HTML tags beyond script/img/svg and unclosed tags are defanged", () => {
  const out = Engine.generateCard({
    cardType: "handoff",
    projectName: '<a href="javascript:alert(1)">链接</a><details open ontoggle=alert(1)>',
    goal: "<img src=x onerror=alert(1)",
    dod: "<iframe src=javascript:alert(1)"
  });
  assert.ok(!/<\s*a\b/i.test(out.markdown));
  assert.ok(!/<\s*details\b/i.test(out.markdown));
  assert.ok(!/<\s*img\b/i.test(out.markdown));
  assert.ok(!/<\s*iframe\b/i.test(out.markdown));
  assert.ok(!/javascript\s*:/i.test(out.markdown));
  assert.ok(out.markdown.includes("链接"));
});

test("Security: plain comparisons are preserved while tags are removed", () => {
  assert.equal(Engine.sanitizeText("比较 a < b 的情况"), "比较 a < b 的情况");
  assert.equal(Engine.sanitizeText("响应 < 4 小时"), "响应 < 4 小时");
  assert.equal(Engine.sanitizeText("x < y > z"), "x < y > z");
});

test("Security: dangerous URL schemes in SSOT are neutralized", () => {
  const out = Engine.generateCard({ ssot: "javascript:alert(1)" });
  assert.ok(!/javascript\s*:/i.test(out.markdown));
  assert.ok(out.markdown.includes("[blocked-scheme]:"));
  const data = Engine.generateCard({ ssot: "data:text/html,hi" });
  assert.ok(!/\bdata\s*:/i.test(data.markdown));
});

test("Sanitize: unicode line separators, bidi overrides and CRLF", () => {
  const cleaned = Engine.sanitizeText("a\u2028b\u2029c\u202Ed\u200Be\r\nf\rg");
  assert.equal(cleaned, "a\nb\ncde\nf\ng");
  const line = Engine.generateCard({ projectName: "前\u2028后" });
  assert.equal(line.markdown.split("\n")[0], "📌 【建群公约】前 后");
  assert.ok(Engine.sanitizeText("家族👨‍👩‍👧‍👦").includes("👨‍👩‍👧‍👦"));
});

test("Sanitize: non-finite numbers and plain objects do not leak NaN/Infinity/[object Object]", () => {
  assert.equal(Engine.sanitizeText(NaN), "");
  assert.equal(Engine.sanitizeText(Infinity), "");
  assert.equal(Engine.sanitizeText({ a: 1 }), "");
  const out = Engine.generateCard({ projectName: NaN, dri: Infinity, goal: { nested: true } });
  assert.ok(!out.markdown.includes("NaN"));
  assert.ok(!out.markdown.includes("Infinity"));
  assert.ok(!out.markdown.includes("[object Object]"));
  assert.ok(out.markdown.includes("<项目/专项名称>"));
});

test("Card Generator: string false does not enable the agent protocol", () => {
  for (const value of ["false", "0", "no", "", 0, null]) {
    const out = Engine.generateCard({ cardType: "charter", hasAgent: value, projectName: "人类群" });
    assert.ok(!out.markdown.includes("silent_by_default"), `hasAgent=${JSON.stringify(value)} must stay off`);
  }
  for (const value of [true, "true", "1", 1]) {
    const out = Engine.generateCard({ cardType: "charter", hasAgent: value, projectName: "混合群" });
    assert.ok(out.markdown.includes("silent_by_default"), `hasAgent=${JSON.stringify(value)} must stay on`);
  }
});

test("Export: fence-length backticks are escaped and filenames do not end with a hyphen", () => {
  const out = Engine.generateCard({ cardType: "decision", decisions: "```js\nalert(1)\n```" });
  assert.ok(!out.markdown.includes("```"));
  assert.ok(out.markdown.includes("\\`\\`\\`"));

  const named = Engine.generateCard({ projectName: "汉".repeat(31) + "😀tail" });
  assert.ok(!named.filename.endsWith("-.md"), named.filename);
  assert.match(named.filename, /^oa-charter-.+\.md$/);
});

test("Sanitize: truncation does not split a surrogate pair", () => {
  const goal = "汉".repeat(299) + "😀";
  const out = Engine.generateCard({ goal });
  const line = out.markdown.split("\n").find((l) => l.includes("群目标"));
  const last = line.charCodeAt(line.length - 1);
  assert.ok(last < 0xD800 || last > 0xDBFF, "trailing high surrogate");
  assert.ok(!line.includes("\uFFFD"));
});

test("Diagnosis: duplicate symptom ids are counted once", () => {
  const once = Engine.diagnoseGroup(["no_ssot"]);
  const dup = Engine.diagnoseGroup(["no_ssot", "no_ssot", "no_ssot"]);
  assert.equal(dup.score, once.score);
  assert.equal(dup.matchedCount, 1);
});

test("A11y markup: card tabs expose tablist keyboard contract", () => {
  assert.match(html, /role="tablist"/);
  assert.match(html, /id="tab-charter"[^>]*aria-controls="card-panel"/);
  assert.match(html, /id="card-panel"[^>]*role="tabpanel"/);
  assert.match(html, /ArrowRight/);
  assert.match(html, /ArrowLeft/);
  assert.match(html, /"Home"/);
  assert.match(html, /"End"/);
});

test("Security: comparisons and app placeholders survive tag defanging", () => {
  for (const text of [
    "x<y && y>z",
    "<YYYY-MM-DD HH:MM (UTC+8)>",
    "<负责人>",
    "<项目/专项名称>",
    "a < b",
    "<3",
    "x < y > z",
    "x<b && b>z"
  ]) {
    assert.equal(Engine.sanitizeText(text), text, `must preserve ${JSON.stringify(text)}`);
  }
  const card = Engine.generateCard({ deadline: "<YYYY-MM-DD HH:MM (UTC+8)>" });
  assert.ok(card.markdown.includes("<YYYY-MM-DD HH:MM (UTC+8)>"));
});

test("Security: real HTML tags are defanged, including newlines inside attributes", () => {
  for (const tag of [
    '<a href="javascript:alert(1)">',
    "<details open>",
    "<div onclick=alert(1)>",
    "<img src=x",
    "<svg/onload=alert(1)>",
    "</div>",
    "<br/>"
  ]) {
    assert.equal(Engine.sanitizeText(tag), "[html-tag-removed]", `must defang ${JSON.stringify(tag)}`);
  }
  const svg = Engine.sanitizeText("<svg\nonload=alert(1)>");
  assert.equal(svg, "[html-tag-removed]");
  assert.ok(!svg.includes("onload=alert(1)>"));
  assert.equal(Engine.sanitizeText("<img\nsrc=x\nonerror=alert(1)>"), "[html-tag-removed]");
  // Unclosed tag without ">" only consumes to end of its own line
  assert.equal(Engine.sanitizeText("<div\nnext line"), "[html-tag-removed]\nnext line");
});

test("Security: URL schemes split by tab/LF/CR are neutralized", () => {
  const cases = [
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "java\rscript:alert(1)",
    "vb\tscript:msgbox(1)",
    "da\tta:text/html,<script>alert(1)</script>",
    "[x](java\tscript:alert(1))"
  ];
  for (const text of cases) {
    const out = Engine.sanitizeText(text);
    assert.ok(out.includes("[blocked-scheme]:"), `must neutralize ${JSON.stringify(text)} -> ${JSON.stringify(out)}`);
    assert.ok(!/[a-z\t\r\n]+:/i.test(out.replace(/\[blocked-scheme\]:/g, "")), `scheme left in ${JSON.stringify(out)}`);
  }
  assert.equal(Engine.sanitizeText("[x](java\tscript:alert(1))"), "[x]([blocked-scheme]:alert(1))");
  assert.equal(Engine.sanitizeText("metadata: keep"), "metadata: keep");
});

test("Security: bare tags with trailing whitespace and slash-space before > are defanged", () => {
  for (const tag of [
    "<div ",
    "<a ",
    "<img ",
    "<div\t",
    "<div \n",
    "</div ",
    "<img/ >",
    "<div/ >",
    "<div/\t>",
    "<div / >",
    "<img/",
    "<plaintext"
  ]) {
    assert.equal(Engine.sanitizeText(tag), "[html-tag-removed]", `must defang ${JSON.stringify(tag)}`);
  }
  // Unclosed tags that carry an attribute assignment are still removed
  assert.equal(Engine.sanitizeText("<img src=x"), "[html-tag-removed]");
  assert.equal(Engine.sanitizeText("<svg/onload=alert(1)"), "[html-tag-removed]");
  assert.equal(Engine.sanitizeText("<div onclick=alert(1)"), "[html-tag-removed]");
  assert.equal(Engine.sanitizeText("<a href=javascript:1"), "[html-tag-removed]");
});

test("Security: unclosed known tags do not eat ordinary comparison prose", () => {
  for (const text of [
    "if a<b then",
    "when x<p do y",
    "x<i think",
    "<YYYY-MM-DD HH:MM (UTC+8)>",
    "x<y && y>z",
    "x<b && b>z",
    "a < b",
    "<3",
    "<负责人>"
  ]) {
    assert.equal(Engine.sanitizeText(text), text, `must preserve ${JSON.stringify(text)}`);
  }
});

test("Security: mixed slash and whitespace separators before attributes are defanged", () => {
  const cases = [
    "<svg / onload=alert(1)>",
    "<svg/ onload=alert(1)>",
    "<svg /onload=alert(1)>",
    "<img/ src=x onerror=alert(1)>",
    "<a / href=javascript:alert(1)>",
    "<div//onclick=alert(1)>",
    "<img/ src=x",
    "<svg / onload=alert(1)",
    "<div/\nopen>",
    "<div\n/open>",
  ];
  for (const payload of cases) {
    assert.equal(
      Engine.sanitizeText(payload),
      "[html-tag-removed]",
      `Expected defanged tag for ${JSON.stringify(payload)}`
    );
  }
});

test("Security: tag defanging stays linear on long unclosed tails", () => {
  const inputs = [
    "<div " + "a".repeat(50000),
    "<a " + "x=1 ".repeat(10000)
  ];
  for (const text of inputs) {
    const start = performance.now();
    Engine.sanitizeText(text, 200000);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 10, `defang took ${elapsed.toFixed(2)}ms for ${text.length} chars`);
  }
});

test("Security: '>' inside a closed quoted attribute does not end the tag early", () => {
  const cases = [
    '<div title="a>b" onclick=alert(1)>',
    "<span title='x>y' onmouseover=alert(1)>",
    '<img alt="1>2" src=x onerror=alert(1)>',
    '<input value="a>b">',
    "<div title='>'>",
    '<div title = "a > b">',
    '<div a="x>y" b=\'z>w\'>',
    '<div a="x>y>z">',
    '<div title="a>\nb">',
    '<script title="a>b" src=x>'
  ];
  for (const tag of cases) {
    assert.equal(Engine.sanitizeText(tag), tag.startsWith("<script") ? "[script-removed]" : "[html-tag-removed]", `must remove whole tag ${JSON.stringify(tag)}`);
  }
  // Unclosed tag whose quoted value contains ">" is removed through the end of its own line
  assert.equal(Engine.sanitizeText('<div title="a>b"\nnext'), "[html-tag-removed]\nnext");
  assert.equal(Engine.sanitizeText('<div title="a>b"'), "[html-tag-removed]");
  // Attributes after the quoted ">" may continue on the next line, as other closed tags do
  assert.equal(Engine.sanitizeText('<div title="a>b"\nonclick=alert(1)>tail'), "[html-tag-removed]tail");
  assert.equal(Engine.sanitizeText('<script title="a>b"\nsrc=x>tail'), "[script-removed]tail");
  // Text after the real closing ">" is kept
  assert.equal(Engine.sanitizeText('<div title="a>b">保留正文'), "[html-tag-removed]保留正文");
  // An unterminated quote keeps the old behaviour and does not swallow later prose
  assert.equal(Engine.sanitizeText('<div title="未闭合引号> 后面的正文'), "[html-tag-removed] 后面的正文");
  // Quotes not introduced by "=" are ordinary characters
  assert.equal(Engine.sanitizeText("x<b && b>z"), "x<b && b>z");
  const card = Engine.generateCard({ cardType: "handoff", dod: '<div title="a>b" onclick=alert(1)>交付' });
  assert.ok(!card.markdown.includes("onclick"), card.markdown);
});

test("Security: remaining SVG and MathML element tags are defanged", () => {
  for (const tag of [
    "<circle onload=alert(1)>",
    "<g onload=alert(1)>",
    "<path d=x>",
    "<rect onclick=alert(1)>",
    "<text>内容</text>",
    "<desc>x</desc>",
    "<filter id=x>",
    "<tspan onmouseover=alert(1)>",
    '<annotation-xml encoding="text/html">',
    "<mglyph>",
    "<command onclick=alert(1)>"
  ]) {
    const out = Engine.sanitizeText(tag);
    assert.ok(!/<\s*\/?\s*[a-z]/i.test(out), `tag left in ${JSON.stringify(tag)} -> ${JSON.stringify(out)}`);
    assert.ok(out.includes("[html-tag-removed]"), `not defanged ${JSON.stringify(tag)}`);
  }
  assert.equal(Engine.sanitizeText("<svg><desc>x</desc></svg>"), "[html-tag-removed][html-tag-removed]x[html-tag-removed][html-tag-removed]");
  // Comparison prose with these names is still preserved
  assert.equal(Engine.sanitizeText("a<g && g>b"), "a<g && g>b");
  assert.equal(Engine.sanitizeText("if a<text then"), "if a<text then");
});

test("Security: custom elements with assigned attributes are defanged without removing placeholders", () => {
  for (const tag of [
    "<custom-element onclick=alert(1)>",
    "<CUSTOM-ELEMENT ONCLICK=alert(1)>",
    "<custom-element/onclick=alert(1)>",
    "<custom-element hidden\n onclick = alert(1)>",
    '<custom-element title="a>b" onclick=alert(1)>',
    "<my-widget id=x />",
    "<custom-element onclick=alert(1)"
  ]) {
    assert.equal(Engine.sanitizeText(tag), "[html-tag-removed]", tag);
  }
  assert.equal(Engine.sanitizeText('<x-card title="a>b">正文</x-card>'), "[html-tag-removed]正文</x-card>");
  for (const text of [
    "<YYYY-MM-DD HH:MM (UTC+8)>",
    "<YYYY-MM-DD>",
    "<MM-DD HH:MM>",
    "<user-name>",
    "x<my-var and my-var>z",
    "x<my-var && y>z",
    "<custom-element>\n普通正文 key=value",
    "<project-id> -> <repo-name>"
  ]) {
    assert.equal(Engine.sanitizeText(text), text, text);
  }
});

test("Security: unusual first attributes do not preserve known HTML tags", () => {
  for (const tag of [
    "<img 1 onerror=alert(1) src=x>",
    "<div 123 onclick=alert(1)>",
    "<svg = onload=alert(1)>",
    "<img 'x' onerror=alert(1)>",
    "<div 1\nonclick=alert(1)>",
    "<img 1 alt='a>b' onerror=alert(1)>",
    "<img 1 onerror=alert(1)"
  ]) {
    assert.equal(Engine.sanitizeText(tag), "[html-tag-removed]", tag);
  }
  for (const text of [
    "<b 2 小时内>",
    "耗时<b 3 小时，且 > 1 小时",
    "if x<i 3 then",
    "x<b && b>z",
    "<div 0>"
  ]) {
    assert.equal(Engine.sanitizeText(text), text, text);
  }
});

test("Security: repeated unclosed tags and quoted attributes are sanitized in linear time", () => {
  const cases = [
    ["<div x".repeat(12000), "<div x".repeat(12000)],
    ["<div b=x\n".repeat(12000), "[html-tag-removed]\n".repeat(12000).trim()],
    ['<div x="a>b"\n'.repeat(8000), "[html-tag-removed]\n".repeat(8000).trim()],
    ["<custom-element x".repeat(8000), "<custom-element x".repeat(8000)],
    ["<div 1 x".repeat(8000) + ">", "<div 1 x".repeat(8000) + ">"]
  ];
  for (const [input, expected] of cases) {
    const start = performance.now();
    const out = Engine.sanitizeText(input, 1000000);
    const elapsed = performance.now() - start;
    assert.equal(out, expected);
    assert.ok(elapsed < 500, 'sanitization took ' + elapsed.toFixed(1) + 'ms for ' + input.length + ' chars');
  }
});

test("Text preservation: bare comparisons at line endings remain unchanged", () => {
  for (const text of ["a<b", "x > 3", "1<i", "a<b\nnext line", "x<y && a<b", "a<b \t\nnext"]) {
    assert.equal(Engine.sanitizeText(text), text, JSON.stringify(text));
  }
  for (const cardType of ["charter", "handoff", "decision", "escalation"]) {
    const card = Engine.generateCard({ cardType, projectName: "a<b", goal: "a<b", deadline: "<YYYY-MM-DD HH:MM (UTC+8)>", ssot: "<user-name>" });
    assert.ok(card.markdown.split("\n")[0].endsWith("a<b"), card.markdown);
    assert.ok(card.markdown.includes("<YYYY-MM-DD HH:MM (UTC+8)>"));
    assert.ok(card.markdown.includes("<user-name>"));
    assert.ok(!card.markdown.includes("[html-tag-removed]"), card.markdown);
  }
});

// Complete elements and assignments are ambiguous, even when written like comparisons.
test("Security: compound comparisons that resemble HTML tags use baseline defanging", () => {
  const cases = [
    ["a<b and c>d", "a[html-tag-removed]d"],
    ["a<b or c>d", "a[html-tag-removed]d"],
    ["if a<b then x=1", "if a[html-tag-removed]"],
    ["x<a and y>z", "x[html-tag-removed]z"],
    ["a<b AND c>d", "a[html-tag-removed]d"]
  ];
  for (const [input, expected] of cases) {
    assert.equal(Engine.sanitizeText(input), expected, JSON.stringify(input));
  }
});

test("Text preservation: comparisons do not prevent adjacent HTML tags from being defanged", () => {
  for (const tag of ["<b", "<div ", "</b>", "<b>", "<br/>"]) {
    assert.equal(Engine.sanitizeText(tag), "[html-tag-removed]", tag);
  }
  assert.equal(Engine.sanitizeText("a</b>"), "a[html-tag-removed]");
  assert.equal(Engine.sanitizeText("text<b>bold</b>"), "text[html-tag-removed]bold[html-tag-removed]");
  assert.equal(Engine.sanitizeText("a<b onclick=run()>"), "a[html-tag-removed]");
  assert.equal(Engine.sanitizeText("a<b><div hidden>"), "a[html-tag-removed][html-tag-removed]");
  assert.equal(Engine.sanitizeText("a<b and c>d <img src=x>"), "a[html-tag-removed]d [html-tag-removed]");
  assert.equal(Engine.sanitizeText("if a<b then x=1 <div hidden>"), "if a[html-tag-removed]");
  assert.equal(Engine.sanitizeText("<img src=x> a<b"), "[html-tag-removed] a<b");
});

const comparisonBypassCases = {
  "punctuation before attribute names": [
    "a<img and ,onclick=run()>",
    "1<svg or .onload=run()>",
    "x<details then ;ontoggle=run()>",
    "a<img\n,onclick=run()>"
  ],
  "resource attributes outside the previous list": [
    "a<img and srcset=x>",
    "1<meta or http-equiv=refresh>",
    "x<a then ping=x>"
  ],
  "boolean attributes and complete tags": [
    "a<details and open>",
    "1<div or hidden>",
    "x<iframe then srcdoc>",
    "a<SVG AND hidden>",
    "a<math or hidden>"
  ],
  "quoted and slash-separated content": [
    "a<img and title='>'>",
    '1<svg or title="x>y" ,onload=run()>',
    "x<div then hidden / >"
  ],
  "unfinished multiline tags": [
    "a<img\n,onclick=run()",
    "1<svg\nsrcset=x",
    "x<div\n'unfinished",
    "a<img\nhiddenonclick&#61;run()",
    "a<div\nhidden &equals; x"
  ],
  "assignments after logical words": [
    "1<div or .onclick=run()",
    "if x<b then x=1"
  ]
};

for (const [category, cases] of Object.entries(comparisonBypassCases)) {
  test("Security regression: comparisons do not preserve " + category, () => {
    const baseline = loadEngine(baselineHtml());
    const failures = [];
    for (const input of cases) {
      const expected = baseline.sanitize(input);
      assert.match(expected, /\[html-tag-removed\]/, JSON.stringify(input));
      const actual = Engine.sanitizeText(input);
      if (actual !== expected) failures.push({ input, actual, expected });
    }
    assert.deepEqual(failures, []);
  });
}

test("Security: differential check removes every tag removed by baseline d2a6a27", () => {
  const result = compareInputs(baselineHtml(), html);
  assert.ok(result.total >= 50000, "differential corpus should be comprehensive");
  assert.equal(result.regressions, 0, JSON.stringify(result.samples.slice(0, 10), null, 2));
});

test("Security: preserving unfinished comparisons remains linear", () => {
  for (const input of ["a<b\n".repeat(20000), "a<b\n".repeat(20000) + "!", "a<b and c>d ".repeat(10000)]) {
    const start = performance.now();
    Engine.sanitizeText(input, 1000000);
    assert.ok(performance.now() - start < 500);
  }
});

test("Text preservation: ordinary Data labels are not treated as data URLs", () => {
  for (const text of [
    "Data: 2026 annual report",
    "Data: Q4 revenue",
    "see data: later",
    "Big Data: trends",
    "Data:",
    "Data:\n2026 annual report"
  ]) {
    assert.equal(Engine.sanitizeText(text), text, `must preserve ${JSON.stringify(text)}`);
  }
  const card = Engine.generateCard({ ssot: "Data: 2026 annual report" });
  assert.ok(card.markdown.includes("Data: 2026 annual report"));
  assert.ok(!card.markdown.includes("[blocked-scheme]:"));
});

test("Security: data URLs remain neutralized, including split scheme letters", () => {
  for (const text of [
    "data:text/html,hi",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "data:,hello",
    "data:;base64,SGVsbG8=",
    "data:image/png;base64,AAAA",
    "[x](data:text/html,hi)",
    "da\tta:text/html,x",
    "data : text/html,hi",
    "data: text/html,hi",
    "DATA:TEXT/HTML,<script>alert(1)</script>",
    "data:application/javascript,alert(1)",
    "data:text/plain,hello",
    "data:image/svg+xml,<svg onload=alert(1)>",
    "data:\ntext/html,hi",
    "data:text%2Fhtml,hi"
  ]) {
    const out = Engine.sanitizeText(text);
    assert.ok(out.includes("[blocked-scheme]:"), `must neutralize ${JSON.stringify(text)} -> ${JSON.stringify(out)}`);
    assert.ok(!/\bdata\s*:/i.test(out.replace(/\[blocked-scheme\]:/g, "")), `data scheme left in ${JSON.stringify(out)}`);
  }
  assert.equal(Engine.sanitizeText("javascript:alert(1)"), "[blocked-scheme]:alert(1)");
  assert.equal(Engine.sanitizeText("metadata: keep"), "metadata: keep");
});

test("Security: Markdown entity and backslash encodings do not preserve data URLs", () => {
  for (const text of [
    "[x](data:text&#47;html&#44;hello)",
    "[x](data:text&sol;html&#x2c;hello)",
    "[x](data:&#116;ext/html&#44;hello)",
    "[x](data:\\,hello)",
    "[x](data:&#44;hello)",
    "[x](data:&comma;hello)",
    "[x](data:\\;base64,aGVsbG8=)",
    "![x](data:image&#47;png&#59;base64,AAAA)",
    "[x][r]\n\n[r]: data:text&#47;html&#44;hello",
    "[x](data:text\\/html,hello)"
  ]) {
    const out = Engine.sanitizeText(text);
    assert.ok(out.includes("[blocked-scheme]:"), `must neutralize ${JSON.stringify(text)} -> ${JSON.stringify(out)}`);
  }
  assert.equal(Engine.sanitizeText("Data: meet on Monday, then Tuesday"), "Data: meet on Monday, then Tuesday");
});
