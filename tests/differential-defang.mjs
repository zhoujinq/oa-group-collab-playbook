import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ROOT = path.resolve(import.meta.dirname, "..");

function normalize(value) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n")
    .replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "");
}

export function loadEngine(html, tracing = false) {
  const match = html.match(/<script\s+id="oa-engine">([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain the engine");
  let source = match[1];
  const trace = { calls: [], ranges: [] };
  if (tracing) {
    const deletion = "out += str.slice(last, mm.index) + replacement;";
    assert.ok(source.includes(deletion));
    source = source.replace(deletion, deletion + "\n      globalThis.trace.ranges.push([mm.index, end]);");
    const start = /function defangTags\([^\n]+\) \{\n\s*let out = "";/;
    assert.match(source, start);
    source = source.replace(start, (m) => m + "\n      globalThis.trace.ranges = [];");
    const finish = "return out + str.slice(last);";
    assert.ok(source.includes(finish));
    source = source.replace(finish,
      "globalThis.trace.calls.push({ input: str, ranges: globalThis.trace.ranges, replacement });\n      " + finish);
  }
  const sandbox = { globalThis: { trace } };
  sandbox.window = sandbox.globalThis;
  vm.runInNewContext(source, sandbox);
  const engine = sandbox.globalThis.OACollabEngine;
  return {
    sanitize: (text) => engine.sanitizeText(text, 1000000),
    trace(text) {
      trace.calls = [];
      const output = engine.sanitizeText(text, 1000000);
      const original = normalize(text);
      const removed = new Uint8Array(original.length);
      let mapped = original;
      let mapping = Array.from({ length: original.length }, (_, i) => i);
      for (const call of trace.calls) {
        if (call.input !== mapped) {
          // The only transformation between defanging passes is comment removal.
          let next = "";
          let nextMap = [];
          let pos = 0;
          for (const m of mapped.matchAll(/<!--[\s\S]*?(?:-->|$)/g)) {
            next += mapped.slice(pos, m.index) + "[html-tag-removed]";
            nextMap.push(...mapping.slice(pos, m.index));
            for (let k = 0; k < "[html-tag-removed]".length; k++) nextMap.push(-1);
            for (const i of mapping.slice(m.index, m.index + m[0].length)) {
              if (i >= 0) removed[i] = 1;
            }
            pos = m.index + m[0].length;
          }
          next += mapped.slice(pos);
          nextMap.push(...mapping.slice(pos));
          assert.equal(next, call.input, "trace must follow sanitization passes");
          mapped = next;
          mapping = nextMap;
        }
        let next = "";
        const nextMap = [];
        let pos = 0;
        for (const [from, to] of call.ranges) {
          next += mapped.slice(pos, from) + call.replacement;
          for (let k = pos; k < from; k++) nextMap.push(mapping[k]);
          for (let k = 0; k < call.replacement.length; k++) nextMap.push(-1);
          for (let k = from; k < to; k++) {
            if (mapping[k] >= 0) removed[mapping[k]] = 1;
          }
          pos = to;
        }
        next += mapped.slice(pos);
        for (let k = pos; k < mapped.length; k++) nextMap.push(mapping[k]);
        mapped = next;
        mapping = nextMap;
      }
      return { original, removed, output };
    }
  };
}

export function baselineHtml() {
  return fs.readFileSync(path.join(ROOT, "tests", "fixtures", "defang-baseline-d2a6a27.html"), "utf8");
}

export const plainComparisons = [
  "a<b", "x > 3", "1<i", "a<b\nnext line", "x<y && a<b", "a<b \t\nnext",
  "a<b and c>d", "a<b or c>d", "if a<b then x=1", "x<a and y>z", "a<b AND c>d",
  "if a<b then", "when x<p do y", "x<i think", "x<y && y>z", "x<b && b>z",
  "a < b", "x < y > z", "<3", "<YYYY-MM-DD HH:MM (UTC+8)>", "<负责人>",
  "<项目/专项名称>", "<user-name>", "x<my-var and my-var>z"
];

export function generateInputs() {
  const inputs = new Set();
  const prefixes = ["", "a<", "1<", "x<", "_<", ")<", "a</"];
  const names = [
    "b", "img", "div", "details", "a", "svg", "math", "script",
    "custom-element", "IMG", "SVG", "MATH", "DIV", "Custom-Element",
    "unknown", "YYYY-MM-DD"
  ];
  const attrs = [
    "", "hidden", "and", "or", "then", "and c", "or c", "then x",
    "onclick=run()", "onerror=run()", "ONTOGGLE=run()",
    "onclick='run()'", 'onclick="run()"', 'title="x>y"', "title='x>y'",
    "href=x", "src=x", "xlink:href=x", "style=color:red",
    "1 onclick=run()", ".onclick=run()", ",onclick=run()", ";onclick=run()",
    ":onclick=run()", "@onclick=run()", "!onclick=run()", "?onclick=run()",
    "-onclick=run()", "(onclick)=run()", "=onclick", '"onclick=run()"',
    "'onclick'=run()", "onclick = run()", "onclick\t=\nrun()",
    "onclick&#61;run()", "onclick&equals;run()", "&#111;nclick=run()",
    "&#x6f;nclick=run()", "onclick&amp;#61;run()", "title=&quot;x&quot;",
    "and onclick=run()", "and .onclick=run()", "and ,onclick=run()",
    "and hidden", "or details", "then x=1", "and c onclick=run()",
    'and title="x>y"', "and 'x", 'or "x', "and /", "and xlink:href=x",
    "onfocus", "autofocus", "and \u0001onclick=run()", "and on\u200bclick=run()",
    "<img src=x", "and <img src=x", "and c <svg onload=run()"
  ];
  const separators = [" ", "\t", "\n", "/", "/ ", " /\n", "\n\t", "\r\n", "\u00a0"];
  const endings = [">", "", "\nnext", "/>", ">tail"];

  for (const prefix of ["a<", "1<", "x<"]) {
    for (const name of names) {
      for (const attr of attrs) {
        for (const sep of [" ", "/", "\n"]) {
          for (const ending of [">", ""]) {
            inputs.add(prefix + name + sep + attr + ending);
          }
        }
      }
      for (const ending of endings) inputs.add(prefix + name + ending);
    }
  }

  for (const prefix of prefixes) {
    for (const name of ["b", "svg", "math", "custom-element", "DIV"]) {
      for (const sep of separators) {
        for (const attr of attrs) {
          inputs.add(prefix + name + sep + attr + ">");
          inputs.add(prefix + name + sep + attr + "\nnext");
        }
      }
    }
  }

  for (const prefix of ["a<", "1<", "x<"]) {
    for (const word of ["and", "or", "then", "AND"]) {
      for (const sep of [" ", "\n", "\t"]) {
        for (const attr of attrs) {
          for (const quote of ["", "'", '"']) {
            inputs.add(prefix + "b" + sep + word + " " + quote + attr + ">");
          }
          inputs.add(prefix + "b" + sep + word + " " + attr);
        }
        for (const next of ["next", "hidden>tail", ".onclick=run()>tail", ",hidden>tail", "\nnext", "<div hidden>", "[html-tag-removed]"]) {
          inputs.add(prefix + "svg" + sep + next);
          inputs.add(prefix + "math\n" + word + next);
        }
      }
    }
  }

  for (const text of plainComparisons) {
    inputs.add(text);
    for (const extra of ["<b>", "<img src=x>", "<svg/onload=run()>", "<custom-element id=x>", "</math>", "<!--comment-->"]) {
      inputs.add(text + " " + extra);
      inputs.add(extra + text);
      inputs.add(text + "\n" + extra);
    }
  }

  // Deterministic mixed inputs exercise interactions between successive passes.
  let seed = 88;
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
  const tokens = [
    "a", "1", "x", "<", ">", "/", " ", "\n", "\t", "=", "'", '"', ".", ",", ";",
    "<b", "<img", "<svg", "<math", "<SCRIPT", "<custom-element", "</div",
    " and ", " or ", " then ", "hidden", "onclick=run()", ".onclick=run()",
    "&#61;", "<user-name>", "<!--", "-->", "\u0000"
  ];
  for (let i = 0; i < 10000; i++) {
    let text = ["a<", "1<", "x<"][random(3)];
    const length = 2 + random(12);
    for (let j = 0; j < length; j++) text += tokens[random(tokens.length)];
    inputs.add(text);
  }
  return [...inputs];
}

// The only intentional difference is an unfinished comparison whose remaining
// text cannot close a tag or introduce attributes.
function allowedPreservedFragment(text, start) {
  if (start < 1 || text[start] !== "<" || !/[A-Za-z0-9_]/.test(text[start - 1])) return false;
  const m = /^<[A-Za-z][A-Za-z0-9_]*(.*)$/s.exec(text.slice(start));
  if (!m) return false;
  const rest = m[1];
  if (rest && !/^[ \t\n]/.test(rest)) return false;
  return /^[\p{L}\p{M}\p{N}_ \t\n]*$/u.test(rest);
}

export function compareInputs(baseHtml, candidateHtml, inputs = generateInputs()) {
  const base = loadEngine(baseHtml, true);
  const candidate = loadEngine(candidateHtml, true);
  const stats = { total: inputs.length, baselineChanged: 0, preserved: 0, regressions: 0, samples: [] };
  for (const input of inputs) {
    const b = base.trace(input);
    const c = candidate.trace(input);
    assert.equal(b.original, c.original);
    if (b.removed.some(Boolean)) stats.baselineChanged++;
    let preserved = false;
    let regression = false;
    for (let i = 0; i < b.removed.length; i++) {
      if (!b.removed[i] || c.removed[i]) continue;
      let allowed = false;
      const opening = b.original.lastIndexOf("<", i);
      if (opening !== -1 && allowedPreservedFragment(b.original, opening)) {
        const name = /^<[A-Za-z][A-Za-z0-9_]*/.exec(b.original.slice(opening));
        const end = opening + name[0].length;
        allowed = i < end || /^[ \t\n]$/.test(b.original[i]);
      }
      if (allowed) preserved = true;
      else {
        regression = true;
        break;
      }
    }
    if (regression) {
      stats.regressions++;
      if (stats.samples.length < 100 || process.env.DIFF_REPORT) {
        stats.samples.push({ input, base: b.output, candidate: c.output });
      }
    } else if (preserved) stats.preserved++;
  }
  return stats;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const candidatePath = process.argv[2] || path.join(ROOT, "index.html");
  const result = compareInputs(baselineHtml(), fs.readFileSync(candidatePath, "utf8"));
  if (process.env.DIFF_REPORT) fs.writeFileSync(process.env.DIFF_REPORT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, samples: result.samples.slice(0, 30) }, null, 2));
  if (result.regressions) process.exitCode = 1;
}
