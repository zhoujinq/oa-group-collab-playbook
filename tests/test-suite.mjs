import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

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
