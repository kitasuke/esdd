import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { parseIR } from "./parse.ts";
import { irVersion, type PlanContext, parsePlan, plannedNodes, renderChecklist, resolveCases, routingWorkOf, runPlanChecks, tracePlan, unknownCaseNodes } from "./plan.ts";
import { checkTagCoverage, type Layer, parseJUnit, parseManualRuns, parseOutcomeMarkers, runTrace, type TestCaseResult } from "./trace.ts";
import type { Finding, Model } from "./types.ts";

const examples = join(import.meta.dirname, "../examples");
const read = (name: string) => readFileSync(join(examples, name), "utf8");

function model(source: string): Model {
  const { model, findings } = parseIR(source);
  if (!model) throw new Error(findings.map((f) => f.message).join("; "));
  return model;
}
const orderCancel = () => model(read("order-cancel.usecase.yaml"));
/** The example's context: trace.yaml's untested and the routing file's work */
const exampleContext = (): PlanContext => ({
  untested: parse(read("order-cancel.trace.yaml")).untested,
  routingWork: routingWorkOf(parse(read("order-cancel.routing.yaml"))),
});

/** The example plan, edited by `edit` */
function examplePlan(edit: (doc: Record<string, any>) => void = () => {}): string {
  const doc = parse(read("order-cancel.plan.yaml"));
  edit(doc);
  return stringify(doc);
}

function check(source: string, m: Model = orderCancel(), ctx: PlanContext = exampleContext()): Finding[] {
  const { doc, findings } = parsePlan(source);
  if (!doc) return findings;
  return [...findings, ...runPlanChecks(doc, m, ctx)];
}

const messages = (fs: Finding[], check: string, level: Finding["level"] = "error") =>
  fs.filter((f) => f.level === level && f.check === check).map((f) => f.message);

describe("plan: the bundled example", () => {
  it("passes every check", () => {
    expect(check(read("order-cancel.plan.yaml"))).toEqual([]);
  });

  it("gives a test of its own to scenarios, rule cases and races; not to transitions a scenario walks", () => {
    expect(plannedNodes(orderCancel()).map((n) => n.id)).toEqual([
      "SC-001",
      "SC-002",
      "SC-003",
      "RULE-001-c1",
      "RULE-001-c2",
      "RACE-PLACED-pack-cancel",
      "RACE-PLACED-pack-cancel-outcome",
      "RACE-PACKED-hand_over-cancel",
      "RACE-PACKED-hand_over-cancel-outcome",
    ]);
  });
});

describe("plan: the method's routing is derived", () => {
  const routed = (ctx: PlanContext = {}) =>
    resolveCases(orderCancel(), undefined, ctx).map((c) => `${c.node} ${c.layer}`);

  it("routes every node by the method with no plan at all", () => {
    expect(routed()).toEqual([
      "SC-001 integration",
      "SC-001 e2e",
      "SC-002 integration",
      "SC-002 e2e",
      "SC-003 integration",
      "RULE-001-c1 unit",
      "RULE-001-c2 unit",
      "RACE-PLACED-pack-cancel backend",
      "RACE-PLACED-pack-cancel-outcome integration",
      "RACE-PACKED-hand_over-cancel backend",
      "RACE-PACKED-hand_over-cancel-outcome integration",
    ]);
  });

  it("leaves out the nodes trace.yaml declares untested", () => {
    expect(routed({ untested: { "RACE-PLACED-pack-cancel": "no backend yet" } })).not.toContain("RACE-PLACED-pack-cancel backend");
  });

  it("routes the rule cases of a server-kept rule to backend", () => {
    const ir = parse(read("order-cancel.usecase.yaml"));
    ir.rules[0].kind = "never";
    ir.rules[0].property = "a canceled order is never charged twice";
    const cases = resolveCases(model(stringify(ir)), undefined).filter((c) => c.node.startsWith("RULE-"));
    expect(cases.map((c) => c.layer)).toEqual(["backend", "backend"]);
  });

  it("warns on a case that only repeats the method's routing", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-003", layer: "integration" })));
    expect(messages(fs, "plan-redundant", "warn")).toEqual([
      "cases[4] SC-003: the method already routes it to integration; write a case only to add a decision (priority, level, environment)",
    ]);
  });

  it("lets a case annotate a routed node without the warn", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-003", layer: "integration", priority: "low" })));
    expect(fs).toEqual([]);
  });
});

describe("plan: schema", () => {
  it("rejects keys that restate behavior", () => {
    const fs = check(examplePlan((d) => (d.cases[0].expected = 'the order status shows "Delivered"')));
    expect(messages(fs, "plan-schema")).toEqual([
      "cases[0].expected: a plan does not restate behavior — the steps and expected results come from the IR node the case names",
    ]);
  });

  it("sends excluded to trace.yaml", () => {
    const fs = check(examplePlan((d) => (d.excluded = { "SC-003": "slow" })));
    expect(messages(fs, "plan-schema")).toEqual([
      "excluded: a node that gets no test is declared in trace.yaml's untested, the one place the trace reads it",
    ]);
  });

  it("rejects an unknown layer and priority", () => {
    const fs = check(
      examplePlan((d) => {
        d.cases[0].layer = "smoke";
        d.cases[1].priority = "urgent";
      }),
    );
    expect(messages(fs, "plan-schema")).toEqual([
      'cases[0]: layer "smoke" is not one of unit | backend | integration | e2e | manual',
      'cases[1]: priority "urgent" is not one of high | medium | low',
    ]);
  });

  it("asks a manual case for its reason, and keeps reason to manual cases", () => {
    const fs = check(
      examplePlan((d) => {
        delete d.cases[2].reason;
        d.cases[0].reason = "because";
      }),
    );
    expect(messages(fs, "plan-manual")).toEqual([
      "cases[2] SC-003: a manual case needs a reason — which observation no automated layer can make",
    ]);
    expect(messages(fs, "plan-schema")).toEqual(["cases[0] SC-001: reason belongs to manual cases only"]);
  });

  it("warns on a pending marker in a reason", () => {
    const fs = check(examplePlan((d) => (d.cases[2].reason = "TBD(Q1): who reviews the wording")));
    expect(messages(fs, "plan-pending", "warn")).toEqual(["cases[2] SC-003: the reason carries TBD"]);
  });

  it("keeps level to integration cases", () => {
    const fs = check(examplePlan((d) => (d.cases[0].level = "state_machine")));
    expect(messages(fs, "plan-schema")).toEqual(["cases[0] SC-001: level belongs to integration cases only"]);
  });
});

describe("plan: nodes", () => {
  it("rejects a plan for another usecase", () => {
    const fs = check(examplePlan((d) => (d.plan = "UC-OTHER-001")));
    expect(messages(fs, "plan-usecase")).toEqual(["plan names UC-OTHER-001, but the IR is UC-ORDER-CANCEL-001"]);
  });

  it("rejects a node the IR does not have", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-009", layer: "manual", reason: "x" })));
    expect(messages(fs, "plan-node")).toEqual(["cases[4] SC-009: no node SC-009 in UC-ORDER-CANCEL-001 (nor an impact entry)"]);
  });

  it("rejects a case for an outcome, and for a transition a scenario walks", () => {
    const fs = check(
      examplePlan((d) => {
        d.cases.push({ node: "T-PLACED-cancel-o1", layer: "manual", reason: "x" });
        d.cases.push({ node: "T-PLACED-cancel", layer: "manual", reason: "x" });
      }),
    );
    expect(messages(fs, "plan-node")).toEqual([
      "cases[4] T-PLACED-cancel-o1: an outcome is asserted inside the test of its transition or scenario (by a marker), not by a case of its own",
      "cases[5] T-PLACED-cancel: T-PLACED-cancel is confirmed by the test of SC-002, which walks it",
    ]);
  });

  it("rejects the same node routed to the same layer twice", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-001", layer: "e2e", priority: "low" })));
    expect(messages(fs, "plan-duplicate")).toEqual(["cases[4] SC-001: SC-001 is routed to e2e twice"]);
  });

  it("rejects a case for a node trace.yaml declares untested", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "RACE-PLACED-pack-cancel", layer: "backend", priority: "high" })));
    expect(messages(fs, "plan-untested")).toEqual([
      "cases[4] RACE-PLACED-pack-cancel: RACE-PLACED-pack-cancel is declared untested in trace.yaml, and also has a case",
    ]);
  });
});

describe("plan: layers", () => {
  it("keeps e2e to critical scenarios", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-003", layer: "e2e" })));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[4] SC-003: e2e carries critical scenarios only — mark the scenario critical in the IR, or leave it to integration",
    ]);
  });

  it("keeps rule cases on their layer", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "RULE-001", layer: "integration" })));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[4] RULE-001: RULE-001-c1 becomes a pure function and its unit test (not integration)",
      "cases[4] RULE-001: RULE-001-c2 becomes a pure function and its unit test (not integration)",
    ]);
  });

  it("keeps a race winner off integration and e2e", () => {
    const fs = check(read("order-cancel.plan.yaml").replace("cases:", "cases:\n  - { node: RACE-PLACED-pack-cancel, layer: integration }"), orderCancel(), {
      ...exampleContext(),
      untested: {},
    });
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[0] RACE-PLACED-pack-cancel: a race is confirmed at unit / backend, not integration",
    ]);
  });

  it("asks a node with no layer left after omitted_layers for a case or an untested declaration", () => {
    const fs = check(examplePlan((d) => (d.omitted_layers = { unit: "rules are not extracted on this client" })));
    expect(messages(fs, "plan-coverage")).toEqual([
      'RULE-001-c1 (rule case: cancellation fee: "cancellation before packing (PLACED)" → cancellation fee is $0) has no layer left after omitted_layers — give it a case, or declare it untested in trace.yaml',
      'RULE-001-c2 (rule case: cancellation fee: "cancellation after packing (PACKED)" → show the fee notice "Cancellations after packing incur a handling fee") has no layer left after omitted_layers — give it a case, or declare it untested in trace.yaml',
    ]);
  });

  it("moves critical scenarios to manual when e2e is left out", () => {
    const fs = check(
      examplePlan((d) => {
        d.omitted_layers = { e2e: "this client has no end-to-end environment yet" };
        d.cases = d.cases.filter((c: { layer: string }) => c.layer !== "e2e");
      }),
    );
    expect(messages(fs, "plan-layer")).toEqual([
      "SC-001: e2e is omitted, so the critical scenario gets a manual case",
      "SC-002: e2e is omitted, so the critical scenario gets a manual case",
    ]);
  });

  it("rejects a case on a layer the project leaves out", () => {
    const fs = check(examplePlan((d) => (d.omitted_layers = { e2e: "no end-to-end environment yet" })));
    expect(messages(fs, "plan-layer")).toContain("cases[0] SC-001: routed to e2e, which omitted_layers leaves out");
  });

  it("rejects declaring a critical scenario untested", () => {
    const fs = check(read("order-cancel.plan.yaml"), orderCancel(), { ...exampleContext(), untested: { "SC-001": "slow" } });
    expect(messages(fs, "plan-untested")).toContain("SC-001: a critical scenario cannot be declared untested");
  });
});

describe("plan: impact", () => {
  it("asks every impact entry for a case", () => {
    const fs = check(examplePlan((d) => (d.cases = d.cases.filter((c: { node: string }) => c.node !== "IMP-001"))));
    expect(messages(fs, "plan-coverage")).toEqual(["IMP-001 (impact) has no case"]);
  });

  it("accepts an inline entry next to a routing file, for a surface with no work item", () => {
    const fs = check(
      examplePlan((d) => {
        d.impact.push({ id: "IMP-002", surface: "returns list", basis: "code", evidence: "web/returns/List.tsx:12", check: "a canceled order is not listed" });
        d.cases.push({ node: "IMP-002", layer: "integration", priority: "low" });
      }),
    );
    expect(fs).toEqual([]);
  });

  it("rejects repeating what the routing work item records", () => {
    const fs = check(examplePlan((d) => (d.impact[0].surface = "order history")));
    expect(messages(fs, "plan-schema")).toEqual(["impact[0].surface: the routing work item already records it; name it once, there"]);
  });

  it("rejects a work id the routing file lacks, and server work", () => {
    expect(messages(check(examplePlan((d) => (d.impact[0].work = "W9"))), "plan-impact")).toEqual([
      "IMP-001: no work item W9 in the routing file",
    ]);
    expect(messages(check(examplePlan((d) => (d.impact[0].work = "W2"))), "plan-impact")).toEqual([
      "IMP-001: W2 is backend work, not a client surface a person or a test can look at",
    ]);
  });

  it("accepts an inline entry when there is no routing file", () => {
    const fs = check(
      examplePlan((d) => {
        delete d.routing;
        d.impact[0] = { id: "IMP-001", surface: "order history", basis: "spec", evidence: "SC-002", check: "listed" };
      }),
      orderCancel(),
      { untested: exampleContext().untested },
    );
    expect(fs).toEqual([]);
  });
});

describe("plan: checklist", () => {
  const checklist = () => {
    const { doc } = parsePlan(read("order-cancel.plan.yaml"));
    return renderChecklist(orderCancel(), doc, exampleContext());
  };

  it("puts manual cases first, with steps rendered by walking the scenario path in the IR", () => {
    const text = checklist();
    expect(text.indexOf("## Manual")).toBeLessThan(text.indexOf("## Impact"));
    expect(text.indexOf("## Impact")).toBeLessThan(text.indexOf("## Automated"));
    expect(text).toContain(
      [
        "- [ ] `UC-ORDER-CANCEL-001__SC-003` cancellation after packing completes with a fee notice (staging)",
        "  - Why manual: the fee notice wording is reviewed by support before release; no automated layer judges whether it reads clearly",
        "  - Given: one packed order exists",
        '  - 1. staff: pack the order → Packed — the order status shows "Packed"',
        '  - 2. customer: cancel the order → Canceled — the order status shows "Canceled"; the cancellation fee notice is shown (RULE-001)',
      ].join("\n"),
    );
  });

  it("renders an impact entry with its tag, and the way back to the spec through routing", () => {
    expect(checklist()).toContain(
      [
        "- [ ] `UC-ORDER-CANCEL-001__IMP-001` web: the order history list shows canceled orders — manual (medium, staging)",
        "  - Check: a canceled order is listed with the status Canceled",
        "  - Why manual: the order history screen is not among the generated example's screens, so no automated test drives it",
        "  - Found by routing: W6 (from R2 The order list shows the cancelled state) — web/account/OrderHistory.tsx:18 (status column reads OrderStatus)",
      ].join("\n"),
    );
  });

  it("lists automated cases as tags per layer, and the untested nodes from trace.yaml", () => {
    const text = checklist();
    expect(text).toContain("- unit: `UC-ORDER-CANCEL-001__RULE-001-c1`, `UC-ORDER-CANCEL-001__RULE-001-c2`");
    expect(text).toContain(
      "- `UC-ORDER-CANCEL-001__RACE-PLACED-pack-cancel` — the winner is decided by the backend; this example has no backend to test",
    );
    expect(text).not.toContain("- backend:");
  });

  it("names a manual case whose node the IR does not have, and renders the rest without it", () => {
    const { doc } = parsePlan(examplePlan((d) => d.cases.push({ node: "SC-099", layer: "manual", reason: "typo of SC-003" })));
    expect(unknownCaseNodes(orderCancel(), doc, exampleContext())).toEqual(["SC-099"]);
    expect(renderChecklist(orderCancel(), doc, exampleContext())).not.toContain("SC-099");
  });

  it("renders the method's routing alone when there is no plan", () => {
    const text = renderChecklist(orderCancel(), undefined);
    expect(text).not.toContain("## Manual");
    expect(text).toContain("- backend: `UC-ORDER-CANCEL-001__RACE-PLACED-pack-cancel`, `UC-ORDER-CANCEL-001__RACE-PACKED-hand_over-cancel`");
  });
});

describe("plan: tied to the IR version", () => {
  it("ties the plan to every source's version, so a revised design doc makes it stale", () => {
    const ir = parse(read("order-cancel.usecase.yaml"));
    ir.source.sources = [{ spec: "https://example.com/design", version: "d1", label: "design doc" }];
    const m = model(stringify(ir));
    expect(irVersion(m)).toBe("v1 + d1");
    expect(messages(check(read("order-cancel.plan.yaml"), m), "plan-stale")).toEqual([
      "the plan was decided against IR version v1, but the IR is v1 + d1: review each case against the IR diff, then set ir_version",
    ]);
    expect(check(examplePlan((d) => (d.ir_version = "v1 + d1")), m)).toEqual([]);
  });

  it("fails when the IR changed since the plan was decided", () => {
    const ir = parse(read("order-cancel.usecase.yaml"));
    ir.source.version = "v2";
    expect(messages(check(read("order-cancel.plan.yaml"), model(stringify(ir))), "plan-stale")).toEqual([
      "the plan was decided against IR version v1, but the IR is v2: review each case against the IR diff, then set ir_version",
    ]);
  });

  it("asks for ir_version when the IR has a version", () => {
    expect(messages(check(examplePlan((d) => delete d.ir_version)), "plan-stale")).toEqual([
      'record ir_version: "v1", the IR version these decisions were made against',
    ]);
  });

  it("warns when the IR has no version to tie the plan to", () => {
    const ir = parse(read("order-cancel.usecase.yaml"));
    delete ir.source.version;
    expect(messages(check(read("order-cancel.plan.yaml"), model(stringify(ir))), "plan-stale", "warn")).toEqual([
      "the IR has no source.version, so the plan cannot be tied to the behavior it was decided against",
    ]);
  });
});

describe("plan: the trace follows the plan", () => {
  /** The example's results, read as the CLI reads them: test cases and outcome markers */
  const results = (): TestCaseResult[] =>
    (["unit", "integration", "e2e"] as Layer[]).flatMap((layer) => {
      const xml = read(`order-cancel.${layer}-results.xml`);
      return [...parseJUnit(xml, layer, layer), ...parseOutcomeMarkers(xml, layer, layer)];
    });
  const manual = () => parseManualRuns(read("order-cancel.manual-runs.yaml"), "manual-runs.yaml");
  const trace = (rs: TestCaseResult[], edit: (doc: Record<string, any>) => void = () => {}) => {
    const m = orderCancel();
    const { doc } = parsePlan(examplePlan(edit));
    const traceDoc = parse(read("order-cancel.trace.yaml"));
    return runTrace(m, rs, traceDoc, undefined, tracePlan(m, doc!, exampleContext()));
  };

  it("closes every planned layer with the example's results and manual runs", () => {
    const { rows, findings } = trace([...results(), ...manual()]);
    expect(findings.filter((f) => f.level === "error")).toEqual([]);
    expect(rows.find((r) => r.node === "SC-003")).toMatchObject({ planned: ["integration", "manual"], layers: { integration: "Green", manual: "Green" } });
    expect(rows.find((r) => r.node === "IMP-001")).toMatchObject({ kind: "impact", verdict: "Green" });
  });

  it("reports a planned layer with no result, even when another layer is Green", () => {
    const { findings } = trace(results());
    expect(messages(findings, "trace-plan")).toEqual([
      "SC-003 (cancellation after packing completes with a fee notice): the plan has a manual case, but no manual run is recorded (--results manual=<runs.yaml>)",
      "IMP-001 (impact on web: the order history list shows canceled orders — a canceled order is listed with the status Canceled): the plan has a manual case, but no manual run is recorded (--results manual=<runs.yaml>)",
    ]);
    const noE2e = trace([...results().filter((t) => t.layer !== "e2e"), ...manual()]);
    expect(messages(noE2e.findings, "trace-plan")).toEqual([
      "SC-001 (an order progresses to delivered): the plan routes it to e2e, but no e2e result names it",
      "SC-002 (cancellation before packing completes free of charge): the plan routes it to e2e, but no e2e result names it",
    ]);
  });

  it("does not ask for an E2E result of a critical scenario the plan moved off e2e", () => {
    const offE2e = (d: Record<string, any>) => {
      d.omitted_layers = { e2e: "no E2E runner on this client" };
      d.cases = d.cases.map((c: Record<string, any>) =>
        c.node === "SC-001" || c.node === "SC-002" ? { node: c.node, layer: "manual", reason: "checked by hand on staging" } : c,
      );
    };
    const { findings } = trace(results().filter((t) => t.layer !== "e2e"), offE2e);
    expect(findings.filter((f) => f.check === "trace-critical")).toEqual([]);
    expect(messages(findings, "trace-plan")).toContain(
      "SC-001 (an order progresses to delivered): the plan has a manual case, but no manual run is recorded (--results manual=<runs.yaml>)",
    );
  });

  it("asks no negative control of a node confirmed only by a manual run", () => {
    const { findings } = trace([...results(), ...manual()]);
    expect(findings.filter((f) => f.check === "trace-nc" && f.message.startsWith("IMP-001"))).toEqual([]);
  });

  it("counts a failed manual run as Red", () => {
    const failed = manual().map((t) => (t.name.startsWith("UC-ORDER-CANCEL-001__IMP-001") ? { ...t, status: "Red" as const } : t));
    expect(trace([...results(), ...failed]).rows.find((r) => r.node === "IMP-001")?.verdict).toBe("Red");
  });
});

describe("plan: manual runs", () => {
  it("reads each run as a result at the manual layer, named by its tag", () => {
    expect(manualRuns().map((t) => [t.layer, t.status, t.name])).toEqual([
      ["manual", "Green", "UC-ORDER-CANCEL-001__SC-003 (support reviewer, 2026-11-30 staging)"],
      ["manual", "Green", "UC-ORDER-CANCEL-001__IMP-001 (release tester, 2026-11-30 staging)"],
    ]);
  });

  it("rejects a run without evidence, with an unknown result, or without a date", () => {
    const run = (r: Record<string, unknown>) => () =>
      parseManualRuns(stringify({ manual_runs: [{ tag: "UC-X__SC-001", result: "pass", by: "qa", at: "2026-12-01", evidence: "e", ...r }] }), "runs.yaml");
    expect(run({ evidence: "" })).toThrow("runs.yaml: manual_runs[0]: evidence is required");
    expect(run({ result: "ok" })).toThrow("result must be one of pass | fail | blocked");
    expect(run({ result: "toString" })).toThrow("result must be one of pass | fail | blocked");
    expect(run({ at: "yesterday" })).toThrow("at must start with YYYY-MM-DD");
  });

  const manualRuns = () => parseManualRuns(read("order-cancel.manual-runs.yaml"), "manual-runs.yaml");
});

describe("plan: tag coverage follows the plan", () => {
  it("asks a test to name an impact entry an automated layer checks, and accepts its tag", () => {
    const m = orderCancel();
    const { doc } = parsePlan(examplePlan((d) => (d.cases = d.cases.map((c: any) => (c.node === "IMP-001" ? { node: "IMP-001", layer: "integration" } : c)))));
    const plan = tracePlan(m, doc!, exampleContext());
    const unnamed = checkTagCoverage(m, [], plan);
    expect(unnamed.rows.find((r) => r.id === "IMP-001")?.status).toBe("unnamed");
    const named = checkTagCoverage(m, [{ path: "history.test.ts", text: 'test("UC-ORDER-CANCEL-001__IMP-001 shows canceled", …)' }], plan);
    expect(named.rows.find((r) => r.id === "IMP-001")?.status).toBe("named");
    expect(named.findings.filter((f) => f.check === "trace-tag")).toEqual([]);
  });

  it("asks nothing of an impact entry only a person checks", () => {
    const m = orderCancel();
    const { doc } = parsePlan(read("order-cancel.plan.yaml"));
    expect(checkTagCoverage(m, [], tracePlan(m, doc!, exampleContext())).rows.some((r) => r.id === "IMP-001")).toBe(false);
  });
});

describe("plan: review fixes", () => {
  it("rejects an impact id declared twice", () => {
    const fs = check(examplePlan((d) => d.impact.push({ ...d.impact[0] })));
    expect(messages(fs, "plan-duplicate")).toEqual(["impact IMP-001 is declared twice"]);
  });

  it("rejects an impact entry that has a case and is declared untested", () => {
    const fs = check(read("order-cancel.plan.yaml"), orderCancel(), {
      ...exampleContext(),
      untested: { ...exampleContext().untested, "IMP-001": "no time" },
    });
    expect(messages(fs, "plan-untested")).toEqual([
      "cases[3] IMP-001: IMP-001 is declared untested in trace.yaml, and also has a case",
    ]);
  });

  it("renders no line for a manual case whose node the IR lacks, instead of crashing", () => {
    const { doc } = parsePlan(examplePlan((d) => d.cases.push({ node: "SC-404", layer: "manual", reason: "x" })));
    expect(() => renderChecklist(orderCancel(), doc!, exampleContext())).not.toThrow();
  });
});

describe("plan: --checklist renders only from inputs that pass their checks", () => {
  const root = join(import.meta.dirname, "..");
  const run = (...args: string[]) => spawnSync(process.execPath, ["src/cli.ts", ...args], { cwd: root, encoding: "utf8" });
  const tmp = mkdtempSync(join(tmpdir(), "esdd-plan-"));
  const write = (name: string, text: string) => {
    const path = join(tmp, name);
    writeFileSync(path, text);
    return path;
  };
  const ir = join(examples, "order-cancel.usecase.yaml");
  const routing = join(examples, "order-cancel.routing.yaml");
  const plan = (edit: (doc: Record<string, any>) => void) => write("plan.yaml", examplePlan((d) => { d.routing = routing; edit(d); }));

  it("refuses a plan with errors, with the errors on stderr", () => {
    const r = run(ir, "--plan", plan((d) => d.cases.push({ node: "SC-003", layer: "e2e" })), "--checklist");
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("[plan-layer] cases[4] SC-003: e2e carries critical scenarios only");
  });

  it("refuses a plan that names a node the IR lacks as invalid input, before the plan checks", () => {
    const r = run(ir, "--plan", plan((d) => d.cases.push({ node: "SC-404", layer: "manual", reason: "x" })), "--checklist");
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("the plan's cases name SC-404, which the IR does not have");
  });

  it("refuses a malformed trace.yaml instead of dropping its declarations", () => {
    const trace = write("trace.yaml", "trace: UC-ORDER-CANCEL-001\nuntested:\n  SC-003: x\nunknown_key: 1\n");
    const r = run(ir, "--checklist", "--trace", trace);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("[trace-schema]");
  });

  it("renders a plan that passes", () => {
    const r = run(ir, "--plan", plan(() => {}), "--trace", join(examples, "order-cancel.trace.yaml"), "--checklist");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("## Manual");
  });
});
