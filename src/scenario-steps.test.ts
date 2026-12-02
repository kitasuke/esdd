import { describe, expect, it } from "vitest";
import { parseIR } from "./parse.ts";
import { parsePlan, renderChecklist } from "./plan.ts";

const IR = (scenario: string) => `
usecase: UC-TEST-001
name: Test
source: { spec: "https://example.com" }
scenarios:
  - id: SC-001
    name: edit the memo
    given: [the record is open]
${scenario}`;

const STEPS = `    steps:
      - when: open the memo
        then: [the memo body is shown]
      - when: edit the body and save
        then: ['"Saved" is shown', the new body is shown]
      - when: reload the page`;

const errors = (source: string) => parseIR(source).findings.filter((f) => f.level === "error").map((f) => f.message);

describe("scenario steps", () => {
  it("fills when and then from the steps, in order, so every reader of the flat lists sees the same text", () => {
    const { model } = parseIR(IR(STEPS));
    const sc = model!.ir.scenarios[0]!;
    expect(sc.when).toEqual(["open the memo", "edit the body and save", "reload the page"]);
    expect(sc.then).toEqual(["the memo body is shown", '"Saved" is shown', "the new body is shown"]);
  });

  it("renders each step with the results that follow it in the checklist", () => {
    const { model } = parseIR(IR(STEPS));
    const { doc } = parsePlan(
      'plan: UC-TEST-001\ncases:\n  - { node: SC-001, layer: manual, reason: "the memo layout is judged by eye" }\n',
    );
    expect(renderChecklist(model!, doc)).toContain(
      [
        "  - Given: the record is open",
        "  - 1. open the memo — the memo body is shown",
        '  - 2. edit the body and save — "Saved" is shown; the new body is shown',
        "  - 3. reload the page",
      ].join("\n"),
    );
  });

  it("rejects steps written next to when / then, and a step without a when", () => {
    expect(errors(IR(`${STEPS}\n    then: [x]`))).toEqual([expect.stringContaining("write either steps or when / then, not both")]);
    expect(errors(IR("    steps:\n      - then: [x]"))).toEqual(
      expect.arrayContaining([expect.stringContaining("steps[0].when must be a string")]),
    );
    expect(errors(IR("    steps: []"))).toEqual(
      expect.arrayContaining([expect.stringContaining("steps must be a non-empty list")]),
    );
  });

  it("finds a comma that split a then item inside a step", () => {
    const { findings } = parseIR(IR('    steps:\n      - when: open the total\n        then: [the total shows "$9,000"]'));
    expect(findings.map((f) => f.message)).toEqual(
      expect.arrayContaining([expect.stringContaining("scenarios[0] (SC-001).steps[0].then")]),
    );
  });

  it("rejects a step with a key other than when and then, so a misspelled then cannot drop its results", () => {
    const source = IR("    steps:\n      - when: open the memo\n        then: [the memo body is shown]\n      - when: reload\n        thne: [an error is shown]");
    expect(errors(source)).toEqual([expect.stringContaining("steps[1] has unknown keys: thne")]);
    expect(errors(IR("    steps:\n      - open the memo"))).toEqual([expect.stringContaining("steps[0] must be a { when, then } mapping")]);
  });

  it("rejects steps in a use case with a state machine, whose checklist renders the path instead", () => {
    const source = `
usecase: UC-TEST-002
name: Test
source: { spec: "https://example.com" }
initial: OPEN
states: [{ id: OPEN }, { id: DONE, terminal: true }]
events: [{ id: finish, label: finish, actor: user }]
transitions:
  - { from: OPEN, on: finish, to: DONE, outcome: [done is shown] }
scenarios:
  - id: SC-001
    name: finish
    path: [finish]
    steps:
      - when: finish
        then: [done is shown]
`;
    expect(errors(source)).toEqual([expect.stringContaining("steps are for form mode")]);
  });

  it("requires at least one then across the steps in form mode, as with then", () => {
    expect(errors(IR("    steps:\n      - when: open the memo"))).toEqual([
      expect.stringContaining("given / when / then are all required"),
    ]);
  });
});
