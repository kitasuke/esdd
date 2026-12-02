// The method documents describe the checks and formats the code enforces. These tests keep the two from
// drifting apart: check tables against the check ids the code reports, the YAML examples in the docs
// against the parsers, the documented commands against the CLI, and every relative link and anchor.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { describe, expect, it } from "vitest";
import { PLAN_CHECKS, parsePlan } from "./plan.ts";
import { parseManualRuns } from "./trace.ts";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** The check ids in the first column of a document's "## Checks" table, in order */
function checkTable(doc: string): string[] {
  const section = read(doc).split(/^## Checks\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  return [...section.matchAll(/^\| ([a-z][a-z0-9-]*) \|/gm)].map((m) => m[1]!).filter((id) => id !== "check");
}

/** The fenced code blocks of a document with the given info string */
function codeBlocks(doc: string, lang: string): string[] {
  // a fence may be indented under a list item (as in the skills' steps)
  return [...read(doc).matchAll(new RegExp("^[ \\t]*```" + lang + "\\n([\\s\\S]*?)^[ \\t]*```", "gm"))].map((m) => m[1]!);
}

describe("docs: check tables match the checks the code reports", () => {
  it("test-plan.md lists every plan check, in the code's order", () => {
    expect(checkTable("docs/test-plan.md").filter((id) => id.startsWith("plan-"))).toEqual([...PLAN_CHECKS]);
  });

  it("trace.md lists every trace and tag check the trace reports", () => {
    const reported = new Set([...read("src/trace.ts").matchAll(/check: "((?:trace|tag)-[a-z-]+)"/g)].map((m) => m[1]!));
    expect(new Set(checkTable("docs/trace.md"))).toEqual(reported);
  });

  it("test-plan.md names trace-plan, which trace.md also lists", () => {
    expect(checkTable("docs/test-plan.md")).toContain("trace-plan");
    expect(checkTable("docs/trace.md")).toContain("trace-plan");
  });

  it("every plan check, and trace-plan, has a test that names it", () => {
    const tests = read("src/plan.test.ts");
    for (const id of [...PLAN_CHECKS, "trace-plan"]) expect(tests, `${id} has no test`).toContain(`"${id}"`);
  });
});

describe("docs: every check has a reason in the register", () => {
  const REASONS = ["method", "input", "must-not-slip", "recurred", "unproven"];
  /**
   * The check ids the code reports: `check: "<id>"` literals, ids passed first to the err / warn helpers,
   * the plan checks, and routing's add("<id>"), which reports routing-<id>
   */
  function reportedChecks(): Set<string> {
    const ids = new Set<string>(PLAN_CHECKS);
    for (const file of readdirSync(join(root, "src"))) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const text = read(`src/${file}`);
      for (const m of text.matchAll(/check:\s*"([a-z][a-z0-9-]*)"/g)) ids.add(m[1]!);
      for (const m of text.matchAll(/\b(?:err|warn)\(\s*"([a-z][a-z0-9]*-[a-z0-9-]+)",/g)) ids.add(m[1]!);
      if (file === "routing.ts") for (const m of text.matchAll(/\badd\(\s*"([a-z-]+)"/g)) ids.add(`routing-${m[1]!}`);
    }
    return ids;
  }
  const rows = () => {
    const section = read("docs/checks.md").split(/^## Register\s*$/m)[1] ?? "";
    return [...section.matchAll(/^\| ([a-z][a-z0-9-]*) \| ([a-z-]+) \| ([^|]*)\| ([^|]*)\|$/gm)]
      .filter((m) => m[1] !== "check")
      .map((m) => ({ check: m[1]!, reason: m[2]!, source: m[4]!.trim() }));
  };

  it("lists exactly the checks the code reports", () => {
    expect(new Set(rows().map((r) => r.check))).toEqual(reportedChecks());
  });

  it("gives each check a known reason, and a source for a recurred one", () => {
    for (const r of rows()) {
      expect(REASONS, r.check).toContain(r.reason);
      if (r.reason === "recurred") expect(r.source, r.check).not.toBe("");
    }
  });
});

describe("docs: the YAML examples in test-plan.md parse", () => {
  const blocks = codeBlocks("docs/test-plan.md", "yaml");

  it("the plan format example is a valid plan", () => {
    const format = blocks.find((b) => b.startsWith("plan:"));
    expect(format).toBeDefined();
    expect(parsePlan(format!).findings).toEqual([]);
  });

  it("the manual run example is a valid record", () => {
    const runs = blocks.find((b) => b.startsWith("manual_runs:"));
    expect(runs).toBeDefined();
    expect(parseManualRuns(runs!, "docs/test-plan.md")).toHaveLength(1);
  });
});

describe("docs: the commands in test-plan.md run clean", () => {
  const commands = codeBlocks("docs/test-plan.md", "bash")
    .flatMap((b) => b.replace(/\\\n\s*/g, "").split("\n"))
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter((line) => line.startsWith("npm run check -- "));

  it("finds the documented commands", () => {
    expect(commands.length).toBeGreaterThanOrEqual(3);
  });

  it.each(commands)("%s", (command) => {
    const args = command.slice("npm run check -- ".length).split(/\s+/);
    const run = spawnSync(process.execPath, ["src/cli.ts", ...args], { cwd: root, encoding: "utf8" });
    expect(run.status, run.stdout + run.stderr).toBe(0);
  });
});

/** GitHub's heading anchor: lowercase, punctuation dropped (hyphens and underscores kept), spaces to hyphens */
function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-_ ]/gu, "")
    .replace(/ /g, "-");
}

describe("docs: relative links and anchors resolve", () => {
  const docs = [
    "README.md",
    ...readdirSync(join(root, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`),
    ...readdirSync(join(root, "skills"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `skills/${e.name}/SKILL.md`),
  ];
  const anchors = new Map<string, Set<string>>();
  const anchorsOf = (path: string) => {
    if (!anchors.has(path)) {
      const text = read(path).replace(/^```[\s\S]*?^```/gm, "");
      anchors.set(path, new Set([...text.matchAll(/^#+ (.+)$/gm)].map((m) => anchorOf(m[1]!))));
    }
    return anchors.get(path)!;
  };

  it.each(docs)("%s", (doc) => {
    const broken: string[] = [];
    const text = read(doc).replace(/^```[\s\S]*?^```/gm, "");
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(target!)) continue;
      const [path, anchor] = target!.split("#");
      const file = path ? normalize(join(dirname(doc), path)) : doc;
      if (!existsSync(join(root, file))) broken.push(`${target} (no such file)`);
      else if (anchor && file.endsWith(".md") && !anchorsOf(file).has(anchor)) broken.push(`${target} (no such heading)`);
    }
    expect(broken).toEqual([]);
  });
});

describe("docs: skills", () => {
  const skills = readdirSync(join(root, "skills"), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);

  it.each(skills)("%s has a name matching its directory and a description", (skill) => {
    const front = read(`skills/${skill}/SKILL.md`).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
    expect(front.match(/^name: (.+)$/m)?.[1]).toBe(skill);
    expect(front.match(/^description: (.+)$/m)?.[1]?.length ?? 0).toBeGreaterThan(80);
  });

  it("skills/README.md and the README list every skill", () => {
    for (const skill of skills) {
      expect(read("skills/README.md")).toContain(`](${skill}/SKILL.md)`);
      expect(read("README.md")).toContain(`](skills/${skill}/SKILL.md)`);
    }
  });

  it.each(skills)("%s runs only options the CLI has", (skill) => {
    const known = new Set([...read("src/cli.ts").matchAll(/a === "(--[a-z-]+)"/g)].map((m) => m[1]!));
    const used = codeBlocks(`skills/${skill}/SKILL.md`, "bash")
      .join("\n")
      .split("\n")
      .filter((line) => /npm run check|node src\/cli\.ts|^\s+--/.test(line))
      .flatMap((line) => [...line.matchAll(/(?:^|\s)(--[a-z][a-z-]*)/g)].map((m) => m[1]!));
    expect(used.filter((o) => !known.has(o))).toEqual([]);
  });
});
