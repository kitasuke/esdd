import { afterEach, describe, expect, it } from "vitest";
import { configure } from "./config.ts";
import { parseIR } from "./parse.ts";
import { checkPrd, checkProfile, DEFAULT_PROFILE, mergeProfile, parsePrd, renderPrd, renderQuestions } from "./prd.ts";
import { parseDesignDoc } from "./design.ts";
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
  - { id: A, label: waiting }
  - { id: B, label: done, terminal: true }
events:
  - { id: go, label: proceed, actor: operator }
  - { id: back, actor: customer }
  - { id: undo, actor: customer }
transitions:
  - from: A
    on: go
    to: B
    outcome: ['"Done" is shown']
  - from: A
    on: [back, undo]
    impossible: true
    reason: a waiting order cannot go back
scenarios:
  - { id: SC-001, name: proceed, path: [go], critical: true, given: [an order], when: [proceed], then: ['"Done" is shown', a mail is sent] }
`;

const FRAME = `
prd: PRD-TEST
title: Test feature
status: draft
summary: one line
problem: [it is slow]
users:
  - { id: operator, description: the person who proceeds }
goals:
  - { id: G1, statement: faster, metric: median time, target: TBD }
non_goals: []
usecases: [test.usecase.yaml]
sections:
  rollout: all at once
`;

function frame(source = FRAME) {
  const { frame, findings } = parsePrd(source);
  if (!frame) throw new Error(`could not parse the frame: ${JSON.stringify(findings)}`);
  return frame;
}

describe("parsePrd", () => {
  it("accepts a complete frame", () => {
    expect(parsePrd(FRAME).findings).toEqual([]);
  });

  it("requires a metric for every goal and an explicit non_goals", () => {
    const { frame, findings } = parsePrd(FRAME.replace(", metric: median time", "").replace("non_goals: []\n", ""));
    expect(frame).toBeUndefined();
    expect(findings.map((f) => f.message)).toEqual([
      "goals[0]: metric is required (write TBD if it is not decided yet)",
      "non_goals is required (write [] when nothing is left out on purpose)",
    ]);
  });
});

describe("checkPrd: rules that were prose", () => {
  it("asks a frame question for a proposal", () => {
    const asked = frame(`${FRAME}questions:\n  - { id: Q1, question: "Who may cancel?" }\n`);
    expect(checkPrd(asked, []).filter((f) => f.check === "prd-questions").map((f) => f.message)).toContain(
      "Q1: no proposal. Give the owner an answer to accept or change",
    );
  });

  it("accepts a draft frame with no usecase yet, and renders it", () => {
    const draft = FRAME.replace("usecases: [test.usecase.yaml]", "usecases: []");
    const { frame: f, findings } = parsePrd(draft);
    expect(findings).toEqual([]);
    expect(checkPrd(f!, []).filter((x) => x.level === "error")).toEqual([]);
    expect(renderPrd(f!, [], findings)).toContain("faster");
  });

  it("requires a usecase once the frame is past draft", () => {
    const { findings } = parsePrd(FRAME.replace("usecases: [test.usecase.yaml]", "usecases: []").replace("status: draft", "status: in_review"));
    expect(findings.map((x) => x.message)).toContain("usecases must list at least one IR file once the frame is past draft");
  });

  it("warns about a user who acts in no usecase", () => {
    const extra = frame(FRAME.replace("users:\n", "users:\n  - { id: auditor, description: reads the log }\n"));
    expect(checkPrd(extra, [model(IR)]).filter((f) => f.message.startsWith("users:")).map((f) => f.message)).toEqual([
      "users: auditor acts in no usecase. Add what they do, or remove them",
    ]);
  });

  it("refuses one assumption id declared differently in two IRs", () => {
    const withAssumption = (usecase: string, proposal: string) =>
      model(
        `${IR.replace("UC-TEST-001", usecase)}assumptions:\n  - { id: W1, question: what is shown, proposal: ${proposal}, basis: the spec }\n`,
      );
    const findings = checkPrd(frame(), [withAssumption("UC-TEST-001", "Done"), withAssumption("UC-TEST-002", "Finished")]);
    expect(findings.filter((f) => f.check === "prd-assumptions").map((f) => f.message)).toEqual([
      "W1 is declared differently in UC-TEST-001 and UC-TEST-002 (proposal). One id is one decision: declare it the same in each IR",
    ]);
    expect(checkPrd(frame(), [withAssumption("UC-TEST-001", "Done"), withAssumption("UC-TEST-002", "Done")]).some((f) => f.check === "prd-assumptions")).toBe(false);
  });

  it("refuses an open point id two design docs define, and an implementation team point in the frame's questions", () => {
    const points = (rows: string) =>
      parseDesignDoc(`## Open points\n\n| Id | Question | Proposal | Who decides |\n| --- | --- | --- | --- |\n${rows}\n`);
    const asked = frame(`${FRAME}questions:\n  - { id: O2, question: "a double press?", proposal: no }\n`);
    const findings = checkPrd(asked, [], [
      { spec: "api.md", doc: points("| O1 | q | p | PRD owner |\n| O2 | q | p | implementation team |") },
      { spec: "app.md", doc: points("| O1 | q | p | PRD owner |") },
    ]);
    expect(findings.filter((f) => f.check === "prd-design-docs").map((f) => f.message)).toEqual([
      "questions: O2 is decided by the implementation team (api.md), so it stays in the design doc's open points, not in the PRD",
      "O1 is an open point in both api.md and app.md. Ids are unique across the design docs of one PRD",
    ]);
  });
});

describe("checkPrd", () => {
  it("turns TBD markers into warns and flags actors the users list does not name", () => {
    const messages = checkPrd(frame(), [model(IR)]).map((f) => `${f.level} ${f.check} ${f.message}`);
    expect(messages).toEqual([
      "warn prd-pending goals[G1].target: an unanswered marker (TBD) remains. Ask the PRD owner",
      'warn prd-actors UC-TEST-001: the actor "customer" of event back is not among users. Say who it is',
      'warn prd-actors UC-TEST-001: the actor "customer" of event undo is not among users. Say who it is',
    ]);
  });

  it("turns a marker in a user's description or a non-goal into a warn", () => {
    const marked = frame(FRAME.replace("the person who proceeds", "TBD").replace("non_goals: []", "non_goals: [TBD]"));
    expect(checkPrd(marked, []).filter((f) => f.check === "prd-pending").map((f) => f.message)).toEqual([
      "users[operator].description: an unanswered marker (TBD) remains. Ask the PRD owner",
      "goals[G1].target: an unanswered marker (TBD) remains. Ask the PRD owner",
      "non_goals[0]: an unanswered marker (TBD) remains. Ask the PRD owner",
    ]);
  });

  it("keeps an unanswered question of the frame open", () => {
    const asked = frame(`${FRAME}questions:\n  - { question: "Who may cancel?", proposal: the operator }\n`);
    expect(checkPrd(asked, []).filter((f) => f.check === "prd-questions").map((f) => f.message)).toEqual([
      "an open question remains: Who may cancel?. Ask the PRD owner",
    ]);
    expect(parsePrd(`${FRAME}questions:\n  - { proposal: x }\n`).findings.map((f) => f.message)).toEqual(["questions[0]: question is required"]);
  });

  it("rejects the same usecase linked twice", () => {
    const m = model(IR);
    expect(checkPrd(frame(), [m, m]).filter((f) => f.level === "error").map((f) => f.check)).toEqual(["prd-usecases"]);
  });
});

describe("design_docs", () => {
  afterEach(() => configure({}));
  const withSources = (sources: string) =>
    model(IR.replace('source: { spec: "https://example.com/spec", version: "v1" }', `source: { spec: "https://example.com/spec", version: "v1", sources: ${sources} }`));
  const withDocs = (docs: string) => frame(FRAME.replace("usecases:", `design_docs: ${docs}\nusecases:`));
  const docFindings = (f: ReturnType<typeof frame>, m: Model) =>
    checkPrd(f, [m]).filter((x) => x.check === "prd-design-docs").map((x) => `${x.level} ${x.message}`);

  it("requires a link for each entry and refuses one listed twice", () => {
    const { findings } = parsePrd(FRAME.replace("usecases:", 'design_docs: [{ label: notes }, { spec: "d" }, { spec: "d" }]\nusecases:'));
    expect(findings.map((f) => f.message)).toEqual([
      "design_docs[0]: spec (a link to the design doc) is required",
      "design_docs[2]: d is listed twice",
    ]);
  });

  it("passes when the frame lists exactly the design docs the IRs were converted from", () => {
    const m = withSources('[{ spec: "https://example.com/design", label: design doc }, { spec: "https://example.com/repo", label: implementation }]');
    expect(docFindings(withDocs('[{ spec: "https://example.com/design" }]'), m)).toEqual([]);
  });

  it("warns about a design doc an IR used that the PRD does not link, and one the PRD links that no IR used", () => {
    const m = withSources('[{ spec: "https://example.com/design", label: "design doc: notes" }]');
    expect(docFindings(withDocs('[{ spec: "https://example.com/other" }]'), m)).toEqual([
      "warn UC-TEST-001: the design doc https://example.com/design is a source of the IR but not in design_docs. Link it from the PRD",
      "warn design_docs: https://example.com/other is in no IR's source.sources. Read it into the IRs, or remove it if it states no behavior",
    ]);
    expect(docFindings(frame(), m)).toHaveLength(1);
  });

  it("recognizes design docs by the labels a project configures", () => {
    configure({ designDocLabels: ["PDD"] });
    const m = withSources('[{ spec: "https://example.com/design", label: "PDD notes" }, { spec: "https://example.com/x", label: design doc }]');
    expect(docFindings(frame(), m)).toEqual([
      "warn UC-TEST-001: the design doc https://example.com/design is a source of the IR but not in design_docs. Link it from the PRD",
    ]);
  });

  it("lists the design docs in the rendered PRD, and leaves the section out when there are none", () => {
    const ucs = [{ file: "test.usecase.yaml", model: model(IR) }];
    const md = renderPrd(withDocs('[{ spec: "https://example.com/design", label: Notes design }, { spec: "https://example.com/b" }]'), ucs, []);
    expect(md).toContain("## Design docs\n\n- [Notes design](https://example.com/design)\n- https://example.com/b\n");
    expect(renderPrd(frame(), ucs, [])).not.toContain("## Design docs");
  });

  it("renders a case input that is a map as key: value, not as JSON", () => {
    const withRule = `${IR}rules:
  - id: RULE-001
    name: shown when
    cases:
      - { input: { status: open, mine: true }, expected: the button is shown }
      - { input: { status: closed, mine: true }, expected: the button is hidden }
`;
    const md = renderPrd(frame(), [{ file: "test.usecase.yaml", model: model(withRule) }], []);
    expect(md).toContain("| status: open, mine: true | the button is shown |");
    expect(md).not.toContain('{"status"');
  });

  it("keeps only the heading when marked always and the frame lists none", () => {
    const ucs = [{ file: "test.usecase.yaml", model: model(IR) }];
    const profile = mergeProfile({ sections: [{ id: "design_docs", heading: "Design docs", always: true }, { id: "rollout", heading: "Rollout" }] });
    expect(renderPrd(frame(), ucs, [], profile)).toBe("# Test feature\n\n`PRD-TEST` · draft\n\n## Design docs\n\n## Rollout\n\nall at once\n");
  });

  it("warns when the profile does not place them", () => {
    const profile = mergeProfile({ sections: [{ id: "summary", heading: "TL;DR" }, { id: "rollout", heading: "Rollout" }] });
    expect(checkProfile(withDocs('[{ spec: "d" }]'), profile).map((f) => f.message)).toEqual([
      "design_docs is not placed by the profile, so the rendered PRD leaves it out",
    ]);
  });
});

describe("frame questions with id and severity", () => {
  const ucs = [{ file: "test.usecase.yaml", model: model(IR) }];
  const withQuestions = (qs: string) => frame(FRAME.replace("sections:", `questions:\n${qs}\nsections:`));

  it("lists scope first, then critical, then the open fields and the rest, each with its id", () => {
    const f = withQuestions(
      [
        '  - { id: R1, question: "Is a reminder sent?", severity: suggestion }',
        '  - { id: Q2, question: "Can it be undone?", proposal: "No", severity: critical }',
        '  - { id: Q1, question: "Does this PRD build refunds?", scope: true }',
      ].join("\n"),
    );
    const md = renderPrd(f, ucs, checkPrd(f, ucs.map((u) => u.model)));
    const at = (s: string) => md.indexOf(s);
    expect(at("**Q1** Does this PRD build refunds?")).toBeGreaterThan(-1);
    expect(at("**Q1** Does")).toBeLessThan(at("**Q2** Can it be undone? (proposed: No)"));
    expect(at("**Q2** Can")).toBeLessThan(at("(faster)"));
    expect(at("(faster)")).toBeLessThan(at("**R1** Is a reminder sent?"));
    expect(checkPrd(f, []).filter((x) => x.check === "prd-questions").map((x) => x.message)).toContain(
      "an open question remains: Q2: Can it be undone?. Ask the PRD owner",
    );
  });

  it("lists an IR marker whose id the profile marks critical before the frame's open fields", () => {
    const m = model(IR.replace(`outcome: ['"Done" is shown']`, `outcome: ['"Done" is shown', "TBD(Q1: is a mail sent?)"]`).replace("a mail is sent]", "'TBD(Q1: to whom?)']"));
    const f = withQuestions('  - { id: R1, question: "Is a reminder sent?" }');
    const plain = renderPrd(f, [{ file: "t", model: m }], []);
    // one id, two texts: both parts of the question are kept
    expect(plain).toContain("TBD(Q1: is a mail sent?) / TBD(Q1: to whom?)");
    const q1 = "TBD(Q1: is a mail sent?) / TBD(Q1: to whom?)";
    expect(plain.indexOf(q1)).toBeGreaterThan(plain.indexOf("(faster)"));
    const md = renderPrd(f, [{ file: "t", model: m }], [], mergeProfile({ critical_ids: "^Q\\d" }));
    expect(md.indexOf(q1)).toBeLessThan(md.indexOf("(faster)"));
    expect(md.indexOf("(faster)")).toBeLessThan(md.indexOf("**R1** Is a reminder sent?"));
  });

  it("lists two markers with different ids in one place as two questions, each with its own words", () => {
    const m = model(IR.replace(`outcome: ['"Done" is shown']`, `outcome: ['"Done" is shown', "TBD(Q1: is a mail sent (and when)?) TBD(Q2: is a toast shown?)"]`));
    const md = renderPrd(withQuestions('  - { id: R1, question: "Is a reminder sent?" }'), [{ file: "t", model: m }], []);
    const open = md.slice(md.indexOf("## Open questions"));
    const lines = open.split("\n").filter((l) => l.includes("TBD(Q"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("TBD(Q1: is a mail sent (and when)?)");
    expect(lines[0]).not.toContain("Q2");
    expect(lines[1]).toContain("TBD(Q2: is a toast shown?)");
  });

  it("refuses an unknown severity", () => {
    const { findings } = parsePrd(FRAME.replace("sections:", 'questions:\n  - { question: "x", severity: high }\nsections:'));
    expect(findings.map((f) => f.message)).toEqual(["questions[0]: severity must be one of critical / warning / suggestion"]);
  });
});

describe("checkProfile", () => {
  it("warns about sections the profile requires but the frame lacks, and frame sections it does not place", () => {
    const profile = mergeProfile({ sections: [{ id: "summary", heading: "Summary" }, { id: "ui", heading: "UI", required: true }] });
    expect(checkProfile(frame(), profile).map((f) => f.message)).toEqual([
      "sections.rollout is not placed by the profile, so the rendered PRD leaves it out",
      "sections.ui (UI) is required by the profile but missing",
    ]);
  });
});

describe("renderQuestions", () => {
  const OPEN = `
usecase: UC-OPEN-001
name: Open
source: { spec: "https://example.com/spec" }
initial: A
states:
  - { id: A, label: waiting }
  - { id: B, label: done, terminal: true }
events:
  - { id: go, label: proceed, actor: operator }
  - { id: cancel, label: cancel, actor: customer }
transitions:
  - { from: A, on: go, to: B, outcome: ["TBD(Q1: what is shown)"] }
scenarios:
  - { id: SC-001, name: proceed, path: [go] }
assumptions:
  - { id: W1, question: Is a mail sent?, proposal: No mail, basis: the spec lists no notification }
`;
  it("words an IR's findings as the PRD does, without a frame", () => {
    const md = renderQuestions([model(OPEN)]);
    expect(md).toContain("**Open: waiting × proceed**: TBD(Q1: what is shown)");
    expect(md).toContain("While waiting, what happens when customer does “cancel”?");
    expect(md).toContain("| W1 | Is a mail sent? | No mail | the spec lists no notification |");
    expect(md).not.toContain("exhaustiveness");
  });
  it("lists an assumption declared by several IRs once", () => {
    const other = OPEN.replace("UC-OPEN-001", "UC-OPEN-002").replace("name: Open", "name: Other");
    const md = renderQuestions([model(OPEN), model(other)]);
    expect(md.match(/\| W1 \|/g)).toHaveLength(1);
    // the marker is the same question in both IRs, so it is one line with both places
    expect(md).toContain("**Open: waiting × proceed / Other: waiting × proceed**: TBD(Q1: what is shown)");
    expect(md.match(/TBD\(Q1/g)).toHaveLength(1);
  });
  it("names actors from the profile when there is no frame", () => {
    const md = renderQuestions([model(OPEN)], mergeProfile({ actors: { customer: "the shopper" } }));
    expect(md).toContain("what happens when the shopper does “cancel”?");
  });
  it("uses the profile's phrases", () => {
    const md = renderQuestions([model(OPEN)], mergeProfile({ phrases: { undeclared: "{state}: {event} by {actor}?" } }));
    expect(md).toContain("- **Open**: waiting: cancel by customer?");
  });
  it("says so when nothing is open", () => {
    expect(renderQuestions([model(IR)])).toContain(DEFAULT_PROFILE.labels.open_questions_none);
  });
});

describe("renderPrd", () => {
  const ucs = [{ file: "test.usecase.yaml", model: model(IR) }];

  it("writes requirements from transitions and one line per impossible declaration", () => {
    const md = renderPrd(frame(), ucs, []);
    expect(md).toContain("- While waiting, when operator does “proceed”, the system shall move to done.\n  - \"Done\" is shown");
    expect(md).toContain("- While waiting, “back” / “undo” does not occur: a waiting order cannot go back.");
    expect(md).toContain("  - Then \"Done\" is shown\n  - And a mail is sent");
  });

  it("shows each open marker as the text to complete, under the heading the reader sees it in", () => {
    const md = renderPrd(frame(), ucs, checkPrd(frame(), [ucs[0]!.model]), DEFAULT_PROFILE);
    const open = md.slice(md.indexOf("## Open questions"));
    expect(open).toContain("- **Goals and metrics G1 Target**: TBD (faster)");
    expect(open).not.toContain("goals[G1].target");
    expect(open).toContain("- **Order**: Who is customer, who does “back”?");
    expect(open).not.toContain("is not among users");
  });

  it("lists the frame's scope questions first, before the frame's open fields", () => {
    const asked = frame(
      `${FRAME}questions:\n  - { question: "Who may cancel?", proposal: the operator }\n  - { question: "Does this PRD build refunds?", proposal: not here, scope: true }\n`,
    );
    const open = renderPrd(asked, ucs, checkPrd(asked, [ucs[0]!.model])).split("## Open questions")[1]!;
    const lines = open.split("\n").filter((l) => l.startsWith("- "));
    expect(lines[0]).toBe("- Does this PRD build refunds? (proposed: not here)");
    expect(open.indexOf("Who may cancel?")).toBeGreaterThan(open.indexOf("Goals and metrics G1 Target"));
  });

  it("refuses a scope that is not true or false", () => {
    expect(parsePrd(`${FRAME}questions:\n  - { question: x, scope: yes please }\n`).findings.map((f) => f.message)).toEqual([
      "questions[0]: scope must be true or false",
    ]);
  });

  it("puts the IR's open markers and its other findings in the open questions", () => {
    const pending = [{ file: "test.usecase.yaml", model: model(IR.replace("a mail is sent", "the mail subject is TBD")) }];
    const open = renderPrd(frame(), pending, []).split("## Open questions")[1]!;
    expect(open).toContain("- **Order: proceed**: the mail subject is TBD");
    expect(open).not.toContain("unanswered spec-question marker");
  });

  it("shows a marker with an id once, with every place it appears", () => {
    const ir = IR.replace(`outcome: ['"Done" is shown']`, `outcome: ['the mail subject is TBD(Q1: which subject)']`).replace(
      "a mail is sent",
      "'the mail subject is TBD(Q1: which subject)'",
    );
    const open = renderPrd(frame(), [{ file: "test.usecase.yaml", model: model(ir) }], []).split("## Open questions")[1]!;
    expect(open).toContain("- **Order: waiting × proceed / proceed**: the mail subject is TBD(Q1: which subject)");
    expect(open.match(/TBD\(Q1/g)).toHaveLength(1);
  });

  it("groups a text that repeats an id with a text that carries it once", () => {
    const ir = IR.replace(`outcome: ['"Done" is shown']`, `outcome: ['subject TBD(Q1), body TBD(Q1)']`).replace(
      "a mail is sent",
      "'subject TBD(Q1)'",
    );
    const open = renderPrd(frame(), [{ file: "test.usecase.yaml", model: model(ir) }], []).split("## Open questions")[1]!;
    expect(open).toContain("- **Order: waiting × proceed / proceed**: subject TBD(Q1), body TBD(Q1)");
    expect(open.split("\n").filter((l) => l.includes("TBD(Q1)"))).toHaveLength(1);
  });

  it("keeps a marker without an id at each place", () => {
    const ir = IR.replace(`outcome: ['"Done" is shown']`, `outcome: ['the mail subject is TBD']`).replace("a mail is sent", "the mail subject is TBD");
    const open = renderPrd(frame(), [{ file: "test.usecase.yaml", model: model(ir) }], []).split("## Open questions")[1]!;
    expect(open).toContain("- **Order: waiting × proceed**: the mail subject is TBD");
    expect(open).toContain("- **Order: proceed**: the mail subject is TBD");
  });

  it("folds the sub-sections the profile names into <details> blocks", () => {
    const md = renderPrd(frame(), ucs, [], mergeProfile({ fold: ["not_applicable", "inputs"] }));
    expect(md).toContain("<details>\n<summary>Cases that do not occur</summary>");
    expect(md).toContain("a waiting order cannot go back");
    expect(md).not.toContain("#### Cases that do not occur");
    expect(md).toContain("#### Requirements");
  });

  it("rewrites ASSUMED(<id>) with the profile's wording", () => {
    const assumed = IR.replace("a waiting order cannot go back", "a waiting order cannot go back ASSUMED(W1)").replace(
      "scenarios:",
      "assumptions:\n  - { id: W1, question: can it go back?, proposal: no, basis: the spec says so }\nscenarios:",
    );
    const md = renderPrd(frame(), [{ file: "test.usecase.yaml", model: model(assumed) }], [], mergeProfile({ phrases: { assumed: " [W{id}]" } }));
    expect(md).toContain("a waiting order cannot go back [WW1].");
    expect(md).not.toContain("ASSUMED(");
  });

  it("lays out sections and phrases by the profile", () => {
    const profile = mergeProfile({
      sections: [{ id: "rollout", heading: "Rollout" }, { id: "use_cases", heading: "Behavior" }],
      phrases: { transition: "{state} → {to} on {event}" },
    });
    const md = renderPrd(frame(), ucs, [], profile);
    expect(md.match(/^## .*/gm)).toEqual(["## Rollout", "## Behavior"]);
    expect(md).toContain("all at once");
    expect(md).toContain("- waiting → done on proceed");
  });

  it("leaves out an optional free section the frame does not fill, and shows TBD for a required one", () => {
    const profile = mergeProfile({
      sections: [{ id: "notes", heading: "Notes" }, { id: "ui", heading: "UI", required: true }],
    });
    expect(renderPrd(frame(), ucs, [], profile)).toMatch(/\n## UI\n\nTBD\n$/);
  });

  it("follows a nested template: no title, heading-only groups, levels, and the usecase list", () => {
    const profile = mergeProfile({
      title: false,
      sections: [
        { heading: "Why", level: 1 },
        { id: "goals", heading: "Goals", level: 2 },
        { id: "use_case_list", heading: "Use cases", level: 1 },
        { id: "use_cases", heading: "Spec", level: 1 },
      ],
    });
    const md = renderPrd(frame(), ucs, [], profile);
    expect(md.match(/^#+ .*/gm)).toEqual([
      "# Why",
      "## Goals",
      "# Use cases",
      "# Spec",
      "## Order (UC-TEST-001)",
      "### Requirements",
      "### Cases that do not occur",
      "### Acceptance criteria",
    ]);
    expect(md).toContain("# Use cases\n\n- Order\n  - proceed\n");
  });

  it("keeps the heading of an empty section marked always", () => {
    const profile = mergeProfile({ sections: [{ id: "notes", heading: "Notes", always: true }, { id: "rollout", heading: "Rollout" }] });
    expect(renderPrd(frame(), ucs, [], profile)).toBe("# Test feature\n\n`PRD-TEST` · draft\n\n## Notes\n\n## Rollout\n\nall at once\n");
  });

  it("names actors by their label and words undeclared cells and races as questions with labels", () => {
    const labeled = frame(FRAME.replace("{ id: operator, description:", "{ id: operator, label: the clerk, description:"));
    const open = model(`
usecase: UC-TEST-002
name: Ticket
source: { spec: "https://example.com/spec" }
initial: OPEN
states:
  - { id: OPEN, label: open }
  - { id: OPEN_LATE, label: open late }
  - { id: CLOSED, label: closed, terminal: true }
  - { id: OPEN_LATE_ARCHIVED, label: archived, terminal: true }
events:
  - { id: close, label: close it, actor: operator }
  - { id: expire, label: let it expire, actor: system }
transitions:
  - { from: OPEN, on: close, to: CLOSED, outcome: ["closed is shown"] }
  - { from: OPEN, on: expire, to: OPEN_LATE, outcome: ["late is shown"] }
  - { from: OPEN_LATE, on: close, to: CLOSED, outcome: ["closed is shown"] }
scenarios:
  - { id: SC-001, name: close, path: [close] }
  - { id: SC-002, name: expire twice, path: [expire, expire] }
`);
    const md = renderPrd(labeled, [{ file: "t.usecase.yaml", model: open }], []);
    expect(md).toContain("- While open, when the clerk does “close it”, the system shall move to closed.");
    expect(md).toContain("- **Ticket**: While open late, what happens when system does “let it expire”?");
    expect(md).toContain(
      "- **Ticket**: While open, if the clerk does “close it” and system does “let it expire” at the same time, which one wins, and what does each side see?",
    );
    // a state nothing leads to is asked in the profile's words
    expect(md).toContain("- **Ticket**: Nothing leads to archived. How does it get there, or is it not needed?");
    expect(md).not.toContain("cannot be reached from initial");
    // the other findings keep the checker's words, with labels for ids
    expect(md).toContain("- **Ticket**: SC-002: path[1] let it expire cannot be executed from open late (no transition declared)");
    expect(md).not.toMatch(/\bOPEN_LATE\b/);
    // coverage is the author's to fill, not a question for the owner
    expect(md).not.toContain("not exercised by any scenario");
  });

  it("words a transition back to the same state as staying there", () => {
    const retry = model(`
usecase: UC-TEST-004
name: Retry
source: { spec: "https://example.com/spec" }
initial: FAILED
states:
  - { id: FAILED, label: failed }
  - { id: DONE, label: done, terminal: true }
events:
  - { id: retry_fails, label: retry and fail again, actor: operator }
  - { id: retry, label: retry, actor: operator }
transitions:
  - { from: FAILED, on: retry_fails, to: FAILED, outcome: ["an error is shown"] }
  - { from: FAILED, on: retry, to: DONE, outcome: ["done is shown"] }
scenarios:
  - { id: SC-001, name: retry, path: [retry_fails, retry] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: retry }], []);
    expect(md).toContain("- While failed, when operator does “retry and fail again”, the system shall stay in failed.");
    expect(md).toContain("- While failed, when operator does “retry”, the system shall move to done.");
  });

  it("writes a transition declared from several states once, naming every state", () => {
    const abort = model(`
usecase: UC-TEST-005
name: Trip
source: { spec: "https://example.com/spec" }
initial: GOING
states:
  - { id: GOING, label: going }
  - { id: THERE, label: there }
  - { id: WAITING, label: waiting }
  - { id: DONE, label: done, terminal: true }
events:
  - { id: arrive, label: arrive, actor: operator }
  - { id: abort, label: abort, actor: operator }
  - { id: finish, label: finish, actor: operator }
transitions:
  - { from: GOING, on: arrive, to: THERE, outcome: ["there is shown"] }
  - { from: [GOING, THERE], on: abort, to: WAITING, outcome: ["waiting is shown"] }
  - { from: [THERE, WAITING], on: finish, to: DONE, outcome: ["done is shown"] }
  - { from: [THERE, WAITING], on: arrive, impossible: true, reason: "already there" }
  - { from: WAITING, on: abort, impossible: true, reason: "nothing to abort" }
scenarios:
  - { id: SC-001, name: abort, path: [abort, finish] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: abort }], [], mergeProfile({ phrases: { impossible: "In {state}, 「{event}」 does not occur: {reason}." } }));
    expect(md.match(/the system shall move to waiting/g)).toHaveLength(1);
    expect(md).toContain("- While going / there, when operator does “abort”, the system shall move to waiting.");
    // events in one impossible declaration keep the quotes the profile's phrase uses
    expect(md).toContain("- In there / waiting, 「arrive」 does not occur: already there.");
  });

  it("shows only the lines that carry a marker of a long section, and the frame's open questions", () => {
    const f = frame(FRAME.replace("rollout: all at once", "ui: |\n    - a tab is added\n    - Figma: TBD\n    - the label is renamed") + "questions:\n  - { question: Who may cancel?, proposal: the operator }\n");
    const md = renderPrd(f, [{ file: "test.usecase.yaml", model: model(IR) }], checkPrd(f, [model(IR)]), mergeProfile({ sections: [{ id: "ui", heading: "UI" }, { id: "open_questions", heading: "Open questions" }] }));
    const open = md.slice(md.indexOf("## Open questions"));
    expect(open).toContain("- **UI**: Figma: TBD\n");
    expect(open).not.toContain("a tab is added");
    expect(open).toContain("- Who may cancel? (proposed: the operator)");
    expect(open.match(/Who may cancel\?/g)).toHaveLength(1);
  });

  it("asks once about races that share one event against the same actor", () => {
    const trip = model(`
usecase: UC-TEST-006
name: Trip
source: { spec: "https://example.com/spec" }
initial: GOING
states:
  - { id: GOING, label: going }
  - { id: THERE, label: there }
  - { id: DONE, label: done, terminal: true }
  - { id: CANCELED, label: canceled, terminal: true }
events:
  - { id: arrive, label: arrive, actor: driver }
  - { id: finish, label: finish, actor: driver }
  - { id: expire, label: expire, actor: system }
  - { id: cancel, label: cancel, actor: operator }
transitions:
  - { from: GOING, on: arrive, to: THERE, outcome: ["there is shown"] }
  - { from: THERE, on: finish, to: DONE, outcome: ["done is shown"] }
  - { from: GOING, on: expire, to: CANCELED, outcome: ["expired is shown"] }
  - { from: [GOING, THERE], on: cancel, to: CANCELED, outcome: ["canceled is shown"] }
  - { from: GOING, on: finish, impossible: true, reason: "not there yet" }
  - { from: THERE, on: [arrive, expire], impossible: true, reason: "already there" }
scenarios:
  - { id: SC-001, name: trip, path: [arrive, finish] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: trip }], []);
    const open = md.slice(md.indexOf("## Open questions"));
    // cancel races arrive (going), finish (there) and expire (going): one question per other actor
    expect(open).toContain(
      "- **Trip**: While going / there, if operator does “cancel” and driver does “arrive” / “finish” at the same time, which one wins, and what does each side see?",
    );
    expect(open).toContain("- **Trip**: While going, if operator does “cancel” and system does “expire” at the same time");
    expect(open).toContain("- **Trip**: While going, if driver does “arrive” and system does “expire” at the same time");
    expect(open.match(/at the same time/g)).toHaveLength(3);
  });

  it("asks in the profile's words about a state nothing leads out of and an input cell nothing covers", () => {
    const stuck = model(`
usecase: UC-TEST-007
name: Stuck
source: { spec: "https://example.com/spec" }
initial: OPEN
states:
  - { id: OPEN, label: open }
  - { id: LIMBO, label: limbo }
  - { id: DONE, label: done, terminal: true }
events:
  - { id: park, label: park, actor: operator }
  - { id: finish, label: finish, actor: operator }
transitions:
  - { from: OPEN, on: park, to: LIMBO, outcome: ["parked"] }
  - { from: OPEN, on: finish, to: DONE, outcome: ["done"] }
  - { from: LIMBO, on: [park, finish], impossible: true, reason: "nothing to do" }
inputs:
  - { id: note, kind: field }
scenarios:
  - { id: SC-001, name: finish, path: [finish] }
  - { id: SC-002, name: park, path: [park] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: stuck }], [], mergeProfile({ phrases: { uncovered: "{input}: {condition}?" } }));
    const open = md.slice(md.indexOf("## Open questions"));
    expect(open).toContain("- **Stuck**: Once in limbo, nothing leads out. How does it end?");
    expect(open).not.toContain("cannot reach any terminal state");
    expect(open).toMatch(/- \*\*Stuck\*\*: note: [^\n]+\?/);
    expect(open).not.toContain("uncovered.");
  });

  it("words an uncovered input cell and the input table with the input's labels", () => {
    const form = model(`
usecase: UC-TEST-012
name: Contact
source: { spec: "https://example.com/spec" }
inputs:
  - { id: email, label: Email address, kind: field, condition_labels: { empty: left blank }, na: { boundary: "no length limit" } }
rules:
  - id: RULE-001
    name: required
    cases:
      - { input: {}, expected: the save button stays disabled }
scenarios:
  - { id: SC-001, name: send, given: [the form is open], when: [send], then: [sent] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: form }], [], mergeProfile({ phrases: { uncovered: "{input}: {condition}?" } }));
    expect(md).toContain("Email address: left blank?");
    expect(md).not.toContain("email: empty?");
    expect(md).toMatch(/\| Email address \| boundary \| [^|]*no length limit/);
  });

  it("writes a race declaration that names several states and events as one sentence", () => {
    const trip = model(`
usecase: UC-TEST-009
name: Trip
source: { spec: "https://example.com/spec" }
initial: GOING
states:
  - { id: GOING, label: going }
  - { id: THERE, label: there }
  - { id: DONE, label: done, terminal: true }
  - { id: CANCELED, label: canceled, terminal: true }
events:
  - { id: arrive, label: arrive, actor: driver }
  - { id: finish, label: finish, actor: driver }
  - { id: cancel, label: cancel, actor: operator }
transitions:
  - { from: GOING, on: arrive, to: THERE, outcome: ["there is shown"] }
  - { from: THERE, on: finish, to: DONE, outcome: ["done is shown"] }
  - { from: [GOING, THERE], on: cancel, to: CANCELED, outcome: ["canceled is shown"] }
  - { from: GOING, on: finish, impossible: true, reason: "not there yet" }
  - { from: THERE, on: arrive, impossible: true, reason: "already there" }
races:
  - { state: [GOING, THERE], between: [cancel], against: driver, winner: cancel, outcome: ["canceled is shown"] }
scenarios:
  - { id: SC-001, name: trip, path: [arrive, finish] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: trip }], []);
    expect(md).toContain("- While going / there, if “cancel” and “arrive” / “finish” happen at the same time, “cancel” wins.\n  - canceled is shown");
    expect(md.match(/happen at the same time/g)).toHaveLength(1);
    expect(md).not.toContain("which one wins");
  });

  it("keeps a label with replacement patterns such as $& literal", () => {
    const open = model(`
usecase: UC-TEST-003
name: Fee
source: { spec: "https://example.com/spec" }
initial: OPEN
states:
  - { id: OPEN, label: "open ($& due)" }
  - { id: OPEN_LATE, label: "late ($1 fee)" }
  - { id: CLOSED, label: closed, terminal: true }
  - { id: VOID, label: "void ($& gone)", terminal: true }
events:
  - { id: close, label: close it, actor: operator }
  - { id: expire, label: let it expire, actor: system }
transitions:
  - { from: OPEN, on: close, to: CLOSED, outcome: ["closed is shown"] }
  - { from: OPEN, on: expire, to: OPEN_LATE, outcome: ["late is shown"] }
  - { from: OPEN_LATE, on: close, to: CLOSED, outcome: ["closed is shown"] }
scenarios:
  - { id: SC-001, name: close, path: [close] }
  - { id: SC-002, name: expire twice, path: [expire, expire] }
`);
    const md = renderPrd(frame(), [{ file: "t.usecase.yaml", model: open }], []);
    expect(md).toContain("- **Fee**: Nothing leads to void ($& gone).");
    expect(md).toContain("- **Fee**: SC-002: path[1] let it expire cannot be executed from late ($1 fee)");
  });

  it("is deterministic", () => {
    expect(renderPrd(frame(), ucs, [])).toBe(renderPrd(frame(), ucs, []));
  });
  it("carries the digest labels of a profile, and leaves them empty by default", () => {
    expect(mergeProfile({}).digest).toEqual({});
    expect(mergeProfile({ digest: { states: "Lifecycle" } }).digest).toEqual({ states: "Lifecycle" });
  });
});
