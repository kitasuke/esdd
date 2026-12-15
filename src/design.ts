// Design doc check (docs/pdd.md "Writing a design doc"): the parts of a design doc the method adds have a
// fixed shape, so they are checked against the IRs the doc folds into:
//   - the behavior section: one table, one row per observable constraint, every column filled
//   - the IR column: every reference resolves in the IRs, written in full (no "…")
//   - proposed rows and rows with no IR place yet: each names an open point that is in the list
//   - the open points: unique ids, each with a proposal and who decides
//   - coverage: every IR item has a row or is named elsewhere in the doc (left to another part, no row)
//   - the concerns: one answered row per concern a design misses when nobody asks (concurrent requests,
//     the identity a downstream call carries, lost responses, ...). A review report carries the same table (--concerns),
//     and the ids its answers cite are in the report's own question list
// The doc stays in the team's own template; only the headings and markers are read, and a project names
// them in its own words (config designDoc).

import { config } from "./config.ts";
import { inputConditions } from "./checks.ts";
import type { Finding, Model } from "./types.ts";

export interface DesignDocLabels {
  /** Headings of the behavior section (matched case-insensitively at the start of the heading) */
  behaviorHeadings: string[];
  /** Headings of the open points section */
  openPointHeadings: string[];
  /** Header names of the open points table's columns */
  idHeaders: string[];
  proposalHeaders: string[];
  deciderHeaders: string[];
  /** Words that mark a row's consequence as the author's proposal */
  proposed: string[];
  /** Words an IR cell starts with when the answer has no IR place yet */
  noPlace: string[];
  /** Pattern of an open point id (a regular expression source), so other ids in parentheses are not taken for one */
  openPointId: string;
  /** Words in the "who decides" column that mean the implementation team, whose points stay out of the PRD */
  implementationDeciders: string[];
  /** Headings of the concerns section */
  concernHeadings: string[];
  /** Headings of a review report's question list, whose ids the report's concerns answers cite */
  questionHeadings: string[];
  /**
   * The concerns every design doc and review answers, one row each, matched at the start of the first cell
   * (case-insensitively). Empty, the concerns section is not required
   */
  concerns: string[];
  /** Words an answer starts with when the concern does not apply; a reason follows them */
  notApplicable: string[];
}

export const DEFAULT_DESIGN_LABELS: DesignDocLabels = {
  behaviorHeadings: ["Behavior"],
  openPointHeadings: ["Open points"],
  idHeaders: ["Id", "#"],
  proposalHeaders: ["Proposal"],
  deciderHeaders: ["Who decides"],
  proposed: ["proposed:"],
  noPlace: ["none yet", "none"],
  openPointId: "[A-Z]{1,2}\\d+",
  implementationDeciders: ["implementation team"],
  concernHeadings: ["Concerns"],
  questionHeadings: ["Questions", "Must-ask questions", "Assumptions"],
  concerns: [
    // two requests at once against a count, a limit or a unique value: read-then-compare needs a lock
    "Concurrent requests",
    // each call one component makes to another inside a request: whose identity the callee sees (the
    // signed-in user passed through, the calling component, or none when nobody is signed in), and whether
    // the callee's permission check accepts it
    "Downstream identity",
    // the other side did the work but the response never came: what is left behind, and how it is repaired
    "Lost responses",
    // an external service returns an error its documentation does not list
    "Undocumented errors",
    // a switch that tightens access: what was issued before it, the side it falls to when it cannot be
    // read, and which environments allow test values (listed as allowed, not only production refused)
    "Tightening switches",
    // an action done once (draw, subscribe, register, fetch and keep): what rebuilds or clears the thing it
    // acts on (a screen, a map, a connection, a cache), and what does it again
    "Done once",
    // a job that runs on a schedule: a run that lasts as long as the interval makes the scheduler skip or
    // overlap the next one, and a failed run waits for the next tick
    "Periodic jobs",
    // names and wording checked against the project's glossary
    "Terms",
  ],
  notApplicable: ["n/a:"],
};

export interface BehaviorRow {
  line: number;
  cells: string[];
}

export interface OpenPoint {
  line: number;
  id: string;
  proposal: string;
  decider: string;
}

export interface ConcernRow {
  line: number;
  concern: string;
  answer: string;
}

export interface DesignDoc {
  /** null when the doc has no concerns section with a table */
  concerns: { line: number; rows: ConcernRow[] } | null;
  /** null when the doc has no behavior section */
  behavior: { line: number; header: string[]; rows: BehaviorRow[] } | null;
  /** null when the doc has no open points section with a table */
  openPoints: { line: number; header: string[]; points: OpenPoint[] } | null;
  /** Text outside the behavior table, where items left to other parts or given no row are named */
  rest: string;
}

export function labels(): DesignDocLabels {
  return { ...DEFAULT_DESIGN_LABELS, ...config().designDoc };
}

/** Splits a Markdown table line into cells, keeping `|` inside backticks */
function splitRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  let code = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "`") code = !code;
    if (c === "\\" && body[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (c === "|" && !code) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparator = (cells: string[]) => cells.every((c) => /^:?-{1,}:?$/.test(c));

// Drop everything from a "<" to the next ">", and any "<" or ">" left over. A scan rather than a regex
// replace: one pass of /<[^>]+>/ can leave a tag behind when tags overlap ("<<u>u>").
export function stripTags(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "<") {
      const close = s.indexOf(">", i + 1);
      if (close >= 0) i = close; // a tag: skip to its end
      continue; // a lone "<" is dropped, the rest of the heading is kept
    }
    if (ch !== ">") out += ch;
  }
  return out;
}

function headingText(line: string): { level: number; text: string } | null {
  const m = /^(#{1,6})\s+(.*)$/.exec(line);
  if (!m) return null;
  // strip inline markup a template may put on headings (<u>…</u>, **…**), so no tag survives into the heading text
  const text = stripTags(m[2]!).replace(/\*\*/g, "").trim();
  return { level: m[1]!.length, text };
}

const matchesHeading = (text: string, words: string[]) =>
  words.some((w) => text.toLowerCase().startsWith(w.toLowerCase()));

interface Table {
  line: number;
  header: string[];
  rows: { line: number; cells: string[] }[];
  /** line indexes the table occupies */
  span: [number, number];
}

/** The first table under the heading whose text matches, before the next heading of the same or a higher level */
function tableUnder(lines: string[], words: string[]): { headingLine: number; table: Table | null } | null {
  for (let i = 0; i < lines.length; i++) {
    const h = headingText(lines[i]!);
    if (!h || !matchesHeading(h.text, words)) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const next = headingText(lines[j]!);
      if (next && next.level <= h.level) break;
      if (!lines[j]!.trim().startsWith("|")) continue;
      const header = splitRow(lines[j]!);
      const rows: Table["rows"] = [];
      let k = j + 1;
      for (; k < lines.length && lines[k]!.trim().startsWith("|"); k++) {
        const cells = splitRow(lines[k]!);
        if (isSeparator(cells)) continue;
        rows.push({ line: k + 1, cells });
      }
      return { headingLine: i + 1, table: { line: j + 1, header, rows, span: [j, k - 1] } };
    }
    return { headingLine: i + 1, table: null };
  }
  return null;
}

export function parseDesignDoc(source: string): DesignDoc {
  const l = labels();
  const lines = source.split(/\r?\n/);
  const b = tableUnder(lines, l.behaviorHeadings);
  const o = tableUnder(lines, l.openPointHeadings);
  let points: OpenPoint[] = [];
  if (o?.table) {
    const col = (names: string[]) =>
      o.table!.header.findIndex((h) => names.some((n) => h.toLowerCase() === n.toLowerCase()));
    const [id, proposal, decider] = [col(l.idHeaders), col(l.proposalHeaders), col(l.deciderHeaders)];
    points = o.table.rows.map((r) => ({
      line: r.line,
      id: id >= 0 ? (r.cells[id] ?? "") : "",
      proposal: proposal >= 0 ? (r.cells[proposal] ?? "") : "",
      decider: decider >= 0 ? (r.cells[decider] ?? "") : "",
    }));
  }
  const c = tableUnder(lines, l.concernHeadings);
  const span = b?.table?.span;
  const rest = lines.filter((_, i) => !span || i < span[0] || i > span[1]).join("\n");
  return {
    concerns: c?.table
      ? {
          line: c.table.line,
          rows: c.table.rows.map((r) => ({ line: r.line, concern: r.cells[0] ?? "", answer: r.cells.slice(1).join(" | ").trim() })),
        }
      : null,
    behavior: b?.table ? { line: b.table.line, header: b.table.header, rows: b.table.rows } : null,
    openPoints: o?.table ? { line: o.table.line, header: o.table.header, points } : null,
    rest,
  };
}

const norm = (s: string) => s.replace(/`/g, "").replace(/\s*×\s*/g, "×").trim();

/** Every reference an IR column may name, per IR: cells, races, rules, scenarios and input cells */
export function designRefs(model: Model): Set<string> {
  const refs = new Set<string>();
  for (const list of model.cells.values()) for (const c of list) refs.add(`${c.from}×${c.on}`);
  for (const r of model.ir.races ?? []) refs.add(`race ${r.state}`);
  for (const r of model.ir.rules ?? []) refs.add(r.id);
  for (const s of model.ir.scenarios) refs.add(s.id);
  for (const [id, conds] of inputConditions(model)) for (const c of conds) refs.add(`${id}×${c}`);
  return refs;
}

/** The references an IR column names: cells and input cells (A × b), races (race STATE), ids (RULE-001) */
export function refsIn(cell: string, extraPatterns: RegExp[] = []): string[] {
  const out: string[] = [];
  // even segments are prose, odd ones are code spans
  const segments = cell.split("`");
  const code = segments.filter((_, i) => i % 2 === 1);
  const prose = segments.filter((_, i) => i % 2 === 0).join(" ");
  const isMarker = (s: string) => /^(?:TBD|ASSUMED|TODO)\(/.test(s.trim());
  for (const m of cell.matchAll(/race\s+`?([A-Za-z0-9_]+)`?/g)) out.push(`race ${m[1]}`);
  for (const c of code) if (c.includes("×") && !isMarker(c)) out.push(norm(c));
  const plain = prose.replace(/(?:TBD|ASSUMED|TODO)\([^)]*\)/g, " ");
  for (const m of plain.matchAll(/([A-Za-z0-9_.-]+)\s*×\s*([A-Za-z0-9_.-]+)/g)) out.push(`${m[1]}×${m[2]}`);
  const ids = [plain, ...code.filter((c) => !isMarker(c))].join(" ");
  for (const m of ids.matchAll(/\b[A-Z][A-Z0-9]*-[A-Za-z0-9_-]+\b/g)) out.push(m[0]);
  for (const p of extraPatterns) {
    for (const m of ids.matchAll(new RegExp(p.source, p.flags.includes("g") ? p.flags : `${p.flags}g`))) out.push(m[0]);
  }
  return [...new Set(out)];
}

/** Open point ids a row cites: TBD(O2), ASSUMED(W4), and ids in parentheses, ASCII or full width */
export function openPointIdsIn(text: string): string[] {
  const id = labels().openPointId;
  const whole = new RegExp(`^(?:${id})$`);
  const within = new RegExp(`(?<![A-Za-z0-9_-])(?:${id})(?![A-Za-z0-9_-])`, "g");
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:TBD|ASSUMED)\(([^):]+)/g)) if (whole.test(m[1]!.trim())) out.add(m[1]!.trim());
  for (const m of text.matchAll(/[(\uFF08]([^)\uFF09]+)[)\uFF09]/g)) for (const x of m[1]!.matchAll(within)) out.add(x[0]);
  return [...out];
}

export interface DesignCheckOptions {
  /** References the IRs carry that the core model does not (a project's own item ids) */
  extraRefs?: Iterable<string>;
  /** Patterns of those references, so the IR column's tokens are recognized as references */
  extraRefPatterns?: RegExp[];
}

/**
 * The concerns section: every configured concern has a row with an answer (a decision, the rows or open
 * points that settle it, or a not-applicable word and the reason). Open point ids an answer names are in
 * the list when the doc has one. A review report carries the same table about the doc it reviews
 */
export function checkConcerns(doc: DesignDoc, cited?: { ids: Set<string>; list: string }): Finding[] {
  const l = labels();
  const findings: Finding[] = [];
  const err = (message: string) => findings.push({ level: "error", check: "design-concerns", message });
  if (l.concerns.length === 0) return findings;
  if (!doc.concerns) {
    err(
      `no concerns section (a heading starting with ${l.concernHeadings.map((h) => `"${h}"`).join(" or ")} followed by a table with one row each for: ${l.concerns.join(", ")})`,
    );
    return findings;
  }
  const lower = (s: string) => s.toLowerCase();
  const known = cited ?? (doc.openPoints ? { ids: new Set(doc.openPoints.points.map((p) => p.id)), list: "the open points" } : null);
  for (const concern of l.concerns) {
    const row = doc.concerns.rows.find((r) => lower(r.concern).startsWith(lower(concern)));
    if (!row) {
      err(`line ${doc.concerns.line}: the concerns table has no row for "${concern}"`);
      continue;
    }
    const at = `line ${row.line}`;
    if (!row.answer) {
      err(`${at}: "${concern}" has no answer (a decision, the rows or open points that settle it, or ${l.notApplicable[0]} and why)`);
      continue;
    }
    const na = l.notApplicable.find((w) => lower(row.answer).startsWith(lower(w)));
    if (na && !row.answer.slice(na.length).trim()) err(`${at}: "${concern}" is marked ${na} with no reason`);
    if (known) {
      for (const id of openPointIdsIn(row.answer)) {
        if (!known.ids.has(id)) err(`${at}: ${id} is not in ${known.list}`);
      }
    }
  }
  return findings;
}

/**
 * A review report's concerns table. The ids its answers cite are the report's own questions, not a table
 * that happens to sit under an open-points heading (a report may quote the reviewed doc's list)
 */
export function checkReportConcerns(source: string): Finding[] {
  const l = labels();
  const lines = source.split(/\r?\n/);
  const ids = new Set<string>();
  let tables = 0;
  // A report may split its questions by tier (must-ask, assumptions), so every table under every question heading counts
  for (let i = 0; i < lines.length; i++) {
    const h = headingText(lines[i]!);
    if (!h || !matchesHeading(h.text, l.questionHeadings)) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const next = headingText(lines[j]!);
      if (next && next.level <= h.level) break;
      if (!lines[j]!.trim().startsWith("|")) continue;
      const header = splitRow(lines[j]!);
      const found = header.findIndex((c) => l.idHeaders.some((n) => c.toLowerCase() === n.toLowerCase()));
      const col = found >= 0 ? found : 0;
      for (j++; j < lines.length && lines[j]!.trim().startsWith("|"); j++) {
        const cells = splitRow(lines[j]!);
        if (!isSeparator(cells) && cells[col]) ids.add(cells[col]!);
      }
      tables++;
    }
  }
  const list = tables ? "the question list" : `the question list (no ${l.questionHeadings.map((h) => `"${h}"`).join(" or ")} table)`;
  return checkConcerns(parseDesignDoc(source), { ids, list });
}

export function checkDesign(doc: DesignDoc, models: Model[], opts: DesignCheckOptions = {}): Finding[] {
  const l = labels();
  const findings: Finding[] = [];
  const err = (check: string, message: string) => findings.push({ level: "error", check, message });
  const warn = (check: string, message: string) => findings.push({ level: "warn", check, message });

  if (!doc.behavior) {
    err("design-behavior", `no behavior section (a heading starting with ${l.behaviorHeadings.map((h) => `"${h}"`).join(" or ")} followed by a table)`);
    return findings;
  }
  const { header, rows } = doc.behavior;
  // exactly four: with a fifth column the IR column would be read from the wrong place
  if (header.length !== 4) {
    err("design-behavior", `line ${doc.behavior.line}: the behavior table has 4 columns (constraint, enforced at, what the user sees, IR); it has ${header.length}`);
    return findings;
  }

  const known = new Set<string>(opts.extraRefs ?? []);
  for (const m of models) for (const r of designRefs(m)) known.add(r);
  const pointIds = new Set((doc.openPoints?.points ?? []).map((p) => p.id));
  const referenced = new Set<string>();

  for (const row of rows) {
    const at = `line ${row.line}`;
    const [constraint, , sees] = row.cells;
    const ir = row.cells[3] ?? "";
    header.forEach((h, i) => {
      if (!(row.cells[i] ?? "").trim()) err("design-behavior", `${at}: the "${h}" column is empty`);
    });
    if (/…|\.\.\./.test(ir)) err("design-behavior", `${at}: the IR column lists its items in full, not with "…"`);
    const rowText = row.cells.join(" | ");
    const cited = openPointIdsIn(rowText);
    const isProposed = l.proposed.some((w) => (sees ?? "").toLowerCase().includes(w.toLowerCase()));
    const noPlace = l.noPlace.some((w) => ir.toLowerCase().startsWith(w.toLowerCase()));
    if ((isProposed || noPlace) && cited.length === 0) {
      err(
        "design-open-points",
        `${at}: ${isProposed ? "a proposed row" : "a row with no IR place yet"} names the open point that decides it ("${constraint}")`,
      );
    }
    for (const id of cited) {
      if (!pointIds.has(id)) err("design-open-points", `${at}: ${id} is not in the open points`);
    }
    const refs = refsIn(ir, opts.extraRefPatterns);
    for (const r of refs) referenced.add(r);
    // a row with no IR place yet names where the answer will go, which does not exist yet
    if (noPlace) continue;
    if (refs.length === 0) err("design-refs", `${at}: the IR column names no IR item ("${ir}")`);
    for (const r of refs) {
      if (!known.has(r)) err("design-refs", `${at}: ${r} is not in the IRs`);
    }
  }

  if (doc.openPoints) {
    const seen = new Set<string>();
    for (const p of doc.openPoints.points) {
      const at = `line ${p.line}`;
      if (!p.id) err("design-open-points", `${at}: an open point has no id`);
      else if (seen.has(p.id)) err("design-open-points", `${at}: ${p.id} is used twice; ids are unique across the design docs of one PRD`);
      seen.add(p.id);
      if (!p.proposal) err("design-open-points", `${at}: ${p.id || "the open point"} has no proposal`);
      if (!p.decider) err("design-open-points", `${at}: ${p.id || "the open point"} does not say who decides`);
    }
  }

  // coverage: an IR item with no row is named elsewhere in the doc (left to another part, or no row and why)
  const named = (word: string) => new RegExp(`(^|[^A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`).test(doc.rest);
  const extra = [...(opts.extraRefs ?? [])].filter((r) => !referenced.has(r) && !named(r));
  if (extra.length > 0) {
    warn("design-coverage", `${extra.length} IR item(s) have no row and are not named as left to another part or given no row: ${extra.join(", ")}`);
  }
  for (const m of models) {
    const missing: string[] = [];
    for (const list of m.cells.values()) {
      for (const c of list) {
        if (!referenced.has(`${c.from}×${c.on}`) && !named(c.on)) missing.push(`${c.from} × ${c.on}`);
      }
    }
    for (const r of m.ir.races ?? []) {
      if (!referenced.has(`race ${r.state}`) && !named(r.between[0]) && !named(r.between[1])) missing.push(`race ${r.state}`);
    }
    for (const r of m.ir.rules ?? []) {
      if (!referenced.has(r.id) && !named(r.id)) missing.push(r.id);
    }
    for (const [id, conds] of inputConditions(m)) {
      const na = m.ir.inputs?.find((i) => i.id === id)?.na ?? {};
      for (const c of conds) {
        if (c in na) continue;
        if (!referenced.has(`${id}×${c}`) && !named(id)) missing.push(`${id}×${c}`);
      }
    }
    if (missing.length > 0) {
      warn(
        "design-coverage",
        `${m.ir.usecase}: ${missing.length} IR item(s) have no row and are not named as left to another part or given no row: ${missing.join(", ")}`,
      );
    }
  }
  findings.push(...checkConcerns(doc));
  return findings;
}
