import { describe, expect, it } from "vitest";
import { checkApproved, checkBinding, checkTestsFromApproved, escalatePending } from "./approval.ts";
import { parse as parseYaml } from "yaml";
import { runChecks } from "./checks.ts";
import { parseIR } from "./parse.ts";
import type { Finding, Model } from "./types.ts";

function irWith(source: string, outcome = "B is shown"): string {
  return `
usecase: UC-TEST-001
name: Test
source: ${source}
initial: A
states:
  - { id: A }
  - { id: B, terminal: true }
events:
  - { id: go, actor: operator }
transitions:
  - from: A
    on: go
    to: B
    outcome: ["${outcome}"]
scenarios:
  - { id: SC-001, name: happy path, path: [go] }
`;
}

const APPROVED_SOURCE = `
  spec: "https://example.com/spec"
  version: "2026-10-20T09:00:00.000Z"
  approval:
    approved_by: "spec owner"
    approved_at: "2026-10-21"
    record: "https://example.com/issues/1#comment-abc"`;

function model(source: string): Model {
  const { model, findings } = parseIR(source);
  if (!model) throw new Error(`could not parse the IR: ${JSON.stringify(findings)}`);
  return model;
}

function approvalErrors(source: string, file: string): string[] {
  return checkApproved(model(source), file).map((f) => f.message);
}

describe("checkApproved", () => {
  it("accepts an IR with an approval record, a spec version and a file name matching the usecase id", () => {
    expect(approvalErrors(irWith(APPROVED_SOURCE), "orders/UC-TEST-001.usecase.yaml")).toEqual([]);
  });

  it("rejects a file name that differs from the usecase id", () => {
    expect(approvalErrors(irWith(APPROVED_SOURCE), "orders/cancel.usecase.yaml")).toEqual([
      "the file name must match the usecase id: UC-TEST-001.usecase.yaml",
    ]);
  });

  it("rejects an IR without an approval record", () => {
    expect(
      approvalErrors(irWith(`{ spec: "https://example.com/spec", version: "v1" }`), "UC-TEST-001.usecase.yaml"),
    ).toEqual(["source.approval (approved_by / approved_at / record) is required"]);
  });

  it("reports each missing piece of the spec version and the approval record", () => {
    const errors = approvalErrors(
      irWith(`
  spec: "https://example.com/spec"
  approval:
    approved_at: "10/21"
    record: "issue comment"`),
      "UC-TEST-001.usecase.yaml",
    );
    expect(errors).toHaveLength(4);
    expect(errors.join("\n")).toMatch(/source\.version/);
    expect(errors.join("\n")).toMatch(/approved_by/);
    expect(errors.join("\n")).toMatch(/approved_at/);
    expect(errors.join("\n")).toMatch(/record/);
  });

  it("rejects audit fields that are not strings", () => {
    const errors = approvalErrors(
      irWith(`
  spec: "https://example.com/spec"
  version: 20261020
  approval:
    approved_by: 123
    approved_at: {}
    record: ["https://example.com/issues/1"]`),
      "UC-TEST-001.usecase.yaml",
    );
    expect(errors).toHaveLength(4);
  });

  it("rejects an approval that is not a mapping", () => {
    expect(
      approvalErrors(
        irWith(`{ spec: "https://example.com/spec", version: "v1", approval: "approved" }`),
        "UC-TEST-001.usecase.yaml",
      ),
    ).toEqual(["source.approval (approved_by / approved_at / record) is required"]);
  });

  it("requires a version for every further source, not only for source.spec", () => {
    const sources = `
  sources:
    - { spec: "https://example.com/design", version: "2026-10-22T14:10:00Z", label: design doc }
    - { spec: "https://example.com/screens", label: design file }`;
    expect(approvalErrors(irWith(APPROVED_SOURCE + sources), "UC-TEST-001.usecase.yaml")).toEqual([
      "source.sources[1].version (the approved version of https://example.com/screens) is required",
    ]);
  });
});

describe("checkApproved placement", () => {
  it("accepts a file one <domain>/ level under usecases/", () => {
    expect(approvalErrors(irWith(APPROVED_SOURCE), "spec/usecases/orders/UC-TEST-001.usecase.yaml")).toEqual([]);
  });

  it("rejects a file directly under usecases/ or deeper than one level", () => {
    for (const file of ["spec/usecases/UC-TEST-001.usecase.yaml", "spec/usecases/orders/v2/UC-TEST-001.usecase.yaml"]) {
      expect(approvalErrors(irWith(APPROVED_SOURCE), file)).toEqual([
        `approved IRs live at usecases/<domain>/<usecase-id>.usecase.yaml: ${file}`,
      ]);
    }
  });
});

describe("escalatePending", () => {
  it("turns unanswered question markers into errors and leaves other warnings alone", () => {
    const m = model(irWith(APPROVED_SOURCE, "TBD: the displayed text"));
    const before = runChecks(m);
    expect(before.some((f) => f.check === "pending" && f.level === "warn")).toBe(true);
    const after: Finding[] = escalatePending([...before, { level: "warn", check: "races", message: "other" }]);
    expect(after.filter((f) => f.check === "pending").every((f) => f.level === "error")).toBe(true);
    expect(after.find((f) => f.check === "races")?.level).toBe("warn");
  });
});

describe("checkBinding", () => {
  const FROZEN_SOURCE = `
  spec: "https://example.com/spec"
  version: "2026-10-19T00:00:00.000Z"
  sources:
    - { spec: "https://example.com/design", version: "d1", label: design }`;
  const WRITTEN_SOURCE = `
  spec: "https://example.com/spec"
  version: "2026-10-20T09:00:00.000Z"
  sources:
    - { spec: "https://example.com/design", version: "d2", label: design }
  approval:
    approved_by: "spec owner"
    approved_at: "2026-10-21"
    record: "https://example.com/issues/1#comment-abc"`;
  const binding = (approved: string, frozen: string) =>
    checkBinding(parseYaml(approved), parseYaml(frozen), "frozen.yaml").map((f) => `${f.check}: ${f.message}`);

  it("accepts an approved IR that differs from the frozen draft only in the source versions and the approval record", () => {
    expect(binding(irWith(WRITTEN_SOURCE), irWith(FROZEN_SOURCE))).toEqual([]);
  });

  it("ignores formatting, since both sides are compared parsed", () => {
    const reflowed = irWith(FROZEN_SOURCE).replace("- { id: go, actor: operator }", "- id: go\n    actor: operator");
    expect(binding(irWith(WRITTEN_SOURCE), reflowed)).toEqual([]);
  });

  it("rejects a changed value and names where it differs", () => {
    expect(binding(irWith(WRITTEN_SOURCE, "C is shown"), irWith(FROZEN_SOURCE))).toEqual([
      "approval-binding: differs from the frozen draft frozen.yaml at transitions[0].outcome[0]: only the versions in source and source.approval may change after approval",
    ]);
  });

  it("rejects a changed source other than its version", () => {
    const moved = WRITTEN_SOURCE.replace("https://example.com/design", "https://example.com/other");
    expect(binding(irWith(moved), irWith(FROZEN_SOURCE))).toEqual([
      "approval-binding: differs from the frozen draft frozen.yaml at source.sources[0].spec: only the versions in source and source.approval may change after approval",
    ]);
  });

  it("rejects a reordered list", () => {
    const twoStates = (ir: string) => ir.replace("  - { id: A }\n  - { id: B, terminal: true }", "  - { id: B, terminal: true }\n  - { id: A }");
    expect(binding(twoStates(irWith(WRITTEN_SOURCE)), irWith(FROZEN_SOURCE))).toEqual([
      "approval-binding: differs from the frozen draft frozen.yaml at states[0].id: only the versions in source and source.approval may change after approval",
    ]);
  });
});

describe("checkTestsFromApproved", () => {
  it("warns when tests were read for an IR with no approval record", () => {
    const findings = checkTestsFromApproved(model(irWith(`{ spec: "https://example.com/spec", version: "v1" }`)));
    expect(findings.map((f) => [f.level, f.check])).toEqual([["warn", "unapproved-tests"]]);
  });

  it("says nothing for an approved IR", () => {
    expect(checkTestsFromApproved(model(irWith(APPROVED_SOURCE)))).toEqual([]);
  });
});
