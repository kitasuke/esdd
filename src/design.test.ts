import { afterEach, describe, expect, it } from "vitest";
import { configure } from "./config.ts";
import { checkConcerns, checkDesign, checkReportConcerns, openPointIdsIn, parseDesignDoc, refsIn, stripTags } from "./design.ts";
import { parseIR } from "./parse.ts";
import type { Model } from "./types.ts";

function model(source: string): Model {
  const { model, findings } = parseIR(source);
  if (!model) throw new Error(`could not parse the IR: ${JSON.stringify(findings)}`);
  return model;
}

const IR = `
usecase: UC-TEST-001
name: Order
source: { spec: "https://example.com/spec", version: "v1" }
initial: A
states:
  - { id: A }
  - { id: B, terminal: true }
events:
  - { id: go, actor: customer }
  - { id: pack, actor: warehouse }
transitions:
  - { from: A, on: go, to: B, outcome: ['"Done" is shown'] }
  - { from: A, on: pack, to: A, outcome: [packed] }
races:
  - { state: A, between: [go, pack], winner: go, outcome: ['"Done" is shown'] }
inputs:
  - { id: note, kind: field, conditions: [empty, boundary] }
rules:
  - id: RULE-001
    name: fee
    cases:
      - { input: before packing, expected: no fee, covers: "note×empty" }
      - { input: after packing, expected: a fee, covers: "note×boundary" }
scenarios:
  - { id: SC-001, name: proceed, path: [go], critical: true, given: [an order], when: [go], then: ['"Done" is shown'] }
`;

const CONCERNS = `
## Concerns

| Concern | Answer |
| --- | --- |
| Concurrent requests | the row lock serializes them |
| Downstream identity | n/a: no component calls another |
| Lost responses | n/a: no external call |
| Undocumented errors | n/a: no external call |
| Tightening switches | n/a: nothing is switched on |
| Done once | n/a: nothing is set up once and kept; each screen reads the order when it opens |
| Periodic jobs | n/a: nothing runs on a schedule; the refund job runs once per cancellation |
| Terms | checked against the glossary |
`;

const doc = (behaviorRows: string, rest = "", openPoints = "| O1 | a question | a proposal | PRD owner |", concerns = CONCERNS) => `
# Design doc
${concerns}
## Behavior

| Constraint | Enforced at | What the user sees | IR |
| --- | --- | --- | --- |
${behaviorRows}

${rest}

## Open points

| Id | Question | Proposal | Who decides |
| --- | --- | --- | --- |
${openPoints}
`;

const FULL = [
  "| go is accepted | API | \"Done\" is shown | `A × go`, race `A` |",
  "| the note is checked | API, client | no fee before packing | RULE-001, `note×empty`, `note×boundary` |",
].join("\n");

const run = (source: string, models = [model(IR)]) => checkDesign(parseDesignDoc(source), models);
const checks = (source: string) => run(source).map((f) => `${f.level} ${f.check}: ${f.message}`);

afterEach(() => configure({}));

describe("checkDesign", () => {
  it("passes a doc whose rows name every IR item and whose open points are complete", () => {
    expect(run(doc(FULL, "`pack` belongs to the warehouse integration."))).toEqual([]);
  });

  it("needs a behavior section with a four-column table", () => {
    expect(checks("# Design doc\n\nno table")).toEqual([expect.stringMatching(/^error design-behavior: no behavior section/)]);
    expect(checks("## Behavior\n\n| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |")).toEqual([
      expect.stringMatching(/^error design-behavior: .*has 4 columns .*it has 3$/),
    ]);
    expect(checks("## Behavior\n\n| a | b | c | IR | note |\n| - | - | - | - | - |\n| 1 | 2 | 3 | RULE-001 | x |")).toEqual([
      expect.stringMatching(/^error design-behavior: .*has 4 columns .*it has 5$/),
    ]);
  });

  it("refuses an empty column and an IR column cut short with an ellipsis", () => {
    expect(checks(doc("| go is accepted |  | \"Done\" is shown | `A × go`, … |", "`pack` race `A` RULE-001 note"))).toEqual([
      expect.stringMatching(/error design-behavior: line \d+: the "Enforced at" column is empty/),
      expect.stringMatching(/error design-behavior: .*not with "…"/),
    ]);
  });

  it("refuses a reference that is not in the IRs", () => {
    const found = checks(doc(`${FULL}\n| x | API | y | \`B × go\`, RULE-009 |`, "`pack`")).filter((f) => f.includes("design-refs"));
    expect(found).toEqual([expect.stringMatching(/B×go is not in the IRs/), expect.stringMatching(/RULE-009 is not in the IRs/)]);
  });

  it("asks a proposed row and a row with no IR place yet to name an open point in the list", () => {
    const found = checks(
      doc(
        [
          FULL,
          "| a limit | API | proposed: the button hides at 10 | none yet: `attachments×boundary` |",
          "| a second limit | API | proposed: a notice (O7) | `A × go` |",
          "| a third limit | API | proposed: a notice (O1) | none yet: `TBD(O1)` |",
        ].join("\n"),
        "`pack`",
      ),
    );
    expect(found).toEqual([
      expect.stringMatching(/error design-open-points: .*a proposed row names the open point that decides it \("a limit"\)/),
      expect.stringMatching(/error design-open-points: .*O7 is not in the open points/),
    ]);
  });

  it("asks every open point for a unique id, a proposal and who decides", () => {
    const found = checks(doc(FULL, "`pack`", ["| O1 | q | p | PRD owner |", "| O1 | q |  | implementation team |", "| O2 | q | p |  |"].join("\n")));
    expect(found).toEqual([
      expect.stringMatching(/O1 is used twice/),
      expect.stringMatching(/O1 has no proposal/),
      expect.stringMatching(/O2 does not say who decides/),
    ]);
  });

  it("warns about IR items with no row that the doc does not name elsewhere", () => {
    expect(checks(doc("| go is accepted | API | \"Done\" is shown | `A × go` |"))).toEqual([
      expect.stringMatching(/^warn design-coverage: UC-TEST-001: 5 IR item\(s\) .*: A × pack, race A, RULE-001, note×empty, note×boundary$/),
    ]);
    // naming the event, the rule and the input elsewhere (left to another part, no row) is enough
    expect(checks(doc("| go is accepted | API | \"Done\" is shown | `A × go` |", "`pack` is the warehouse's. No row: RULE-001 and the note."))).toEqual([]);
  });

  it("reads the headings, columns and markers a team names in its own words, and a project's own references", () => {
    configure({
      designDoc: {
        behaviorHeadings: ["Consequences"],
        openPointHeadings: ["Decisions to make"],
        idHeaders: ["No."],
        proposalHeaders: ["Suggested"],
        deciderHeaders: ["Owner"],
        proposed: ["suggested:"],
        noPlace: ["no place yet"],
        concerns: [],
      },
    });
    const source = [
      "# Consequences",
      "",
      "| Rule | Layer | Seen | IR |",
      "| --- | --- | --- | --- |",
      "| up to 200 characters | API | 201 characters are refused | F3, F4 |",
      "| how to count | API | suggested: count what the eye sees (Q3) | F6 |",
      "| a new limit | API | suggested: refuse (Q4) | no place yet |",
      "| region | API | hidden | F99 |",
      "",
      "# Decisions to make",
      "",
      "| No. | Point | Suggested | Owner |",
      "| --- | --- | --- | --- |",
      "| Q3 | counting | graphemes | spec owner |",
      "| Q4 | limit | refuse | spec owner |",
    ].join("\n");
    const found = checkDesign(parseDesignDoc(source), [], { extraRefs: ["F3", "F4", "F6", "F7"], extraRefPatterns: [/\bF\d+\b/] });
    expect(found.map((f) => `${f.check}: ${f.message}`)).toEqual([
      expect.stringMatching(/^design-refs: line 8: F99 is not in the IRs$/),
      expect.stringMatching(/^design-coverage: 1 IR item\(s\) .*: F7$/),
    ]);
  });
});

describe("checkConcerns", () => {
  const concerns = (rows: string[]) => checkConcerns(parseDesignDoc(doc(FULL, "`pack`", undefined, `## Concerns\n\n| Concern | Answer |\n| --- | --- |\n${rows.join("\n")}\n`)));
  const messages = (rows: string[]) => concerns(rows).map((f) => f.message);
  const all = CONCERNS.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| Concern"));

  it("needs the section when the configuration names concerns, and not when it names none", () => {
    expect(checks(doc(FULL, "`pack`", undefined, ""))).toEqual([expect.stringMatching(/^error design-concerns: no concerns section .*Concurrent requests, .*Terms\)$/)]);
    configure({ designDoc: { concerns: [] } });
    expect(checks(doc(FULL, "`pack`", undefined, ""))).toEqual([]);
  });

  it("asks every concern for a row with an answer, and a reason after a not-applicable word", () => {
    expect(messages(all.filter((l) => !l.includes("Lost responses")))).toEqual([expect.stringMatching(/no row for "Lost responses"/)]);
    expect(messages(all.map((l) => (l.includes("Terms") ? "| Terms |  |" : l.includes("Lost") ? "| Lost responses | n/a: |" : l)))).toEqual([
      expect.stringMatching(/"Lost responses" is marked n\/a: with no reason/),
      expect.stringMatching(/"Terms" has no answer/),
    ]);
  });

  it("refuses an open point an answer names that is not in the list", () => {
    expect(messages(all.map((l) => (l.includes("Concurrent") ? "| Concurrent requests | the lock (O1); the counter (O9) |" : l)))).toEqual([
      expect.stringMatching(/O9 is not in the open points/),
    ]);
  });

  const report = (opts: { concurrent?: string; questions?: boolean; quoted?: boolean } = {}) =>
    [
      "# Review",
      "",
      ...(opts.questions === false ? [] : ["## Questions", "", "| Id | Question |", "| - | - |", "| Q1 | Who wins? |", "| W1 | What shows? |", ""]),
      ...(opts.quoted ? ["## The doc's open points", "", "| Id | Proposal | Who decides |", "| - | - | - |", "| O1 | lock | implementation team |", ""] : []),
      "## Concerns",
      "",
      "| Concern | Finding |",
      "| - | - |",
      ...all.map((l) => (l.includes("Concurrent") && opts.concurrent ? `| Concurrent requests | ${opts.concurrent} |` : l.replace("| Terms |", "| Terms (glossary) |"))),
      "",
    ].join("\n");

  it("reads a review report, matching the concern at the start of the cell", () => {
    expect(checkReportConcerns(report())).toEqual([]);
  });

  it("reads the ids of a report that splits its questions by tier", () => {
    const split = report({ concurrent: "two tabs (Q1, W1)", questions: false }).replace(
      "## Concerns",
      ["## Must-ask questions", "", "| Id | Question |", "| - | - |", "| Q1 | Who wins? |", "", "## Assumptions", "", "| Id | Applied answer |", "| - | - |", "| W1 | the first |", "", "## Concerns"].join("\n"),
    );
    expect(checkReportConcerns(split)).toEqual([]);
    expect(checkReportConcerns(split.replace("| W1 | the first |", "| W2 | the first |")).map((f) => f.message)).toEqual([
      expect.stringMatching(/W1 is not in the question list$/),
    ]);
  });

  it("checks the ids a report's answers cite against its question list, not a quoted open points table", () => {
    expect(checkReportConcerns(report({ concurrent: "two tabs (Q1, W1)", quoted: true }))).toEqual([]);
    expect(checkReportConcerns(report({ concurrent: "the lock (O1, Q7)", quoted: true })).map((f) => f.message)).toEqual([
      expect.stringMatching(/O1 is not in the question list$/),
      expect.stringMatching(/Q7 is not in the question list$/),
    ]);
    expect(checkReportConcerns(report({ concurrent: "two tabs (Q1)", questions: false })).map((f) => f.message)).toEqual([
      expect.stringMatching(/Q1 is not in the question list \(no "Questions" or "Must-ask questions" or "Assumptions" table\)$/),
    ]);
  });
});

describe("refsIn", () => {
  it("reads cells, input cells, races and ids, and leaves markers out", () => {
    expect(refsIn("`PLACED × cancel`, race `PACKED`, RULE-001, note×boundary, `TBD(O2)` and ASSUMED(W4)")).toEqual([
      "race PACKED",
      "PLACED×cancel",
      "note×boundary",
      "RULE-001",
    ]);
  });
});

describe("openPointIdsIn", () => {
  it("reads ids from markers and parentheses", () => {
    expect(openPointIdsIn("proposed: shown (O2) | none yet: `TBD(O3)` | (Q4, R1) | (not an id)")).toEqual(["O3", "O2", "Q4", "R1"]);
  });

  it("takes only what the open point pattern matches, so other ids in parentheses are left alone", () => {
    configure({ designDoc: { openPointId: "[QWR]\\d+" } });
    expect(openPointIdsIn("refused (F3) for now (Q2. see the thread)")).toEqual(["Q2"]);
  });

  it("reads ids in full-width parentheses separated by an ideographic comma", () => {
    expect(openPointIdsIn("\uFF08Q4\u3001R1\uFF09")).toEqual(["Q4", "R1"]);
  });
});

describe("stripTags", () => {
  it("drops tags, overlapping tags and stray brackets, and keeps the text around a lone bracket", () => {
    expect(stripTags("<u>Open points</u>")).toBe("Open points");
    expect(stripTags("<<u>u>Open points")).toBe("uOpen points"); // same as before: no tag survives
    expect(stripTags("a < b")).toBe("a  b");
    expect(stripTags("a > b")).toBe("a  b");
    expect(stripTags("<script>x</script>")).toBe("x");
  });
});
