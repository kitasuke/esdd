import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks } from "./checks.ts";
import { parseIR } from "./parse.ts";
import { suggestPaths } from "./paths.ts";
import type { Finding } from "./types.ts";

const PILOT = join(
  import.meta.dirname,
  "../examples/order-cancel.usecase.yaml",
);

function check(source: string): Finding[] {
  const { model, findings } = parseIR(source);
  if (!model) return findings;
  return [...findings, ...runChecks(model)];
}

function errorsOf(findings: Finding[], checkName?: string): Finding[] {
  return findings.filter(
    (f) => f.level === "error" && (!checkName || f.check === checkName),
  );
}

const MINIMAL = `
usecase: UC-TEST-001
name: Test
source: { spec: "https://example.com" }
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
    outcome: ["reaches B"]
scenarios:
  - { id: SC-001, name: happy path, path: [go] }
`;

describe("parse + checks", () => {
  it("a minimal valid IR passes all checks", () => {
    expect(check(MINIMAL)).toEqual([]);
  });

  it("the example (order cancellation) passes all checks", () => {
    const findings = check(readFileSync(PILOT, "utf8"));
    expect(errorsOf(findings)).toEqual([]);
    expect(findings.filter((f) => f.level === "warn")).toEqual([]);
  });

  it("exhaustiveness: reports undeclared cells as errors", () => {
    const src = MINIMAL.replace(
      "events:",
      `events:
  - { id: stop, actor: staff }`,
    );
    const findings = check(src);
    // A × stop is undeclared
    expect(errorsOf(findings, "exhaustiveness").length).toBe(1);
    expect(errorsOf(findings, "exhaustiveness")[0]!.message).toContain("A × stop");
  });

  it("determinism: reports duplicate declarations for the same cell as errors", () => {
    const src = MINIMAL.replace(
      "scenarios:",
      `  - from: A
    on: go
    impossible: true
    reason: duplicate for the test
scenarios:`,
    );
    expect(errorsOf(check(src), "determinism").length).toBe(1);
  });

  it("reachability: reports unreachable states as errors", () => {
    const src = MINIMAL.replace(
      "events:",
      `  - { id: ORPHAN }
events:`,
    );
    const findings = check(src);
    expect(errorsOf(findings, "reachability").some((f) => f.message.includes("ORPHAN"))).toBe(
      true,
    );
  });

  it("escapability: reports states that cannot reach a terminal as errors", () => {
    const src = `
usecase: UC-TEST-002
name: Dead-end test
source: { spec: "https://example.com" }
initial: A
states:
  - { id: A }
  - { id: TRAP }
  - { id: B, terminal: true }
events:
  - { id: go, actor: operator }
  - { id: fall, actor: operator }
transitions:
  - { from: A, on: go, to: B, outcome: ["reaches B"] }
  - { from: A, on: fall, to: TRAP, outcome: ["reaches TRAP"] }
  - { from: TRAP, on: [go, fall], impossible: true, reason: no way out }
scenarios:
  - { id: SC-001, name: happy path, path: [go] }
`;
    const findings = check(src);
    expect(errorsOf(findings, "escapability").some((f) => f.message.includes("TRAP"))).toBe(
      true,
    );
  });

  it("race obligation: requires a races declaration for event pairs of different actors", () => {
    const src = `
usecase: UC-TEST-003
name: Race test
source: { spec: "https://example.com" }
initial: A
states:
  - { id: A }
  - { id: B, terminal: true }
  - { id: C, terminal: true }
events:
  - { id: accept, actor: staff }
  - { id: cancel, actor: operator }
transitions:
  - { from: A, on: accept, to: B, outcome: ["reaches B"] }
  - { from: A, on: cancel, to: C, outcome: ["reaches C"] }
scenarios:
  - { id: SC-001, name: accepted, path: [accept] }
  - { id: SC-002, name: canceled, path: [cancel] }
`;
    const findings = check(src);
    expect(errorsOf(findings, "races").length).toBe(1);
    // declaring the race makes it pass
    const declared = src.replace(
      "scenarios:",
      `races:
  - { state: A, between: [accept, cancel], winner: cancel, outcome: ["reaches C"] }
scenarios:`,
    );
    expect(errorsOf(check(declared), "races")).toEqual([]);
  });

  it("races: one declaration can name several states, and one event against every event of another actor", () => {
    const src = `
usecase: UC-TEST-008
name: trip
source: { spec: "https://example.com" }
initial: GOING
states:
  - { id: GOING }
  - { id: THERE }
  - { id: DONE, terminal: true }
  - { id: CANCELED, terminal: true }
events:
  - { id: arrive, actor: driver }
  - { id: finish, actor: driver }
  - { id: expire, actor: system }
  - { id: cancel, actor: operator }
transitions:
  - { from: GOING, on: arrive, to: THERE, outcome: ["there"] }
  - { from: THERE, on: finish, to: DONE, outcome: ["done"] }
  - { from: GOING, on: expire, to: CANCELED, outcome: ["expired"] }
  - { from: [GOING, THERE], on: cancel, to: CANCELED, outcome: ["canceled"] }
  - { from: GOING, on: finish, impossible: true, reason: "not there yet" }
  - { from: THERE, on: [arrive, expire], impossible: true, reason: "already there" }
races:
RACES
scenarios:
  - { id: SC-001, name: trip, path: [arrive, finish] }
`;
    const run = (races: string) => {
      const { model, findings } = parseIR(src.replace("RACES", races));
      return { model, errors: errorsOf([...findings, ...(model ? runChecks(model) : [])]) };
    };
    // cancel vs every driver event: arrive in GOING, finish in THERE. expire is the system's, left out by against
    const driver = run(`  - { state: [GOING, THERE], between: [cancel], against: driver, winner: cancel, outcome: ["canceled"] }
  - { state: GOING, between: [arrive, expire], winner: first, outcome: ["first wins"] }`);
    expect(driver.model!.ir.races!.map((r) => `${r.state} ${r.between.join("×")} ${r.declaration}`)).toEqual([
      "GOING cancel×arrive 0",
      "THERE cancel×finish 0",
      "GOING arrive×expire 1",
    ]);
    expect(driver.errors.map((f) => f.message)).toEqual([
      'GOING: system\'s expire and operator\'s cancel can race. Declare in races "if they happen almost simultaneously, which one wins, and what does the user see?"',
    ]);
    // without against, cancel races the system's expire too, and nothing is left undeclared
    expect(
      run(`  - { state: [GOING, THERE], between: [cancel], winner: cancel, outcome: ["canceled"] }
  - { state: GOING, between: [arrive, expire], winner: first, outcome: ["first wins"] }`).errors,
    ).toEqual([]);
    // the same race declared twice, and a winner outside the one event
    expect(
      run(`  - { state: [GOING, THERE], between: [cancel], winner: cancel, outcome: ["canceled"] }
  - { state: GOING, between: [arrive, cancel], winner: cancel, outcome: ["canceled"] }
  - { state: GOING, between: [arrive, expire], winner: first, outcome: ["first wins"] }`).errors.map((f) => f.message),
    ).toEqual(["races[1]: arrive vs cancel in GOING is already declared in races[0]"]);
    expect(run(`  - { state: GOING, between: [cancel], winner: arrive, outcome: ["x"] }`).errors.map((f) => f.message)).toEqual([
      "races[0]: winner must be cancel or first",
    ]);
  });

  it("races: winner: first declares a race decided by arrival order; an event outside between cannot win", () => {
    const src = `
usecase: UC-TEST-003
name: race
source: { spec: "https://example.com" }
initial: A
states:
  - { id: A }
  - { id: B, terminal: true }
  - { id: C, terminal: true }
events:
  - { id: accept, actor: driver }
  - { id: cancel, actor: operator }
transitions:
  - { from: A, on: accept, to: B, outcome: ["B is reached"] }
  - { from: A, on: cancel, to: C, outcome: ["C is reached"] }
races:
  - { state: A, between: [accept, cancel], winner: WINNER, outcome: ["the first to arrive decides"] }
scenarios:
  - { id: SC-001, name: accept, path: [accept] }
  - { id: SC-002, name: cancel, path: [cancel] }
`;
    expect(errorsOf(check(src.replace("WINNER", "first")), "races")).toEqual([]);
    expect(errorsOf(check(src.replace("WINNER", "other")), "races").length).toBe(1);
  });

  it("ignored: an event that arrives but changes nothing needs only a reason and creates no race or coverage obligation", () => {
    const src = `
usecase: UC-TEST-003
name: ignore
source: { spec: "https://example.com" }
initial: A
states:
  - { id: A }
  - { id: B, terminal: true }
events:
  - { id: accept, actor: driver }
  - { id: resend, actor: system }
transitions:
  - { from: A, on: accept, to: B, outcome: ["B is reached"] }
  - { from: A, on: resend, ignored: true, reason: a resent notice is ignored }
scenarios:
  - { id: SC-001, name: accept, path: [accept] }
`;
    expect(check(src).filter((f) => f.level === "error")).toEqual([]);
    expect(check(src).filter((f) => f.check === "coverage")).toEqual([]);
    const withOutcome = src.replace("ignored: true, reason: a resent notice is ignored", "ignored: true, to: A, outcome: [unchanged]");
    expect(errorsOf(check(withOutcome), "structure").map((f) => f.message)).toEqual([
      "transitions[1]: ignored requires a reason",
      "transitions[1]: ignored cannot be combined with to/outcome",
    ]);
  });

  it("path validity: reports unexecutable paths as errors", () => {
    const src = MINIMAL.replace("path: [go]", "path: [go, go]");
    const findings = check(src);
    expect(errorsOf(findings, "paths").length).toBe(1);
  });

  it("coverage: reports unexercised transitions as warns", () => {
    const src = `
usecase: UC-TEST-004
name: Coverage test
source: { spec: "https://example.com" }
initial: A
states:
  - { id: A }
  - { id: B, terminal: true }
  - { id: C, terminal: true }
events:
  - { id: go, actor: operator }
  - { id: alt, actor: operator }
transitions:
  - { from: A, on: go, to: B, outcome: ["reaches B"] }
  - { from: A, on: alt, to: C, outcome: ["reaches C"] }
scenarios:
  - { id: SC-001, name: happy path, path: [go] }
`;
    const findings = check(src);
    const warns = findings.filter((f) => f.level === "warn" && f.check === "coverage");
    expect(warns.length).toBe(1);
    expect(warns[0]!.message).toContain("A × alt");
  });

  it("path suggestion: proposes paths that exercise uncovered transitions", () => {
    const { model } = parseIR(`
usecase: UC-TEST-005
name: Suggestion test
source: { spec: "https://example.com" }
initial: A
states:
  - { id: A }
  - { id: B }
  - { id: DONE, terminal: true }
events:
  - { id: next, actor: operator }
  - { id: finish, actor: operator }
transitions:
  - { from: A, on: next, to: B, outcome: ["reaches B"] }
  - { from: A, on: finish, impossible: true, reason: must go through B }
  - { from: B, on: next, impossible: true, reason: one-shot }
  - { from: B, on: finish, to: DONE, outcome: ["done"] }
scenarios:
  - { id: SC-001, name: partway, path: [next] }
`);
    const paths = suggestPaths(model!);
    // B → finish is uncovered. The suggestion is an executable sequence from initial
    expect(paths.length).toBe(1);
    expect(paths[0]).toEqual(["next", "finish"]);
  });

  it("leftover TBD/TODO markers produce a pending warn", () => {
    const src = `
usecase: UC-TEST-007
name: Unanswered question test
source: { spec: "https://example.com" }
scenarios:
  - id: SC-001
    name: form submission
    given: [the form is open]
    when: [submit]
    then: [the completion screen is shown]
rules:
  - id: RULE-001
    name: option behavior
    cases:
      - { input: { notify: true }, expected: "TBD: notification target not specified in the spec" }
`;
    const findings = check(src);
    const pending = findings.filter((f) => f.check === "pending");
    expect(pending.length).toBe(1);
    expect(pending[0]!.level).toBe("warn");
    expect(pending[0]!.message).toContain("rules[RULE-001].cases[0]");
  });

  it("a marker in a scenario's given or when produces a pending warn per key", () => {
    const src = `
usecase: UC-TEST-007
name: Unanswered question test
source: { spec: "https://example.com" }
scenarios:
  - id: SC-001
    name: form submission
    given: [the form is open, "TBD: which role opens it"]
    when: ["submit (TBD: by button or Enter)"]
    then: [the completion screen is shown]
`;
    const pending = check(src).filter((f) => f.check === "pending");
    expect(pending.map((f) => f.message.split(":")[0])).toEqual(["scenarios[SC-001].given", "scenarios[SC-001].when"]);
  });

  it("two questions in one place give a pending warn each, so a question added next to an open one is counted", () => {
    const src = `
usecase: UC-TEST-007
name: Unanswered question test
source: { spec: "https://example.com" }
scenarios:
  - id: SC-001
    name: form submission
    given: [the form is open]
    when: [submit]
    then: [the completion screen is shown]
rules:
  - id: RULE-001
    name: option behavior
    cases:
      - { input: { notify: true }, expected: "TBD(Q1: who is notified (the owner or all)) TBD(Q2: is a toast shown?)" }
      - { input: { notify: false }, expected: "TBD(Q3: what shows) and TBD(Q3: for how long)" }
`;
    const pending = check(src).filter((f) => f.check === "pending").map((f) => f.message.split(" remains")[0]);
    expect(pending).toEqual([
      "rules[RULE-001].cases[0]: an unanswered spec-question marker (TBD(Q1))",
      "rules[RULE-001].cases[0]: an unanswered spec-question marker (TBD(Q2))",
      // one id twice is one question with two parts
      "rules[RULE-001].cases[1]: an unanswered spec-question marker (TBD)",
    ]);
  });

  it("a marker in an input's na reason produces a pending warn", () => {
    const src = `
usecase: UC-TEST-007
name: Unanswered question test
source: { spec: "https://example.com" }
inputs:
  - id: qty
    kind: field
    conditions: [increase, decrease]
    na: { decrease: "the quantity is always 1 TBD(Q4: can it be lowered?)" }
scenarios:
  - id: SC-001
    name: raise the quantity
    covers: ["qty×increase"]
    given: [one item in the cart]
    when: [press plus]
    then: [the quantity is 2]
`;
    const pending = check(src).filter((f) => f.check === "pending").map((f) => f.message.split(":")[0]);
    expect(pending).toEqual(["inputs[qty].na.decrease"]);
  });

  it("no markers means no pending findings", () => {
    const findings = check(readFileSync(PILOT, "utf8"));
    expect(findings.filter((f) => f.check === "pending")).toEqual([]);
  });

  it("inputs: uncovered cells become errors, worded as questions to the spec", () => {
    const src = `
usecase: UC-TEST-008
name: Input axis test
source: { spec: "https://example.com" }
inputs:
  - { id: customer, kind: field }
  - { id: arrival_notice, kind: option }
scenarios:
  - id: SC-001
    name: happy path
    given: [the form is open]
    when: [submit]
    then: [completes]
rules:
  - id: RULE-001
    name: validation
    cases:
      - { input: { field: customer, value: empty }, expected: shows an error, covers: customer×empty }
`;
    const findings = check(src);
    const errors = errorsOf(findings, "inputs").map((f) => f.message);
    // three cells are uncovered: customer×boundary / arrival_notice×default / arrival_notice×set
    expect(errors.length).toBe(3);
    expect(errors.some((m) => m.includes("customer × boundary"))).toBe(true);
    expect(errors.some((m) => m.includes("arrival_notice × default"))).toBe(true);
    expect(errors.some((m) => m.includes("arrival_notice × set"))).toBe(true);
  });

  it("inputs: passes when every cell takes a stance via na and covers", () => {
    const src = `
usecase: UC-TEST-009
name: Input axis test
source: { spec: "https://example.com" }
inputs:
  - id: customer
    kind: field
    na:
      boundary: selected from a list, so no boundary exists
  - id: arrival_notice
    kind: option
scenarios:
  - id: SC-001
    name: happy path
    given: [the form is open]
    when: [submit]
    then: [completes]
    covers: [arrival_notice×default]
rules:
  - id: RULE-001
    name: validation
    cases:
      - { input: { field: customer, value: empty }, expected: shows an error, covers: customer×empty }
      - { input: { option: arrival_notice, value: true }, expected: notice is sent, covers: arrival_notice×set }
`;
    const findings = check(src);
    expect(errorsOf(findings, "inputs")).toEqual([]);
  });

  it("inputs: typos in covers input ids and conditions become errors", () => {
    const src = `
usecase: UC-TEST-010
name: Input axis test
source: { spec: "https://example.com" }
inputs:
  - { id: customer, kind: field }
scenarios:
  - id: SC-001
    name: happy path
    given: [the form is open]
    when: [submit]
    then: [completes]
rules:
  - id: RULE-001
    name: validation
    cases:
      - { input: {}, expected: shows an error, covers: customer×emtpy }
      - { input: {}, expected: shows an error, covers: custmer×empty }
`;
    const errors = errorsOf(check(src), "inputs").map((f) => f.message);
    expect(errors.some((m) => m.includes('condition "emtpy"'))).toBe(true);
    expect(errors.some((m) => m.includes("not declared in inputs: custmer"))).toBe(true);
  });

  it("checks input labels: text only, and condition labels only for declared conditions", () => {
    const src = (inputs: string) => `
usecase: UC-TEST-011
name: Input label test
source: { spec: "https://example.com" }
inputs:
${inputs}
scenarios:
  - id: SC-001
    name: happy path
    given: [the form is open]
    when: [submit]
    then: [completes]
rules:
  - id: RULE-001
    name: validation
    cases:
      - { input: {}, expected: shows an error, covers: customer×empty }
      - { input: {}, expected: shows the limit, covers: customer×boundary }
`;
    expect(errorsOf(check(src("  - { id: customer, kind: field, label: Customer name, condition_labels: { empty: left blank } }")))).toEqual([]);
    expect(errorsOf(check(src("  - { id: customer, kind: field, label: \"\" }"))).map((f) => f.message)).toContain(
      "inputs[0] (customer): label must be non-empty text",
    );
    expect(errorsOf(check(src("  - { id: customer, kind: field, condition_labels: { emtpy: left blank } }")), "inputs").map((f) => f.message)).toEqual([
      'inputs (customer): condition_labels condition "emtpy" does not exist in this input\'s condition set (conditions: empty, boundary)',
    ]);
  });

  it("use cases without a state machine require given/when/then", () => {
    const src = `
usecase: UC-TEST-006
name: Form test
source: { spec: "https://example.com" }
scenarios:
  - { id: SC-001, name: success }
`;
    const findings = check(src);
    expect(errorsOf(findings, "structure").some((f) => f.message.includes("given"))).toBe(
      true,
    );
  });
});

describe("structure: source.sources", () => {
  const withSources = (sources: string) =>
    MINIMAL.replace(
      `source: { spec: "https://example.com" }`,
      `source:\n  spec: "https://example.com"\n  sources: ${sources}`,
    );
  const messages = (sources: string) =>
    errorsOf(check(withSources(sources)), "structure").map((f) => f.message);

  it("accepts further sources with a link, a version and a label", () => {
    expect(messages(`[{ spec: "https://example.com/design", version: "2026-10-22", label: design doc }]`)).toEqual([]);
  });

  it("accepts a source without a version in a draft (--approved requires it)", () => {
    expect(messages(`[{ spec: "https://example.com/design" }]`)).toEqual([]);
  });

  it("rejects a list that is not a list of objects with a link", () => {
    expect(messages(`"https://example.com/design"`)).toEqual([
      "source.sources must be a list of { spec, version, label }",
    ]);
    expect(messages(`["https://example.com/design", { version: "v1" }]`)).toEqual([
      "source.sources[0] must be an object { spec, version, label }",
      "source.sources[1].spec (link to the source) is required",
    ]);
  });

  it("rejects a source listed twice, or the same link as source.spec", () => {
    expect(messages(`[{ spec: "https://example.com" }, { spec: "https://example.com/d" }, { spec: "https://example.com/d" }]`)).toEqual([
      "source.sources[0].spec is listed twice: https://example.com",
      "source.sources[2].spec is listed twice: https://example.com/d",
    ]);
  });

  it("rejects a version or label that is not a string", () => {
    expect(messages(`[{ spec: "https://example.com/d", version: 3, label: "" }]`)).toEqual([
      "source.sources[0].version must be a non-empty string",
      "source.sources[0].label must be a non-empty string",
    ]);
  });
});

describe("structure: text cut at a comment", () => {
  const withOutcome = (outcome: string) =>
    MINIMAL.replace('    outcome: ["reaches B"]', `    outcome:\n      - ${outcome}`);

  it("reports a value cut short by ' #'", () => {
    const messages = errorsOf(check(withOutcome("the order is held until #3558 ships")), "structure").map(
      (f) => f.message,
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('transitions[0].outcome[0]: the text was cut at " #"');
    expect(messages[0]).toContain('the value is "the order is held until" and "#3558 ships" is dropped');
    expect(messages[0]).toContain('Quote the whole text ("the order is held until #3558 ships")');
  });

  it("also finds it outside outcomes, by the place the checker names", () => {
    const src = MINIMAL.concat(`assumptions:
  - id: W1
    question: Is the order held?
    proposal: held until #3558 ships
    basis: the spec says so
`).replace('outcome: ["reaches B"]', 'outcome: ["reaches B ASSUMED(W1)"]');
    const messages = errorsOf(check(src), "structure").map((f) => f.message);
    expect(messages).toEqual([expect.stringContaining("assumptions[W1].proposal: the text was cut")]);
  });

  it("does not report a comment written with a space after '#', or a quoted value", () => {
    expect(errorsOf(check(withOutcome("reaches B # the owner confirmed this")), "structure")).toEqual([]);
    expect(errorsOf(check(withOutcome('"held until #3558 ships"')), "structure")).toEqual([]);
    expect(errorsOf(check(withOutcome("shown as C#")), "structure")).toEqual([]);
  });
});

describe("structure: comma splits in flow collections", () => {
  const STATELESS = (thenLine: string) => `
usecase: UC-TEST-001
name: Test
source: { spec: "https://example.com" }
scenarios:
  - id: SC-003
    name: running total
    given: [signed in]
    when: [opens the summary]
${thenLine}
`;

  it("reports an amount split by the comma", () => {
    const errors = errorsOf(
      check(STATELESS("    then: [the running total (pre-tax) shows $9,000]")),
      "structure",
    ).filter((f) => f.message.includes("split a number"));
    // the 000 split off is also a number, not a string, which is reported on its own
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("scenarios[0] (SC-003).then[0..1]");
  });

  it("also checks transitions outcome and rules expected", () => {
    const src = MINIMAL.replace(
      'outcome: ["reaches B"]',
      "outcome: [the total shows 4,000 USD]",
    ).concat(`rules:
  - id: RULE-001
    name: rounding
    cases:
      - { input: 1, expected: [shows 1,500 USD] }
`);
    const messages = errorsOf(check(src), "structure").map((f) => f.message);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("transitions[0].outcome[0..1]");
    expect(messages[1]).toContain(
      "rules[0] (RULE-001).cases[0].expected[0..1]",
    );
  });

  it("also checks races outcome", () => {
    const src = MINIMAL.concat(`races:
  - state: A
    between: [go, go]
    winner: go
    outcome: [the total shows 4,000 USD]
`);
    const messages = errorsOf(check(src), "structure").map((f) => f.message);
    expect(messages).toContainEqual(
      expect.stringContaining("races[0].outcome[0..1]: a comma"),
    );
  });

  it("reports items with an unclosed bracket pair", () => {
    const errors = errorsOf(
      check(STATELESS("    then: [the Done button (blue, enabled) is shown]")),
      "structure",
    );
    expect(errors.map((f) => f.message)).toEqual([
      expect.stringContaining(
        'then[0]: item "the Done button (blue" in the flow sequence [...] has an unclosed ()',
      ),
      expect.stringContaining("then[1]"),
    ]);
  });

  it("reports a value split inside a flow mapping", () => {
    const src = MINIMAL.replace(
      'outcome: ["reaches B"]',
      "outcome: [{ surface: WEB, ui: the total shows $9,000 }]",
    );
    const errors = errorsOf(check(src), "structure");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain(
      "transitions[0].outcome[0]: a comma split a value in the flow mapping",
    );
  });

  it("does not report block sequences, quoted strings or number lists", () => {
    const block = STATELESS(`    then:
      - the running total (pre-tax) shows $9,000`);
    const quoted = STATELESS(
      '    then: ["the running total (pre-tax) shows $9,000"]',
    );
    const separate = STATELESS("    then: [A is shown, B is shown]");
    const numbers = MINIMAL.concat(`rules:
  - id: RULE-001
    name: range
    cases:
      - { input: 1, expected: [1, 200] }
      - { input: 2, expected: [2, 300] }
`);
    for (const src of [block, quoted, separate, numbers]) {
      expect(errorsOf(check(src))).toEqual([]);
    }
  });
});

describe("checks that reject a malformed IR", () => {
  const RACE = (race: string) =>
    MINIMAL.replace("scenarios:", `races:\n  - ${race}\nscenarios:`);

  it("terminals: reports an outgoing transition from a terminal state", () => {
    const src = MINIMAL.replace(
      "scenarios:",
      `  - { from: B, on: go, to: A, outcome: ["back to A"] }
scenarios:`,
    );
    expect(errorsOf(check(src), "terminals").map((f) => f.message)).toEqual([
      expect.stringContaining("B is terminal but has an outgoing transition (on: go)"),
    ]);
  });

  it("escapability: reports an IR without a terminal state", () => {
    const src = MINIMAL.replace("{ id: B, terminal: true }", "{ id: B }");
    expect(errorsOf(check(src), "escapability").map((f) => f.message)).toContain(
      "there is no terminal state. At least one terminal state is required",
    );
  });

  it("races: reports an undefined state", () => {
    const src = RACE(`{ state: NOPE, between: [go, nope], winner: go, outcome: ["x"] }`);
    expect(errorsOf(check(src), "races").map((f) => f.message)).toContainEqual(
      expect.stringContaining("undefined state: NOPE"),
    );
  });

  it("races: rejects the same event twice, and two events of one actor", () => {
    const twoOperatorEvents = (race: string) =>
      RACE(race).replace("  - { id: go, actor: operator }", "  - { id: go, actor: operator }\n  - { id: hold, actor: operator }");
    const structure = (src: string) => parseIR(src).findings.filter((f) => f.check === "structure").map((f) => f.message);
    expect(structure(twoOperatorEvents(`{ state: A, between: [go, go], winner: go, outcome: ["x"] }`))).toEqual([
      "races[0]: between names go twice; the same event arriving twice is a rule with a case per way it arrives, not a race",
    ]);
    expect(structure(twoOperatorEvents(`{ state: A, between: [go, hold], winner: go, outcome: ["x"] }`))).toEqual([
      "races[0]: go and hold are both operator's; a race is between events of different actors",
    ]);
  });

  it("races: reports an undefined event", () => {
    const src = RACE(`{ state: A, between: [go, nope], winner: go, outcome: ["x"] }`);
    expect(errorsOf(check(src), "races").map((f) => f.message)).toContainEqual(
      expect.stringContaining("undefined event: nope"),
    );
  });

  it("races: warns when an event is not a transition from the state", () => {
    const src = MINIMAL.replace(
      "events:",
      `events:
  - { id: stop, actor: staff }`,
    ).replace(
      "scenarios:",
      `  - { from: A, on: stop, impossible: true, reason: stop does not apply to A }
  - { from: B, on: stop, impossible: true, reason: B is terminal }
races:
  - { state: A, between: [go, stop], winner: go, outcome: ["reaches B"] }
scenarios:`,
    );
    const warns = check(src).filter((f) => f.level === "warn" && f.check === "races");
    expect(warns.map((f) => f.message)).toEqual([
      expect.stringContaining("stop is not defined as a transition from A (no race can occur)"),
    ]);
  });

  it("paths: reports a path that references an undefined event", () => {
    const src = MINIMAL.replace("path: [go]", "path: [nope]");
    expect(errorsOf(check(src), "paths").map((f) => f.message)).toContainEqual(
      expect.stringContaining("SC-001: path[0] references an undefined event: nope"),
    );
  });

  it("vocabulary: reports an observation missing from the registry", () => {
    const src = MINIMAL.replace(`outcome: ["reaches B"]`, `outcome: [{ observation: b_shown }]`);
    const { model } = parseIR(src);
    expect(model).toBeDefined();
    expect(errorsOf(runChecks(model!, { observationNames: new Set(["b_shown"]) }), "vocabulary")).toEqual([]);
    expect(errorsOf(runChecks(model!, { observationNames: new Set(["other"]) }), "vocabulary").map((f) => f.message)).toEqual([
      expect.stringContaining('observation "b_shown" does not exist in the observations registry'),
    ]);
  });

  const INPUTS = (covers: string, na = "") => `
usecase: UC-TEST-012
name: Input axis test
source: { spec: "https://example.com" }
inputs:
  - id: customer
    kind: field${na}
scenarios:
  - id: SC-001
    name: happy path
    given: [the form is open]
    when: [submit]
    then: [completes]
rules:
  - id: RULE-001
    name: validation
    cases:
      - { input: {}, expected: shows an error, covers: ${covers} }
      - { input: {}, expected: accepts it, covers: customer×boundary }
`;

  it("inputs: reports covers that are not in <inputId>×<condition> form", () => {
    expect(errorsOf(check(INPUTS("customer-empty")), "inputs").map((f) => f.message)).toContainEqual(
      expect.stringContaining('covers must use the "<inputId>×<condition>" cell syntax: "customer-empty"'),
    );
  });

  it("inputs: warns when a cell has both an na reason and covers", () => {
    const src = INPUTS("customer×empty", "\n    na:\n      empty: the field is prefilled");
    const warns = check(src).filter((f) => f.level === "warn" && f.check === "inputs");
    expect(warns.map((f) => f.message)).toEqual([
      expect.stringContaining("customer×empty: has both an na declaration and covers"),
    ]);
  });
});

describe("outcomes", () => {
  const outcomesOf = (src: string) => check(src).filter((f) => f.check === "outcomes");
  const withRefresh = (outcome: string) =>
    MINIMAL.replace(
      "events:\n  - { id: go, actor: operator }",
      "events:\n  - { id: go, actor: operator }\n  - { id: refresh, actor: operator }",
    ).replace(
      "scenarios:",
      `  - from: A
    on: refresh
    to: A
    outcome: ["${outcome}"]
scenarios:`,
    );

  it("warns on an outcome with a vague word and no quoted literal", () => {
    const src = MINIMAL.replace('outcome: ["reaches B"]', 'outcome: ["shows an appropriate error"]');
    expect(outcomesOf(src).map((f) => [f.level, f.message])).toEqual([
      ["warn", expect.stringContaining('transitions[0]: "shows an appropriate error" leaves the result to the implementation ("appropriate")')],
    ]);
  });

  it("accepts a vague word next to a quoted literal, or a pending marker", () => {
    const quoted = MINIMAL.replace('outcome: ["reaches B"]', `outcome: ['shows the error message "Try again later"']`);
    const pending = MINIMAL.replace('outcome: ["reaches B"]', 'outcome: ["shows an error TBD(Q1: its text)"]');
    expect(outcomesOf(quoted)).toEqual([]);
    expect(outcomesOf(pending)).toEqual([]);
  });

  it("matches whole words only", () => {
    const src = MINIMAL.replace('outcome: ["reaches B"]', 'outcome: ["the mishandled order shows B"]');
    expect(outcomesOf(src)).toEqual([]);
  });

  it("checks rule case expected and scenario then", () => {
    const src = MINIMAL.replace(
      "scenarios:\n  - { id: SC-001, name: happy path, path: [go] }",
      `scenarios:
  - { id: SC-001, name: happy path, path: [go], then: ["the order is handled correctly"] }
rules:
  - id: RULE-001
    name: fee
    cases:
      - { input: before, expected: "no fee" }
      - { input: after, expected: "the fee is shown accordingly" }`,
    );
    expect(outcomesOf(src).map((f) => f.message)).toEqual([
      expect.stringContaining("rules[RULE-001].cases[1]"),
      expect.stringContaining("scenarios[SC-001].then"),
    ]);
  });

  it("warns on a transition to its own state whose outcome says nothing changes", () => {
    expect(outcomesOf(withRefresh("nothing changes")).map((f) => f.message)).toEqual([
      expect.stringContaining("A × refresh → A: returns to its own state and its outcome says nothing changes. Declare it ignored: true"),
    ]);
  });

  it("accepts a transition to its own state that changes what is shown", () => {
    expect(outcomesOf(withRefresh('the list shows \\"Updated just now\\"'))).toEqual([]);
  });
});
