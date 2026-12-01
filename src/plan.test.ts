import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { parseIR } from "./parse.ts";
import { parsePlan, plannedNodes, renderChecklist, runPlanChecks } from "./plan.ts";
import type { Finding, Model } from "./types.ts";

const examples = join(import.meta.dirname, "../examples");
const read = (name: string) => readFileSync(join(examples, name), "utf8");

function model(source: string): Model {
  const { model, findings } = parseIR(source);
  if (!model) throw new Error(findings.map((f) => f.message).join("; "));
  return model;
}
const orderCancel = () => model(read("order-cancel.usecase.yaml"));

/** The example plan, edited by `edit` */
function examplePlan(edit: (doc: Record<string, any>) => void = () => {}): string {
  const doc = parse(read("order-cancel.plan.yaml"));
  edit(doc);
  return stringify(doc);
}

function check(source: string, m: Model = orderCancel()): Finding[] {
  const { doc, findings } = parsePlan(source);
  if (!doc) return findings;
  return [...findings, ...runPlanChecks(doc, m)];
}

const messages = (fs: Finding[], check: string, level: Finding["level"] = "error") =>
  fs.filter((f) => f.level === level && f.check === check).map((f) => f.message);

/** Drop every case for a node */
const dropCases = (doc: Record<string, any>, node: string) => {
  doc.cases = doc.cases.filter((c: { node: string }) => c.node !== node);
};

describe("plan: the bundled example", () => {
  it("passes every check", () => {
    expect(check(read("order-cancel.plan.yaml"))).toEqual([]);
  });

  it("routes scenarios, rule cases and races; transitions a scenario walks need no case", () => {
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

describe("plan: schema", () => {
  it("rejects keys that restate behavior", () => {
    const fs = check(examplePlan((d) => (d.cases[0].expected = 'the order status shows "Delivered"')));
    expect(messages(fs, "plan-schema")).toEqual([
      "cases[0].expected: a plan does not restate behavior — the steps and expected results come from the IR node the case names",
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
        delete d.cases[5].reason;
        d.cases[0].reason = "because";
      }),
    );
    expect(messages(fs, "plan-manual")).toEqual([
      "cases[5] SC-003: a manual case needs a reason — which observation no automated layer can make",
    ]);
    expect(messages(fs, "plan-schema")).toEqual(["cases[0] SC-001: reason belongs to manual cases only"]);
  });

  it("warns on a pending marker in a reason", () => {
    const fs = check(examplePlan((d) => (d.cases[5].reason = "TBD(Q1): who reviews the wording")));
    expect(messages(fs, "plan-pending", "warn")).toEqual(["cases[5] SC-003: the reason carries TBD"]);
  });
});

describe("plan: nodes", () => {
  it("rejects a node the IR does not have", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-009", layer: "integration" })));
    expect(messages(fs, "plan-node")).toEqual(["cases[12] SC-009: no node SC-009 in UC-ORDER-CANCEL-001 (nor an impact entry)"]);
  });

  it("rejects a case for an outcome", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "T-PLACED-cancel-o1", layer: "integration" })));
    expect(messages(fs, "plan-node")).toEqual([
      "cases[12] T-PLACED-cancel-o1: an outcome is confirmed inside the test of its transition or scenario (by a marker), not by a case of its own",
    ]);
  });

  it("rejects the same node routed to the same layer twice", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-003", layer: "integration" })));
    expect(messages(fs, "plan-duplicate")).toEqual(["cases[12] SC-003: SC-003 is routed to integration twice"]);
  });
});

describe("plan: layers", () => {
  it("keeps e2e to critical scenarios", () => {
    const fs = check(examplePlan((d) => d.cases.push({ node: "SC-003", layer: "e2e" })));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[12] SC-003: e2e carries critical scenarios only — mark the scenario critical in the IR, or route it to integration",
    ]);
  });

  it("asks every critical scenario for an e2e case", () => {
    const fs = check(examplePlan((d) => d.cases.splice(1, 1)));
    expect(messages(fs, "plan-layer")).toEqual(["SC-001: a critical scenario gets an e2e case"]);
  });

  it("asks every scenario for an integration case", () => {
    const fs = check(examplePlan((d) => d.cases.splice(4, 1)));
    expect(messages(fs, "plan-layer")).toEqual(["SC-003: every scenario gets an integration case (the main body of coverage)"]);
  });

  it("routes a rule case without a kind to unit only", () => {
    const fs = check(examplePlan((d) => (d.cases[6].layer = "integration")));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[6] RULE-001: RULE-001-c1 becomes a pure function and its unit test (not integration)",
      "cases[6] RULE-001: RULE-001-c2 becomes a pure function and its unit test (not integration)",
    ]);
  });

  it("routes a server-kept rule case to backend only", () => {
    const ir = parse(read("order-cancel.usecase.yaml"));
    ir.rules[0].kind = "never";
    ir.rules[0].property = "a canceled order is never charged twice";
    const fs = check(read("order-cancel.plan.yaml"), model(stringify(ir)));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[6] RULE-001: RULE-001-c1 belongs to a server-kept rule, so only a backend test proves it (not unit)",
      "cases[6] RULE-001: RULE-001-c2 belongs to a server-kept rule, so only a backend test proves it (not unit)",
    ]);
  });

  it("keeps a race winner off integration and e2e", () => {
    const fs = check(examplePlan((d) => (d.cases[7].layer = "integration")));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[7] RACE-PLACED-pack-cancel: a race is confirmed at unit / backend, not integration",
    ]);
  });

  it("asks a layer the project leaves out for no cases, and moves critical scenarios to manual", () => {
    const fs = check(examplePlan((d) => (d.omitted_layers = { e2e: "this client has no end-to-end environment yet" })));
    expect(messages(fs, "plan-layer")).toEqual([
      "cases[1] SC-001: routed to e2e, which omitted_layers leaves out",
      "cases[3] SC-002: routed to e2e, which omitted_layers leaves out",
    ]);
    const moved = check(
      examplePlan((d) => {
        d.omitted_layers = { e2e: "this client has no end-to-end environment yet" };
        d.cases = d.cases.filter((c: { layer: string }) => c.layer !== "e2e");
      }),
    );
    expect(messages(moved, "plan-layer")).toEqual([
      "SC-001: e2e is omitted, so the critical scenario gets a manual case",
      "SC-002: e2e is omitted, so the critical scenario gets a manual case",
    ]);
  });

  it("keeps level to integration cases", () => {
    const fs = check(examplePlan((d) => (d.cases[7].level = "state_machine")));
    expect(messages(fs, "plan-schema")).toEqual(["cases[7] RACE-PLACED-pack-cancel: level belongs to integration cases only"]);
  });
});

describe("plan: coverage and exclusions", () => {
  it("reports a node with no case and no exclusion", () => {
    const fs = check(examplePlan((d) => dropCases(d, "RACE-PACKED-hand_over-cancel")));
    expect(messages(fs, "plan-coverage")).toEqual([
      "RACE-PACKED-hand_over-cancel (race: PACKED: hand_over vs cancel → hand_over wins) has no case and no exclusion",
    ]);
  });

  it("accepts an exclusion with a reason", () => {
    const fs = check(
      examplePlan((d) => {
        dropCases(d, "RACE-PACKED-hand_over-cancel");
        d.excluded = { "RACE-PACKED-hand_over-cancel": "the carrier hand-over is not implemented on the server yet" };
      }),
    );
    expect(fs).toEqual([]);
  });

  it("rejects excluding a critical scenario, and an exclusion that also has a case", () => {
    const fs = check(examplePlan((d) => (d.excluded = { "SC-001": "slow" })));
    expect(messages(fs, "plan-excluded")).toEqual([
      "excluded.SC-001: the node also has a case",
      "excluded.SC-001: a critical scenario cannot be excluded",
    ]);
  });

  it("asks a transition no scenario walks for a stance", () => {
    const ir = parse(read("order-cancel.usecase.yaml"));
    ir.scenarios = ir.scenarios.filter((s: { id: string }) => s.id !== "SC-003");
    const m = model(stringify(ir));
    const fs = check(examplePlan((d) => dropCases(d, "SC-003")), m);
    expect(messages(fs, "plan-coverage")).toEqual([
      "T-PACKED-cancel (transition: PACKED × cancel → CANCELED) has no case and no exclusion",
    ]);
  });

  it("asks every impact entry for a case", () => {
    const fs = check(examplePlan((d) => dropCases(d, "IMP-001")));
    expect(messages(fs, "plan-coverage")).toEqual(["IMP-001 (impact: order history) has no case and no exclusion"]);
  });

  it("rejects a plan for another usecase", () => {
    const fs = check(examplePlan((d) => (d.plan = "UC-OTHER-001")));
    expect(messages(fs, "plan-usecase")).toEqual(["plan names UC-OTHER-001, but the IR is UC-ORDER-CANCEL-001"]);
  });
});

describe("plan: checklist", () => {
  const checklist = () => {
    const { doc } = parsePlan(read("order-cancel.plan.yaml"));
    return renderChecklist(doc!, orderCancel());
  };

  it("renders a manual case's steps by walking the scenario path in the IR", () => {
    expect(checklist()).toContain(
      [
        "- [ ] `UC-ORDER-CANCEL-001__SC-003` cancellation after packing completes with a fee notice (medium, staging)",
        "  - Why manual: the fee notice wording is reviewed by support before release; no automated layer judges whether it reads clearly",
        "  - Given: one packed order exists",
        '  - 1. staff: pack the order → Packed — the order status shows "Packed"',
        '  - 2. customer: cancel the order → Canceled — the order status shows "Canceled"; the cancellation fee notice is shown (RULE-001)',
      ].join("\n"),
    );
  });

  it("names automated cases by their test tag, one line per rule case", () => {
    const text = checklist();
    expect(text).toContain("- [ ] `UC-ORDER-CANCEL-001__RULE-001-c1` cancellation fee:");
    expect(text).toContain("- [ ] `UC-ORDER-CANCEL-001__RULE-001-c2` cancellation fee:");
  });

  it("gives an impact entry no tag, and its check", () => {
    expect(checklist()).toContain(
      "- [ ] IMP-001 impact: order history > My account > Orders (medium)\n  - Check: a canceled order is listed with the status Canceled",
    );
  });
});
