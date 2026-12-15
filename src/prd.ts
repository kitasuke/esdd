// The PRD frame and the PRD rendered from it (docs/prd.md).
// A UseCase IR carries the behavior of one usecase, but a PRD also says why the product is built:
// the problem, who it is for, the goals and how they are measured, and what is left out. The frame
// holds that part and links the IRs. The PRD document is rendered from frame + IRs, so the behavior a
// reader sees is exactly the behavior that was checked, and the open questions section is the
// checker's findings rather than a list someone remembered to keep.

import { parse as parseYaml } from "yaml";
import type { DigestLabels } from "./digest.ts";
import {
  checkRaceDeclarations,
  conditionLabel,
  findPendingMarker,
  inputLabel,
  runChecks,
  trappedStates,
  uncoveredInputCells,
  undeclaredCells,
  undeclaredRaces,
  unreachableStates,
} from "./checks.ts";
import { config } from "./config.ts";
import { type DesignDoc, labels as designLabels } from "./design.ts";
import { nonEmptyString, outcomeTexts, pendingMarkerIds, pendingMarkerParts, RACE_WINNER_FIRST } from "./text.ts";
import { type Cell, type EventDef, type Finding, type Model, type OutcomeItem, type RaceDef, cellKey } from "./types.ts";

const PRD_ID = /^PRD-[A-Z0-9-]+$/;
const STATUSES = ["draft", "in_review", "approved"] as const;

export interface PrdUser {
  id: string;
  /** The name the rendered PRD uses for this actor (the id when omitted) */
  label?: string;
  description: string;
}

export interface PrdGoal {
  id: string;
  statement: string;
  /** How the goal is measured. A goal without a metric cannot be judged after release */
  metric: string;
  target?: string;
}

export interface PrdFrame {
  prd: string;
  title: string;
  owner?: string;
  status: (typeof STATUSES)[number];
  summary: string;
  problem: string[];
  /** Who uses the product. The ids are the actors the IRs' events name */
  users: PrdUser[];
  goals: PrdGoal[];
  /** Required even when empty: an empty list is a decision, a missing key is an omission */
  non_goals: string[];
  /** IR files, relative to the frame file */
  usecases: string[];
  /**
   * The design docs that belong to this PRD (docs/pdd.md). A review finds them here, and the check
   * compares them with the design docs the IRs list in source.sources
   */
  design_docs?: PrdDesignDoc[];
  /** Free sections a profile places by id (rollout, UI, …). Markdown */
  sections?: Record<string, string>;
  /**
   * Questions asked but not answered yet that belong to no field: a candidate nobody declared, which
   * the IRs cannot hold until it is decided. Each is an open question; an approved frame has none
   */
  questions?: PrdQuestion[];
}

export interface PrdDesignDoc {
  /** Link to the design doc, written exactly as the IRs write it in source.sources */
  spec: string;
  /** Its name in the rendered PRD (the link when omitted) */
  label?: string;
}

const SEVERITIES = ["critical", "warning", "suggestion"] as const;

export interface PrdQuestion {
  /** The question's id on the round's question list (Q1, W3, …), shown with it and kept between rounds */
  id?: string;
  question: string;
  /** The answer the author proposes, when there is a basis for one */
  proposal?: string;
  /**
   * A question about what the PRD builds or leaves out. Its answer decides which other questions
   * exist, so the open questions list it first (docs/pipeline.md, "Ask scope first")
   */
  scope?: boolean;
  /**
   * Its severity (docs/pipeline.md, "Questions and severity"). A critical question is listed right
   * after the scope questions, before the frame's open fields
   */
  severity?: (typeof SEVERITIES)[number];
}

export interface ParsePrdResult {
  frame?: PrdFrame;
  findings: Finding[];
}

const asStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function parsePrd(source: string): ParsePrdResult {
  const findings: Finding[] = [];
  const err = (message: string) => findings.push({ level: "error", check: "prd-structure", message });
  let raw: unknown;
  try {
    raw = parseYaml(source);
  } catch (e) {
    err(`cannot parse as YAML: ${(e as Error).message}`);
    return { findings };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    err("the top level must be an object");
    return { findings };
  }
  const f = raw as Record<string, unknown>;
  if (!nonEmptyString(f["prd"]) || !PRD_ID.test(f["prd"])) err("prd must be an ID starting with PRD- (e.g. PRD-ORDER-CANCEL)");
  for (const key of ["title", "summary"]) {
    if (!nonEmptyString(f[key])) err(`${key} is required`);
  }
  if (!STATUSES.includes(f["status"] as never)) err(`status must be one of ${STATUSES.join(" / ")}`);
  if (!asStrings(f["problem"]) || f["problem"].length === 0) err("problem must be a non-empty list of statements");
  if (!Array.isArray(f["users"]) || f["users"].length === 0) {
    err("users must list at least one user (id + description)");
  } else {
    f["users"].forEach((u, i) => {
      if (!nonEmptyString(u?.id) || !nonEmptyString(u?.description)) err(`users[${i}]: id and description are required`);
    });
  }
  if (!Array.isArray(f["goals"]) || f["goals"].length === 0) {
    err("goals must list at least one goal");
  } else {
    f["goals"].forEach((g, i) => {
      if (!nonEmptyString(g?.id) || !nonEmptyString(g?.statement)) err(`goals[${i}]: id and statement are required`);
      if (!nonEmptyString(g?.metric)) err(`goals[${i}]: metric is required (write TBD if it is not decided yet)`);
    });
  }
  if (!asStrings(f["non_goals"])) err("non_goals is required (write [] when nothing is left out on purpose)");
  // a frame is written before its IRs (docs/prd.md, Authoring loop step 1): while it is a draft, usecases may be empty
  if (!asStrings(f["usecases"])) err("usecases must be a list of IR files (write [] while the frame is a draft with no IR yet)");
  else if (f["usecases"].length === 0 && f["status"] !== "draft") err("usecases must list at least one IR file once the frame is past draft");
  const designDocs = f["design_docs"];
  if (designDocs !== undefined) {
    if (!Array.isArray(designDocs)) err("design_docs must be a list of { spec, label? }");
    else {
      const seen = new Set<string>();
      designDocs.forEach((d, i) => {
        if (!nonEmptyString(d?.spec)) err(`design_docs[${i}]: spec (a link to the design doc) is required`);
        else if (seen.has(d.spec)) err(`design_docs[${i}]: ${d.spec} is listed twice`);
        else seen.add(d.spec);
        if (d?.label !== undefined && !nonEmptyString(d.label)) err(`design_docs[${i}]: label must be text`);
      });
    }
  }
  const sections = f["sections"];
  if (sections !== undefined && (typeof sections !== "object" || sections === null || Array.isArray(sections))) {
    err("sections must be a map of section id to Markdown");
  }
  const questions = f["questions"];
  if (questions !== undefined) {
    if (!Array.isArray(questions)) err("questions must be a list of { question, proposal? }");
    else questions.forEach((q, i) => {
      if (!nonEmptyString(q?.question)) err(`questions[${i}]: question is required`);
      if (q?.proposal !== undefined && !nonEmptyString(q.proposal)) err(`questions[${i}]: proposal must be text`);
      if (q?.scope !== undefined && typeof q.scope !== "boolean") err(`questions[${i}]: scope must be true or false`);
      if (q?.id !== undefined && !nonEmptyString(q.id)) err(`questions[${i}]: id must be text`);
      if (q?.severity !== undefined && !SEVERITIES.includes(q.severity)) err(`questions[${i}]: severity must be one of ${SEVERITIES.join(" / ")}`);
    });
  }
  if (findings.length > 0) return { findings };
  return { frame: raw as PrdFrame, findings };
}

/** A frame text that still carries an unanswered marker. section is the id a profile places it under */
export interface FramePending {
  at: string;
  section: string;
  /** For goals: the goal id and the field (1 = statement, 2 = metric, 3 = target — the goal_table column) */
  goal?: { id: string; statement: string; column: 1 | 2 | 3 };
  text: string;
  marker: string;
}

export function framePending(frame: PrdFrame): FramePending[] {
  const texts: Omit<FramePending, "marker">[] = [
    { at: "summary", section: "summary", text: frame.summary },
    ...frame.problem.map((text, i) => ({ at: `problem[${i}]`, section: "problem", text })),
    ...frame.users.map((u) => ({ at: `users[${u.id}].description`, section: "users", text: u.description })),
    ...frame.goals.flatMap((g) =>
      (
        [
          ["statement", g.statement, 1],
          ["metric", g.metric, 2],
          ["target", g.target ?? "", 3],
        ] as const
      ).map(([field, text, column]) => ({ at: `goals[${g.id}].${field}`, section: "goals", goal: { id: g.id, statement: g.statement, column }, text })),
    ),
    ...frame.non_goals.map((text, i) => ({ at: `non_goals[${i}]`, section: "non_goals", text })),
    ...Object.entries(frame.sections ?? {}).map(([k, v]) => ({ at: `sections.${k}`, section: k, text: String(v) })),
  ];
  return texts.flatMap((t) => {
    const marker = findPendingMarker(t.text);
    return marker ? [{ ...t, marker }] : [];
  });
}

/** Checks that need the frame and its IRs together */
/** A design doc of the PRD that could be read (a local file), parsed for its open points */
export interface LinkedDesignDoc {
  spec: string;
  doc: DesignDoc;
}

export function checkPrd(frame: PrdFrame, models: Model[], designDocs: LinkedDesignDoc[] = []): Finding[] {
  const findings: Finding[] = [];
  const warn = (check: string, message: string) => findings.push({ level: "warn", check, message });

  for (const { at, marker } of framePending(frame)) {
    warn("prd-pending", `${at}: an unanswered marker (${marker}) remains. Ask the PRD owner`);
  }

  for (const q of frame.questions ?? []) {
    warn("prd-questions", `an open question remains: ${q.id ? `${q.id}: ` : ""}${q.question}. Ask the PRD owner`);
    // each question carries one proposed answer the owner can accept as is (docs/pipeline.md "Questions and severity")
    if (!nonEmptyString(q.proposal)) warn("prd-questions", `${q.id ?? q.question}: no proposal. Give the owner an answer to accept or change`);
  }

  findings.push(...checkDesignDocs(frame, models));
  findings.push(...checkSharedAssumptions(models));
  findings.push(...checkOpenPointIds(frame, designDocs));

  // a user who acts in no usecase: either an event is missing or the user is not one (docs/prd.md, step 4)
  const actors = new Set(models.flatMap((m) => [...m.events.values()].map((e) => e.actor)));
  if (models.some((m) => m.hasStateMachine)) {
    for (const u of frame.users) {
      if (!actors.has(u.id)) warn("prd-actors", `users: ${u.id} acts in no usecase. Add what they do, or remove them`);
    }
  }

  const users = new Set(frame.users.map((u) => u.id));
  const seen = new Set<string>();
  for (const model of models) {
    if (seen.has(model.ir.usecase)) {
      findings.push({ level: "error", check: "prd-usecases", message: `${model.ir.usecase} is linked twice` });
    }
    seen.add(model.ir.usecase);
    for (const ev of model.events.values()) {
      if (!users.has(ev.actor)) {
        warn("prd-actors", `${model.ir.usecase}: the actor "${ev.actor}" of event ${ev.id} is not among users. Say who it is`);
      }
    }
  }
  return findings;
}

/**
 * An assumption used by two IRs keeps one id and is declared the same in each: one decision for the owner,
 * not one per IR (docs/pipeline.md, "Keep question ids stable")
 */
function checkSharedAssumptions(models: Model[]): Finding[] {
  const findings: Finding[] = [];
  const first = new Map<string, { usecase: string; question: string; proposal: string; basis: string }>();
  for (const m of models) {
    for (const a of m.ir.assumptions ?? []) {
      const seen = first.get(a.id);
      if (!seen) {
        first.set(a.id, { usecase: m.ir.usecase, question: a.question, proposal: a.proposal, basis: a.basis });
        continue;
      }
      const differs = (["question", "proposal", "basis"] as const).filter((k) => seen[k] !== a[k]);
      if (differs.length > 0) {
        findings.push({
          level: "error",
          check: "prd-assumptions",
          message: `${a.id} is declared differently in ${seen.usecase} and ${m.ir.usecase} (${differs.join(", ")}). One id is one decision: declare it the same in each IR`,
        });
      }
    }
  }
  return findings;
}

/**
 * Open point ids across the PRD's design docs: one id names one point, so two docs do not define the same
 * id; and an open point the implementation team decides stays in its design doc, out of the frame's
 * questions (docs/pdd.md "Writing a design doc", steps 5 and 6)
 */
function checkOpenPointIds(frame: PrdFrame, docs: LinkedDesignDoc[]): Finding[] {
  const findings: Finding[] = [];
  const definedIn = new Map<string, string>();
  const questionIds = new Set((frame.questions ?? []).map((q) => q.id).filter((id): id is string => !!id));
  const implementation = designLabels().implementationDeciders.map((w) => w.toLowerCase());
  for (const { spec, doc } of docs) {
    for (const p of doc.openPoints?.points ?? []) {
      if (!p.id) continue;
      const other = definedIn.get(p.id);
      if (other && other !== spec) {
        findings.push({ level: "error", check: "prd-design-docs", message: `${p.id} is an open point in both ${other} and ${spec}. Ids are unique across the design docs of one PRD` });
      }
      definedIn.set(p.id, spec);
      if (questionIds.has(p.id) && implementation.some((w) => p.decider.toLowerCase().includes(w))) {
        findings.push({
          level: "error",
          check: "prd-design-docs",
          message: `questions: ${p.id} is decided by the implementation team (${spec}), so it stays in the design doc's open points, not in the PRD`,
        });
      }
    }
  }
  return findings;
}

/** Whether an IR's source.sources entry is a design doc: its label starts with a configured word */
export function isDesignDocSource(label: string | undefined): boolean {
  if (!label) return false;
  const l = label.trim().toLowerCase();
  return (config().designDocLabels ?? ["design doc"]).some((w) => l.startsWith(w.toLowerCase()));
}

/**
 * The frame's design_docs against the design docs the IRs were converted from. A design doc an IR took
 * something from but the PRD does not link is one a later review will not find; a design doc the PRD
 * links but no IR took anything from is either not read yet or not a source of behavior
 */
function checkDesignDocs(frame: PrdFrame, models: Model[]): Finding[] {
  const findings: Finding[] = [];
  const listed = new Set((frame.design_docs ?? []).map((d) => d.spec));
  const used = new Map<string, string[]>();
  for (const model of models) {
    for (const s of model.ir.source.sources ?? []) {
      if (listed.has(s.spec) || isDesignDocSource(s.label)) used.set(s.spec, [...(used.get(s.spec) ?? []), model.ir.usecase]);
    }
  }
  for (const [spec, usecases] of used) {
    if (!listed.has(spec)) {
      findings.push({
        level: "warn",
        check: "prd-design-docs",
        message: `${usecases.join(", ")}: the design doc ${spec} is a source of the IR but not in design_docs. Link it from the PRD`,
      });
    }
  }
  for (const d of frame.design_docs ?? []) {
    if (!used.has(d.spec)) {
      findings.push({
        level: "warn",
        check: "prd-design-docs",
        message: `design_docs: ${d.spec} is in no IR's source.sources. Read it into the IRs, or remove it if it states no behavior`,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Profile: the parts of a PRD that differ between companies — section order and headings, the
// sentence patterns requirements are written in, and labels. Everything else is the method.

export type FoldableSection = "requirements" | "not_applicable" | "races" | "rules" | "inputs" | "acceptance";

export interface PrdProfile {
  /** false leaves out the title line and the id/status line (when the destination shows the title itself) */
  title: boolean;
  /**
   * Rendered in this order. Built-in ids: see BUILT_IN_SECTIONS. Any other id is read from frame.sections.
   * An entry without an id is a heading only, to group the sections under it. level is the Markdown
   * heading level (default 2); a usecase inside use_cases is one level below it
   * always renders the heading with an empty body when the frame leaves it empty (for a template that keeps every heading)
   */
  sections: { id?: string; heading: string; level?: number; required?: boolean; always?: boolean }[];
  /**
   * Usecase sub-sections rendered folded (an HTML <details> block with the label as its summary), for
   * sections a reader opens only when checking the machine's work: the impossible declarations, the
   * input matrix. Keys are the labels below that name a sub-section
   */
  fold: FoldableSection[];
  /**
   * Names for actors the IRs' events use, when the frame's users do not name them (an IR reviewed
   * without a frame, `--questions`): actor id → the name the reader sees
   */
  actors: Record<string, string>;
  /**
   * A regular expression for the question ids a project gives critical questions (e.g. "^Q\\d" when
   * ids start with Q for critical). A marker or frame question whose id matches is listed with the
   * critical ones, right after the scope questions. Omitted, only `severity: critical` marks one
   */
  critical_ids?: string;
  /**
   * Sentence patterns (EARS style). Placeholders: {state} {event} {actor} {to} {a} {b} {winner} {reason}.
   * Outcomes are listed under the sentence, one per line
   */
  phrases: {
    transition: string;
    /** A transition back to the state it starts from: the outcomes happen, the state does not change */
    stay: string;
    ignored: string;
    impossible: string;
    race: string;
    race_first: string;
    /** An open question for an undeclared cell. Placeholders: {state} {event} {actor} */
    undeclared: string;
    /** An open question for an undeclared race. Placeholders: {state} {a} {a_actor} {b} {b_actor} */
    unraced: string;
    /** Replaces an ASSUMED(<id>) marker in IR texts. Placeholder: {id} */
    assumed: string;
    /** An open question for a state nothing leads to. Placeholder: {state} */
    unreachable: string;
    /** An open question for a non-terminal state nothing leads out of. Placeholder: {state} */
    trapped: string;
    /** An open question for an input × condition cell nothing covers. Placeholders: {input} {condition} */
    uncovered: string;
    /** An open question for an actor of an event that users does not name. Placeholders: {actor} {event} */
    unknown_actor: string;
  };
  /**
   * Labels of the approval digest (--digest --profile), the same words a config's `digest` sets, so a
   * team that reads another language keeps one profile for the PRD, the questions and the digest
   */
  digest: Partial<DigestLabels>;
  labels: {
    requirements: string;
    not_applicable: string;
    races: string;
    rules: string;
    acceptance: string;
    inputs: string;
    assumed: string;
    open_questions_none: string;
    critical: string;
    given: string;
    when: string;
    then: string;
    and: string;
    goal_table: [string, string, string, string];
    rule_table: [string, string];
    /** Before the proposed answer of an open question in frame.questions */
    proposal: string;
    input_table: [string, string, string];
    assumed_table: [string, string, string, string];
    source: string;
  };
}

export const BUILT_IN_SECTIONS = [
  "summary",
  "problem",
  "users",
  "goals",
  "non_goals",
  "use_case_list",
  "use_cases",
  "design_docs",
  "open_questions",
] as const;

export const DEFAULT_PROFILE: PrdProfile = {
  title: true,
  fold: [],
  actors: {},
  sections: [
    { id: "summary", heading: "Summary" },
    { id: "problem", heading: "Problem" },
    { id: "users", heading: "Users" },
    { id: "goals", heading: "Goals and metrics" },
    { id: "non_goals", heading: "Non-goals" },
    { id: "use_cases", heading: "Use cases and requirements" },
    { id: "design_docs", heading: "Design docs" },
    { id: "open_questions", heading: "Open questions" },
  ],
  phrases: {
    transition: "While {state}, when {actor} does “{event}”, the system shall move to {to}.",
    stay: "While {state}, when {actor} does “{event}”, the system shall stay in {state}.",
    ignored: "While {state}, when {actor} does “{event}”, the system shall change nothing ({reason}).",
    impossible: "While {state}, “{event}” does not occur: {reason}.",
    race: "While {state}, if “{a}” and “{b}” happen at the same time, “{winner}” wins.",
    race_first: "While {state}, if “{a}” and “{b}” happen at the same time, whichever arrives first wins.",
    undeclared: "While {state}, what happens when {actor} does “{event}”?",
    unraced:
      "While {state}, if {a_actor} does “{a}” and {b_actor} does “{b}” at the same time, which one wins, and what does each side see?",
    assumed: " (assumed: {id})",
    unreachable: "Nothing leads to {state}. How does it get there, or is it not needed?",
    trapped: "Once in {state}, nothing leads out. How does it end?",
    uncovered: "What happens when {input} is {condition}?",
    unknown_actor: "Who is {actor}, who does “{event}”?",
  },
  labels: {
    requirements: "Requirements",
    not_applicable: "Cases that do not occur",
    races: "Simultaneous operations",
    rules: "Rules",
    acceptance: "Acceptance criteria",
    inputs: "Input conditions",
    assumed: "Assumed answers (final when the IRs are approved)",
    open_questions_none: "None. Every check passes and no answer is waiting for review.",
    critical: "critical",
    given: "Given",
    when: "When",
    then: "Then",
    and: "And",
    goal_table: ["ID", "Goal", "Metric", "Target"],
    rule_table: ["Input", "Expected"],
    proposal: "proposed",
    input_table: ["Input", "Condition", "Handled by"],
    assumed_table: ["ID", "Question", "Applied answer", "Basis"],
    source: "Source",
  },
  digest: {},
};

/** A profile file overrides the default per key; sections, when given, replace the whole list */
export function mergeProfile(override: unknown): PrdProfile {
  const o = (override ?? {}) as Partial<PrdProfile>;
  return {
    title: typeof o.title === "boolean" ? o.title : DEFAULT_PROFILE.title,
    sections: Array.isArray(o.sections) ? o.sections : DEFAULT_PROFILE.sections,
    fold: Array.isArray(o.fold) ? o.fold : DEFAULT_PROFILE.fold,
    actors: o.actors && typeof o.actors === "object" ? { ...o.actors } : DEFAULT_PROFILE.actors,
    ...(typeof o.critical_ids === "string" ? { critical_ids: o.critical_ids } : {}),
    phrases: { ...DEFAULT_PROFILE.phrases, ...(o.phrases ?? {}) },
    labels: { ...DEFAULT_PROFILE.labels, ...(o.labels ?? {}) },
    digest: o.digest && typeof o.digest === "object" ? { ...o.digest } : DEFAULT_PROFILE.digest,
  };
}

/** Sections the profile requires that the frame does not provide, and frame sections the profile does not place */
export function checkProfile(frame: PrdFrame, profile: PrdProfile): Finding[] {
  const placed = new Set(profile.sections.flatMap((s) => (s.id ? [s.id] : [])));
  const unplaced = [...Object.keys(frame.sections ?? {}), ...((frame.design_docs ?? []).length > 0 ? ["design_docs"] : [])]
    .filter((id) => !placed.has(id))
    .map((id) => ({
      level: "warn" as const,
      check: "prd-sections",
      message: `${id === "design_docs" ? "design_docs" : `sections.${id}`} is not placed by the profile, so the rendered PRD leaves it out`,
    }));
  return [...unplaced, ...profile.sections
    .flatMap((s) => (s.id && s.required && !(BUILT_IN_SECTIONS as readonly string[]).includes(s.id) ? [{ ...s, id: s.id }] : []))
    .filter((s) => !nonEmptyString(frame.sections?.[s.id]))
    .map((s) => ({
      level: "warn" as const,
      check: "prd-sections",
      message: `sections.${s.id} (${s.heading}) is required by the profile but missing`,
    }))];
}

// ---------------------------------------------------------------------------
// Rendering

export interface LinkedUseCase {
  /** As written in the frame */
  file: string;
  model: Model;
}

const fill = (pattern: string, values: Record<string, string>) =>
  pattern.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all);

/** A case input as a reader sees it: a flat map reads as "key: value", not as JSON */
const readable = (v: unknown): string => {
  if (typeof v === "string") return v;
  const scalar = (x: unknown) => x === null || ["string", "number", "boolean"].includes(typeof x);
  if (v !== null && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(scalar)) {
    return Object.entries(v).map(([k, x]) => `${k}: ${String(x)}`).join(", ");
  }
  return JSON.stringify(v);
};
const cell = (v: unknown) => readable(v).replaceAll("|", "\\|").replaceAll("\n", " ");

const table = (head: string[], rows: string[][]) => [
  `| ${head.join(" | ")} |`,
  `| ${head.map(() => "---").join(" | ")} |`,
  ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
];

function outcomeLines(outcome: OutcomeItem[] | undefined): string[] {
  return (outcome ?? []).map((item) => {
    const where = typeof item !== "string" && item.surface ? `[${item.surface}] ` : "";
    return `  - ${where}${outcomeTexts([item]).filter(Boolean).join(" / ")}`;
  });
}

/** The names a reader sees: state and event labels, and the users' labels for actors */
function namer(model: Model, frame: PrdFrame, p?: PrdProfile) {
  // the frame's users name the actors; the profile fills in for actors the frame does not list (or when there is no frame)
  const actors = new Map([...Object.entries(p?.actors ?? {}), ...frame.users.map((u) => [u.id, u.label ?? u.id] as [string, string])]);
  return {
    state: (id: string) => model.states.get(id)?.label ?? id,
    event: (id: string) => model.events.get(id)?.label ?? id,
    actor: (id: string) => actors.get(id) ?? id,
  };
}

function useCaseSection(uc: LinkedUseCase, frame: PrdFrame, p: PrdProfile, level: number): string[] {
  const name = namer(uc.model, frame, p);
  const h = (below: number) => "#".repeat(level + below);
  const { model, file } = uc;
  const { ir } = model;
  const stateName = (id: string) => model.states.get(id)?.label ?? id;
  const eventName = (id: string) => model.events.get(id)?.label ?? id;
  // A sub-section: its heading and body, or — when the profile folds it — a <details> block the reader opens on demand
  const sub = (key: FoldableSection, body: string[]): string[] =>
    p.fold.includes(key)
      ? ["<details>", `<summary>${p.labels[key]}</summary>`, "", ...body, "", "</details>", ""]
      : [`${h(2)} ${p.labels[key]}`, "", ...body, ""];
  const out: string[] = [`${h(1)} ${ir.name} (${ir.usecase})`, "", `${p.labels.source}: \`${file}\``, ""];

  if (model.hasStateMachine) {
    // a transition or ignored declaration with a from array is one decision: render it once, naming every state
    const reqs = new Map<string, { states: string[]; event: string; to?: string | undefined; cell: Cell }>();
    // an impossible declaration with from/on arrays is one decision with one reason: render it once
    const na = new Map<number, { states: Set<string>; events: Set<string>; reason: string }>();
    for (const [sid, state] of model.states) {
      if (state.terminal) continue;
      for (const [eid] of model.events) {
        const c = model.cells.get(cellKey(sid, eid))?.[0];
        if (!c) continue;
        if (c.impossible) {
          const d = na.get(c.entryIndex) ?? { states: new Set(), events: new Set(), reason: c.reason ?? "" };
          d.states.add(stateName(sid));
          d.events.add(eventName(eid));
          na.set(c.entryIndex, d);
          continue;
        }
        // a transition back to its own state reads differently, so it is never grouped with the others
        const key = c.to === sid ? `${sid}:${eid}` : `${c.entryIndex}:${eid}`;
        const g = reqs.get(key) ?? { states: [], event: eid, to: c.to, cell: c };
        g.states.push(sid);
        reqs.set(key, g);
      }
    }
    const reqLines = [...reqs.values()].flatMap(({ states, event, cell: c }) => {
      const values = { state: states.map(stateName).join(" / "), event: eventName(event), actor: name.actor(model.events.get(event)!.actor), to: c.to ? stateName(c.to) : "", reason: c.reason ?? "" };
      if (c.ignored) return [`- ${fill(p.phrases.ignored, values)}`];
      return [`- ${fill(c.to === states[0] ? p.phrases.stay : p.phrases.transition, values)}`, ...outcomeLines(c.outcome)];
    });
    out.push(...sub("requirements", reqLines));
    if (na.size > 0) {
      // several events in one declaration are joined with the quotes the phrase puts around {event}
      const join = quoteJoin(p.phrases.impossible, "event");
      const lines = [...na.entries()].sort(([a], [b]) => a - b).map(([, d]) => {
        const values = { state: [...d.states].join(" / "), event: [...d.events].join(join), reason: d.reason };
        return `- ${fill(p.phrases.impossible, values)}`;
      });
      out.push(...sub("not_applicable", lines));
    }
    const races = ir.races ?? [];
    if (races.length > 0) {
      // a declaration that names several states or events is one decision: one sentence for it
      const decls = new Map<number, RaceDef[]>();
      races.forEach((r, i) => decls.set(r.declaration ?? i, [...(decls.get(r.declaration ?? i) ?? []), r]));
      const uniq = (xs: string[]) => [...new Set(xs)];
      const lines = [...decls.values()].flatMap((rs) => {
        const r = rs[0]!;
        const values = {
          state: uniq(rs.map((x) => x.state)).map(stateName).join(" / "),
          a: eventName(r.between[0]),
          b: uniq(rs.map((x) => x.between[1])).map(eventName).join(quoteJoin(r.winner === RACE_WINNER_FIRST ? p.phrases.race_first : p.phrases.race, "b")),
          winner: eventName(r.winner),
        };
        return [`- ${fill(r.winner === RACE_WINNER_FIRST ? p.phrases.race_first : p.phrases.race, values)}`, ...outcomeLines(r.outcome)];
      });
      out.push(...sub("races", lines));
    }
  }

  const rules = ir.rules ?? [];
  if (rules.length > 0) {
    const lines = rules.flatMap((rule) => [`**${rule.name}** (${rule.id})`, "", ...table(p.labels.rule_table, rule.cases.map((c) => [cell(c.input), cell(c.expected)])), ""]);
    lines.pop();
    out.push(...sub("rules", lines));
  }

  const inputs = ir.inputs ?? [];
  if (inputs.length > 0) {
    const by = new Map<string, string[]>();
    const add = (k: string, v: string) => by.set(k, [...(by.get(k) ?? []), v]);
    for (const rule of rules) for (const c of rule.cases) for (const k of [c.covers ?? []].flat()) add(k, rule.id);
    for (const sc of ir.scenarios) for (const k of [sc.covers ?? []].flat()) add(k, sc.id);
    // the reader sees the inputs' and conditions' labels; covers keep the ids
    const named = (id: string, cond: string) => [inputLabel(uc.model, id), conditionLabel(uc.model, id, cond)];
    const rows = [...by.entries()].map(([k, v]) => [...named(...(k.split("×") as [string, string])), v.join(", ")]);
    for (const inp of inputs) for (const [cond, reason] of Object.entries(inp.na ?? {})) rows.push([...named(inp.id, cond), `n/a: ${reason}`]);
    out.push(...sub("inputs", table(p.labels.input_table, rows)));
  }

  const acceptance: string[] = [];
  for (const sc of ir.scenarios) {
    acceptance.push(`- **${sc.name}** (${sc.id}${sc.critical ? `, ${p.labels.critical}` : ""})`);
    for (const [kw, list] of [[p.labels.given, sc.given], [p.labels.when, sc.when], [p.labels.then, sc.then]] as const) {
      (list ?? []).forEach((line, i) => acceptance.push(`  - ${i === 0 ? kw : p.labels.and} ${line}`));
    }
  }
  out.push(...sub("acceptance", acceptance));
  return out;
}

/** IR texts that still carry an unanswered marker, labeled by where they sit in the usecase */
/**
 * The IRs' open markers, one line per question. A marker with an id is one question wherever the
 * IRs carry it (a rule's case and the scenario that checks it, or two IRs that share the decision),
 * so it is shown once with every place it appears; a marker without an id is shown at each place
 */
interface PendingQuestion {
  places: { ir: string; where: string }[];
  ids: string[];
  /** Every distinct text the marker carries, in the order met: one question can be worded in parts */
  texts: string[];
}

function pendingByQuestion(ucs: LinkedUseCase[]): PendingQuestion[] {
  const out: PendingQuestion[] = [];
  const byIds = new Map<string, PendingQuestion>();
  for (const uc of ucs) {
    for (const x of irPending(uc.model)) {
      const place = { ir: uc.model.ir.name, where: x.where };
      // markers with different ids in one text are different questions: list each under its own id
      // one id repeated in a text (subject TBD(Q1), body TBD(Q1)) is the same question
      const found = [...new Set(pendingMarkerIds(x.text))];
      const pieces = found.length >= 2
        ? pendingMarkerParts(x.text).map((p) => ({ ids: [p.id], text: p.text }))
        : [{ ids: found, text: x.text }];
      for (const piece of pieces) {
        const key = piece.ids.join(",");
        const known = key ? byIds.get(key) : undefined;
        if (known) {
          if (!known.places.some((p) => p.ir === place.ir && p.where === place.where)) known.places.push(place);
          // a second text under the same id is a part of the question (a sub-question), not a duplicate
          if (!known.texts.includes(piece.text)) known.texts.push(piece.text);
          continue;
        }
        const entry = { places: [place], ids: piece.ids, texts: [piece.text] };
        if (key) byIds.set(key, entry);
        out.push(entry);
      }
    }
  }
  return out;
}

/** "IR: place / place / Other IR: place": each IR named once, before its places */
function placesText(places: { ir: string; where: string }[]): string {
  const byIr = new Map<string, string[]>();
  for (const p of places) byIr.set(p.ir, [...(byIr.get(p.ir) ?? []), p.where]);
  return [...byIr].map(([ir, wheres]) => `${ir}: ${wheres.join(" / ")}`).join(" / ");
}

function irPending(model: Model): { where: string; text: string }[] {
  const stateName = (id: string) => model.states.get(id)?.label ?? id;
  const eventName = (id: string) => model.events.get(id)?.label ?? id;
  const out: { where: string; text: string }[] = [];
  const add = (where: string, texts: string[]) => {
    for (const text of texts) if (findPendingMarker(text)) out.push({ where, text });
  };
  for (const list of model.cells.values()) {
    for (const c of list) add(`${stateName(c.from)} × ${eventName(c.on)}`, [...outcomeTexts(c.outcome), c.reason ?? ""]);
  }
  for (const r of model.ir.races ?? []) {
    add(`${stateName(r.state)}: ${eventName(r.between[0])} × ${eventName(r.between[1])}`, outcomeTexts(r.outcome));
  }
  for (const rule of model.ir.rules ?? []) {
    for (const c of rule.cases) add(`${rule.name}: ${cell(c.input)}`, typeof c.expected === "string" ? [c.expected] : []);
  }
  for (const sc of model.ir.scenarios) add(sc.name, sc.then ?? []);
  for (const inp of model.ir.inputs ?? []) {
    for (const [cond, reason] of Object.entries(inp.na ?? {})) {
      if (typeof reason === "string") add(`${inputLabel(model, inp.id)}: ${conditionLabel(model, inp.id, cond)}`, [reason]);
    }
  }
  return out;
}

/** Joins several names in a {key} placeholder with the quotes the phrase puts around it */
function quoteJoin(phrase: string, key: string): string {
  const quoted = new RegExp(`(.)\\{${key}\\}(.)`).exec(phrase);
  return quoted ? `${quoted[2]} / ${quoted[1]}` : " / ";
}

/**
 * Undeclared races that share one event against the same actor are one decision ("does the
 * operator's cancel win over whatever the driver does?"), so they are asked once. The event in the
 * most races is taken first; the order is the model's event order on a tie, so the result is
 * deterministic
 */
function groupRaces(races: { state: string; a: EventDef; b: EventDef }[], eventOrder: string[]) {
  const groups: { shared: EventDef; others: EventDef[]; states: string[] }[] = [];
  let rest = races;
  while (rest.length > 0) {
    const count = (id: string) => rest.filter((r) => r.a.id === id || r.b.id === id).length;
    const shared = eventOrder.filter((id) => count(id) > 0).sort((x, y) => count(y) - count(x))[0]!;
    const mine = rest.filter((r) => r.a.id === shared || r.b.id === shared);
    rest = rest.filter((r) => !mine.includes(r));
    const byActor = new Map<string, { shared: EventDef; others: EventDef[]; states: string[] }>();
    for (const r of mine) {
      const [own, other] = r.a.id === shared ? [r.a, r.b] : [r.b, r.a];
      const g = byActor.get(other.actor) ?? { shared: own, others: [], states: [] };
      if (!g.others.some((e) => e.id === other.id)) g.others.push(other);
      if (!g.states.includes(r.state)) g.states.push(r.state);
      byActor.set(other.actor, g);
    }
    groups.push(...byActor.values());
  }
  return groups;
}

/**
 * The IR's findings as questions to the reader. Undeclared cells and races are worded with the
 * profile's phrases from the labels; the other findings keep the checker's words, with ids replaced
 * by labels. Pending markers are shown by irPending instead
 */
function irQuestions(model: Model, frame: PrdFrame, p: PrdProfile): string[] {
  const name = namer(model, frame, p);
  const cells = undeclaredCells(model).map(({ state, event }) =>
    fill(p.phrases.undeclared, { state: name.state(state), event: name.event(event), actor: name.actor(model.events.get(event)!.actor) }),
  );
  const races = groupRaces(undeclaredRaces(model), [...model.events.keys()]).map((g) =>
    fill(p.phrases.unraced, {
      state: g.states.map(name.state).join(" / "),
      a: name.event(g.shared.id),
      a_actor: name.actor(g.shared.actor),
      b: g.others.map((e) => name.event(e.id)).join(quoteJoin(p.phrases.unraced, "b")),
      b_actor: name.actor(g.others[0]!.actor),
    }),
  );
  // ids are ASCII words; \b keeps NO_MATCH from matching inside MATCHING and the like
  const ids = [
    ...[...model.states.keys()].map((id) => [id, name.state(id)]),
    ...[...model.events.keys()].map((id) => [id, name.event(id)]),
    ...frame.users.map((u) => [u.id, name.actor(u.id)]),
    ...Object.keys(p.actors).map((id) => [id, name.actor(id)]),
  ].sort(([a], [b]) => b!.length - a!.length);
  // a function replacement keeps $& or $1 in a label literal
  const labeled = (text: string) => ids.reduce((t, [id, label]) => t.replace(new RegExp(`\\b${id}\\b`, "g"), () => label!), text);
  const unreachable = unreachableStates(model).map((st) => fill(p.phrases.unreachable, { state: name.state(st) }));
  const trapped = trappedStates(model).map((st) => fill(p.phrases.trapped, { state: name.state(st) }));
  const uncovered = uncoveredInputCells(model);
  const uncoveredQuestions = uncovered.map((c) =>
    fill(p.phrases.uncovered, { input: inputLabel(model, c.input), condition: conditionLabel(model, c.input, c.condition) }),
  );
  // findings the questions above already word for the owner
  const phrased = (f: Finding) =>
    f.check === "reachability" ||
    (f.check === "escapability" && trappedStates(model).some((st) => f.message.startsWith(`${st}: `))) ||
    (f.check === "inputs" && uncovered.some((c) => f.message.startsWith(`${c.input} × ${c.condition}: uncovered`)));
  const others = [
    // coverage is filled by the author (--suggest-paths), not decided by the owner
    ...runChecks(model).filter((f) => !["pending", "exhaustiveness", "races", "coverage"].includes(f.check) && !phrased(f)),
    ...checkRaceDeclarations(model),
  ].map((f) => labeled(f.message));
  return [...cells, ...races, ...unreachable, ...trapped, ...uncoveredQuestions, ...others];
}

function openQuestions(frame: PrdFrame, ucs: LinkedUseCase[], frameFindings: Finding[], p: PrdProfile): string[] {
  // a marker is shown as the text the owner has to complete, under the heading the reader sees it in
  const heading = (id: string) => p.sections.find((s) => s.id === id)?.heading ?? id;
  const asked = (q: PrdQuestion) => `- ${q.id ? `**${q.id}** ` : ""}${q.question}${q.proposal ? ` (${p.labels.proposal}: ${q.proposal})` : ""}`;
  const criticalId = (ids: string[]) => {
    if (!p.critical_ids) return false;
    const re = new RegExp(p.critical_ids);
    return ids.some((id) => re.test(id));
  };
  const critical = (q: PrdQuestion) => !q.scope && (q.severity === "critical" || (q.id !== undefined && criticalId([q.id])));
  const pending = pendingByQuestion(ucs);
  const pendingLine = (x: PendingQuestion) => `- **${placesText(x.places)}**: ${x.texts.join(" / ")}`;
  const questions = [
    // scope comes first: its answer decides which of the questions below still exist
    ...(frame.questions ?? []).filter((q) => q.scope).map(asked),
    // then the critical ones, so a decision that blocks approval is not read last
    ...(frame.questions ?? []).filter(critical).map(asked),
    ...pending.filter((x) => criticalId(x.ids)).map(pendingLine),
    ...(frame.problem ? framePending(frame) : []).map((f) => {
      const where = f.goal ? `${heading(f.section)} ${f.goal.id} ${p.labels.goal_table[f.goal.column]}` : heading(f.section);
      // a metric or target alone ("TBD") does not say which goal it belongs to
      const of = f.goal && f.goal.column !== 1 ? ` (${f.goal.statement})` : "";
      // a long section is shown by the lines that carry the marker, not as a whole
      const lines = f.text.split("\n").filter((l) => findPendingMarker(l)).map((l) => l.trim().replace(/^[-*]\s+/, ""));
      return `- **${where}**: ${lines.length > 0 ? lines.join(" / ") : f.text}${of}`;
    }),
    ...(frame.questions ?? []).filter((q) => !q.scope && !critical(q)).map(asked),
    // prd-pending, prd-questions and prd-actors are shown in the owner's words
    ...(frameFindings.some((f) => f.check === "prd-actors") ? ucs : []).flatMap(({ model }) =>
      [...model.events.values()]
        .filter((ev) => !frame.users.some((u) => u.id === ev.actor))
        .map((ev) => `- **${model.ir.name}**: ${fill(p.phrases.unknown_actor, { actor: ev.actor, event: model.events.get(ev.id)?.label ?? ev.id })}`),
    ),
    // prd-design-docs is the author's to fix (a missing link), not a decision for the owner
    ...frameFindings.filter((f) => !["prd-pending", "prd-questions", "prd-actors", "prd-design-docs"].includes(f.check)).map((f) => `- ${f.message}`),
    ...pending.filter((x) => !criticalId(x.ids)).map(pendingLine),
    ...ucs.flatMap((uc) => irQuestions(uc.model, frame, p).map((q) => `- **${uc.model.ir.name}**: ${q}`)),
  ];
  // an assumption shared by several IRs is declared in each (the assumptions check wants the
  // declaration next to the marker), but it is one decision: the list shows it once, by id
  const seen = new Set<string>();
  const assumed = ucs
    .flatMap((uc) => uc.model.ir.assumptions ?? [])
    .filter((a) => !seen.has(a.id) && (seen.add(a.id), true))
    .map((a) => [a.id, a.question, a.proposal, a.basis]);
  if (questions.length === 0 && assumed.length === 0) return [p.labels.open_questions_none, ""];
  const out = [...questions, ""];
  if (assumed.length > 0) out.push(`**${p.labels.assumed}**`, "", ...table(p.labels.assumed_table, assumed), "");
  return out;
}

/**
 * The open questions of IRs reviewed on their own, without a PRD frame: the same wording the rendered
 * PRD uses (markers as the text to complete, undeclared cells and races as questions in the profile's
 * phrases, the other findings in the checker's words, then the assumed answers). A review of an
 * existing spec has no frame, but its owner should read questions, not finding codes
 */
export function renderQuestions(models: Model[], p: PrdProfile = DEFAULT_PROFILE): string {
  // no frame: actors are named as the IRs write them
  const frame = { users: [] } as unknown as PrdFrame;
  const ucs: LinkedUseCase[] = models.map((model) => ({ file: "", model }));
  return [...openQuestions(frame, ucs, [], p), ""].join("\n");
}

/**
 * Render the PRD. Deterministic: the same frame, IRs and profile give the same document, so a
 * re-render after an answer shows exactly what changed. frameFindings are the PRD-level findings
 * (checkPrd + checkProfile); IR findings are computed here so the document can never be rendered
 * with a stale question list
 */
export function renderPrd(frame: PrdFrame, ucs: LinkedUseCase[], frameFindings: Finding[], p: PrdProfile = DEFAULT_PROFILE): string {
  const out: string[] = p.title
    ? [`# ${frame.title}`, "", `\`${frame.prd}\` · ${frame.status}${frame.owner ? ` · ${frame.owner}` : ""}`, ""]
    : [];
  const builtIn = new Set<string>(BUILT_IN_SECTIONS);
  for (const s of p.sections) {
    const level = s.level ?? 2;
    // an optional free section the frame does not fill is left out; a required one shows TBD (checkProfile warns)
    if (s.id && !builtIn.has(s.id) && !s.required && !s.always && !nonEmptyString(frame.sections?.[s.id])) continue;
    // design_docs has nothing to show for a PRD without design docs
    if (s.id === "design_docs" && !s.always && (frame.design_docs ?? []).length === 0) continue;
    out.push(`${"#".repeat(level)} ${s.heading}`, "");
    switch (s.id) {
      case undefined:
        break;
      case "summary":
        out.push(frame.summary, "");
        break;
      case "problem":
        out.push(...frame.problem.map((x) => `- ${x}`), "");
        break;
      case "users":
        out.push(...frame.users.map((u) => `- **${u.label ?? u.id}**: ${u.description}`), "");
        break;
      case "goals":
        out.push(...table(p.labels.goal_table, frame.goals.map((g) => [g.id, g.statement, g.metric, g.target ?? ""])), "");
        break;
      case "non_goals":
        out.push(...(frame.non_goals.length > 0 ? frame.non_goals.map((x) => `- ${x}`) : ["-"]), "");
        break;
      case "use_case_list":
        // one line per usecase, with its critical scenarios (all of them when none is marked) under it
        for (const { model } of ucs) {
          const critical = model.ir.scenarios.filter((sc) => sc.critical);
          out.push(`- ${model.ir.name}`, ...(critical.length > 0 ? critical : model.ir.scenarios).map((sc) => `  - ${sc.name}`));
        }
        out.push("");
        break;
      case "use_cases":
        for (const uc of ucs) out.push(...useCaseSection(uc, frame, p, level));
        break;
      case "design_docs":
        // a PRD without design docs keeps only the heading when the profile marks it always, like any empty section
        for (const d of frame.design_docs ?? []) out.push(d.label ? `- [${d.label}](${d.spec})` : `- ${d.spec}`);
        out.push("");
        break;
      case "open_questions":
        out.push(...openQuestions(frame, ucs, frameFindings, p));
        break;
      default:
        out.push(frame.sections?.[s.id] ?? (s.required ? "TBD" : ""), "");
    }
  }
  // ASSUMED(<id>) is for tracing an assumption in the IR; the reader sees the profile's wording
  const text = out.join("\n").replace(/\s*ASSUMED\(([^)]+)\)/g, (_, id: string) => fill(p.phrases.assumed, { id }));
  return `${text.replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
