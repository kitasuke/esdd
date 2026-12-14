// Test plan checks and the checklist view (docs/test-plan.md). The method fixes the layer of most
// nodes (every scenario at integration, critical ones at e2e, rule cases at unit or backend, races
// at backend and integration), so that routing is derived from the IR here, not written in the plan.
// A plan records only the decisions the method leaves open: priority, environment, the integration
// level on mobile apps, manual cases and why, layers the project leaves out, and where else the
// change shows (impact). A node that gets no test is declared once, in trace.yaml's untested.
// The plan is tied to the IR version it was decided against, and the trace (with --plan) checks that
// every resolved case has a result at its layer, so each decision is followed from spec to result.

import { parse as parseYaml } from "yaml";
import { routingPlatforms } from "./routing.ts";
import { findPendingMarker, outcomeTexts, raceWinnerText } from "./text.ts";
import { enumerateNodes, type NodeKind, raceNodeId, raceOutcomeNodeId, ruleCaseNodeId, type TraceNode, type TracePlan } from "./trace.ts";
import { cellKey, type Finding, isServerRule, type Model } from "./types.ts";

/** Every check --plan reports, in the order of docs/test-plan.md "Checks" (docs.test.ts keeps the two equal) */
export const PLAN_CHECKS = [
  "plan-stale",
  "plan-schema",
  "plan-usecase",
  "plan-node",
  "plan-duplicate",
  "plan-layer",
  "plan-coverage",
  "plan-untested",
  "plan-impact",
  "plan-manual",
  "plan-redundant",
  "plan-pending",
] as const;
type PlanCheck = (typeof PLAN_CHECKS)[number];
type PlanCheckName = PlanCheck extends `plan-${infer S}` ? S : never;

export const PLAN_LAYERS = ["unit", "backend", "integration", "e2e", "manual"] as const;
export type PlanLayer = (typeof PLAN_LAYERS)[number];
export const PRIORITIES = ["high", "medium", "low"] as const;
/** The integration levels of a mobile app with an on-device state machine (docs/generation.md) */
export const INTEGRATION_LEVELS = ["state_machine", "screenshot"] as const;

/** Keys that would restate behavior: the plan points at the IR instead */
const BEHAVIOR_KEYS = ["name", "title", "steps", "action", "expected", "given", "when", "then", "outcome"];
const CASE_KEYS = ["node", "layer", "level", "priority", "environment", "reason"];
const IMPACT_KEYS = ["id", "work", "surface", "screen", "basis", "evidence", "check", "question"];
const TOP_KEYS = ["plan", "ir_version", "routing", "omitted_layers", "cases", "impact"];

export interface PlanCase {
  node: string;
  layer: PlanLayer;
  level?: string;
  priority?: string;
  environment?: string;
  reason?: string;
}

export interface PlanImpact {
  id: string;
  /** A work item of the routing file: where it was found, once */
  work?: string;
  surface?: string;
  screen?: string;
  basis?: "spec" | "code";
  evidence?: string | string[];
  check: string;
  question?: string;
}

export interface PlanDoc {
  /** Target usecase id */
  plan: string;
  /** The IR's version (irVersion: source.version, then each source.sources version) the decisions were made against: a newer IR sends the plan back to review */
  ir_version?: string;
  /** The routing file of the same change, relative to the plan (docs/routing.md) */
  routing?: string;
  /** layer → why this project leaves it out (docs/generation.md "Every platform gets unit, integration and E2E") */
  omitted_layers?: Partial<Record<PlanLayer, string>>;
  cases?: PlanCase[];
  impact?: PlanImpact[];
}

/** The work items of a routing file, as far as the plan reads them */
export interface RoutingWork {
  id: string;
  platform: string;
  what?: string | undefined;
  evidence?: string | undefined;
  /** The routing requirements the work comes from, with their text: the way back to the spec */
  requirements: { id: string; text: string }[];
}

export interface PlanContext {
  /** trace.yaml's untested: node → why it gets no test */
  untested?: Record<string, string> | undefined;
  /** The work items of the routing file the plan names; undefined when it names none */
  routingWork?: RoutingWork[] | undefined;
}

/** Node kinds that get a test of their own. Outcomes are asserted inside their transition's test; input cells via covers */
const PLANNED_KINDS: readonly NodeKind[] = ["scenario", "rule_case", "transition", "ignored", "race", "race_outcome"];

/** The layers each node kind may be confirmed at (docs/generation.md "Test layers", docs/trace.md) */
const LAYERS_BY_KIND: Partial<Record<NodeKind, readonly PlanLayer[]>> = {
  scenario: ["backend", "integration", "e2e", "manual"],
  transition: ["unit", "backend", "integration", "manual"],
  ignored: ["unit", "backend", "integration", "manual"],
  race: ["unit", "backend"],
  race_outcome: ["unit", "backend", "integration"],
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Shape the YAML into a PlanDoc. Structural errors accumulate as findings; the doc is returned only when the shape holds */
export function parsePlan(source: string): { doc: PlanDoc | undefined; findings: Finding[] } {
  const findings: Finding[] = [];
  const check: PlanCheck = "plan-schema";
  const err = (message: string) => findings.push({ level: "error", check, message });
  let raw: unknown;
  try {
    raw = parseYaml(source);
  } catch (e) {
    err(`cannot parse YAML: ${(e as Error).message.split("\n")[0]}`);
    return { doc: undefined, findings };
  }
  if (!isRecord(raw)) {
    err("the top level must be a map");
    return { doc: undefined, findings };
  }
  for (const key of Object.keys(raw)) {
    if (key === "excluded") err("excluded: a node that gets no test is declared in trace.yaml's untested, the one place the trace reads it");
    else if (!TOP_KEYS.includes(key)) err(`unknown key ${key} (allowed: ${TOP_KEYS.join(", ")})`);
  }
  if (!isText(raw.plan)) err("plan must be a string holding the target usecase id");
  if (raw.routing !== undefined && !isText(raw.routing)) err("routing must be the path of the routing file");
  if (raw.ir_version !== undefined && !isText(raw.ir_version)) err("ir_version must be the IR's version (source.version, then each source.sources version, joined with \" + \"), as a string");
  if (raw.cases !== undefined && !Array.isArray(raw.cases)) err("cases must be a list");

  if (raw.omitted_layers !== undefined) {
    if (!isRecord(raw.omitted_layers)) err("omitted_layers must be a map of layer → reason");
    else
      for (const [layer, reason] of Object.entries(raw.omitted_layers)) {
        if (!(PLAN_LAYERS as readonly string[]).includes(layer) || layer === "manual") {
          err(`omitted_layers.${layer}: not a test layer (one of unit, backend, integration, e2e)`);
        }
        if (!isText(reason)) err(`omitted_layers.${layer}: the reason is empty`);
      }
  }

  (Array.isArray(raw.cases) ? raw.cases : []).forEach((c, i) => {
    const at = `cases[${i}]`;
    if (!isRecord(c)) {
      err(`${at}: must be a map`);
      return;
    }
    for (const key of Object.keys(c)) {
      if (BEHAVIOR_KEYS.includes(key)) {
        err(`${at}.${key}: a plan does not restate behavior — the steps and expected results come from the IR node the case names`);
      } else if (!CASE_KEYS.includes(key)) err(`${at}: unknown key ${key} (allowed: ${CASE_KEYS.join(", ")})`);
    }
    if (!isText(c.node)) err(`${at}: node is missing`);
    if (!(PLAN_LAYERS as readonly string[]).includes(String(c.layer))) {
      err(`${at}: layer "${String(c.layer ?? "")}" is not one of ${PLAN_LAYERS.join(" | ")}`);
    }
    if (c.priority !== undefined && !(PRIORITIES as readonly string[]).includes(String(c.priority))) {
      err(`${at}: priority "${String(c.priority)}" is not one of ${PRIORITIES.join(" | ")}`);
    }
    if (c.level !== undefined && !(INTEGRATION_LEVELS as readonly string[]).includes(String(c.level))) {
      err(`${at}: level "${String(c.level)}" is not one of ${INTEGRATION_LEVELS.join(" | ")}`);
    }
    for (const key of ["environment", "reason"]) {
      if (c[key] !== undefined && typeof c[key] !== "string") err(`${at}.${key}: must be a string`);
    }
  });

  if (raw.impact !== undefined && !Array.isArray(raw.impact)) err("impact must be a list");
  (Array.isArray(raw.impact) ? raw.impact : []).forEach((m, i) => {
    const at = `impact[${i}]`;
    if (!isRecord(m)) {
      err(`${at}: must be a map`);
      return;
    }
    for (const key of Object.keys(m)) if (!IMPACT_KEYS.includes(key)) err(`${at}: unknown key ${key} (allowed: ${IMPACT_KEYS.join(", ")})`);
    if (!isText(m.id) || !/^IMP-\d+$/.test(m.id)) err(`${at}: id must look like IMP-001`);
    if (!isText(m.check)) err(`${at}: check is missing`);
    if (m.work !== undefined) {
      if (!isText(m.work)) err(`${at}: work must be a work id of the routing file`);
      for (const key of ["surface", "basis", "evidence"]) {
        if (m[key] !== undefined) err(`${at}.${key}: the routing work item already records it; name it once, there`);
      }
      return;
    }
    if (!isText(m.surface)) err(`${at}: surface is missing (or name a routing work item with work)`);
    if (m.basis !== "spec" && m.basis !== "code") err(`${at}: basis must be spec or code`);
    const ev = m.evidence;
    if (!isText(ev) && !(Array.isArray(ev) && ev.length > 0 && ev.every(isText))) err(`${at}: evidence is missing`);
  });

  if (findings.length > 0) return { doc: undefined, findings };
  return { doc: raw as unknown as PlanDoc, findings };
}

/** The nodes that get a test of their own: every node of those kinds, except transitions some scenario walks */
export function plannedNodes(model: Model): TraceNode[] {
  return enumerateNodes(model).filter(
    (n) => PLANNED_KINDS.includes(n.kind) && !(n.kind === "transition" && n.coveredBy.length > 0),
  );
}

/** rule case node id → whether the server keeps the rule's promise */
function serverRuleCases(model: Model): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const rule of model.ir.rules ?? []) {
    rule.cases.forEach((_, i) => out.set(ruleCaseNodeId(rule.id, i), isServerRule(rule)));
  }
  return out;
}

/** The layers the method gives a node by itself (docs/generation.md "Test layers") */
function methodLayers(node: TraceNode, server: Map<string, boolean>): PlanLayer[] {
  switch (node.kind) {
    case "scenario":
      return node.critical ? ["integration", "e2e"] : ["integration"];
    case "rule_case":
      return [server.get(node.id) ? "backend" : "unit"];
    case "race":
      return ["backend"];
    default:
      return ["integration"];
  }
}

/** A case's node, with `RULE-001` standing for every case of the rule */
function expandNode(model: Model, node: string): string[] {
  const rule = (model.ir.rules ?? []).find((r) => r.id === node);
  return rule ? rule.cases.map((_, i) => ruleCaseNodeId(rule.id, i)) : [node];
}

export interface RoutedCase {
  node: string;
  layer: PlanLayer;
  /** Where the case comes from: the method's routing, or the plan */
  from: "method" | "plan";
  priority?: string | undefined;
  level?: string | undefined;
  environment?: string | undefined;
  reason?: string | undefined;
}

/**
 * The cases a plan resolves to: the method's routing for every node that gets a test, minus the layers the
 * project leaves out and the nodes declared untested, with the plan's cases added or annotating a method case
 */
export function resolveCases(model: Model, doc: PlanDoc | undefined, ctx: PlanContext = {}): RoutedCase[] {
  const server = serverRuleCases(model);
  const omitted = doc?.omitted_layers ?? {};
  const untested = ctx.untested ?? {};
  const out: RoutedCase[] = [];
  const byKey = new Map<string, RoutedCase>();
  for (const node of plannedNodes(model)) {
    if (untested[node.id] !== undefined) continue;
    for (const layer of methodLayers(node, server)) {
      if (omitted[layer] !== undefined) continue;
      const c: RoutedCase = { node: node.id, layer, from: "method" };
      out.push(c);
      byKey.set(`${node.id} ${layer}`, c);
    }
  }
  const impactIds = new Set((doc?.impact ?? []).map((m) => m.id));
  for (const pc of doc?.cases ?? []) {
    for (const id of impactIds.has(pc.node) ? [pc.node] : expandNode(model, pc.node)) {
      const annotations = { priority: pc.priority, level: pc.level, environment: pc.environment, reason: pc.reason };
      const existing = byKey.get(`${id} ${pc.layer}`);
      if (existing) Object.assign(existing, annotations);
      else {
        const c: RoutedCase = { node: id, layer: pc.layer, from: "plan", ...annotations };
        out.push(c);
        byKey.set(`${id} ${pc.layer}`, c);
      }
    }
  }
  return out;
}

/**
 * The version a plan is tied to: source.version, then the version of each entry in source.sources, joined with
 * " + ". An IR with no sources keeps its source.version as is; undefined when no version is recorded at all
 */
export function irVersion(model: Model): string | undefined {
  const source = model.ir.source;
  const parts = [source.version, ...(source.sources ?? []).map((s) => s.version)].filter(
    (v): v is string => typeof v === "string" && v.trim() !== "",
  );
  return parts.length > 0 ? parts.join(" + ") : undefined;
}

export function runPlanChecks(doc: PlanDoc, model: Model, ctx: PlanContext = {}): Finding[] {
  const out: Finding[] = [];
  const add = (level: Finding["level"], check: PlanCheckName, message: string) => out.push({ level, check: `plan-${check}`, message });

  if (doc.plan !== model.ir.usecase) {
    add("error", "usecase", `plan names ${doc.plan}, but the IR is ${model.ir.usecase}`);
    return out;
  }

  // the decisions hold for one version of the behavior; a changed IR sends them back to review. The version
  // covers every source the IR was converted from, so a revised design doc counts as much as a revised spec
  const version = irVersion(model);
  if (version === undefined) {
    add("warn", "stale", "the IR has no source.version, so the plan cannot be tied to the behavior it was decided against");
  } else if (doc.ir_version === undefined) {
    add("error", "stale", `record ir_version: "${version}", the IR version these decisions were made against`);
  } else if (doc.ir_version !== version) {
    add(
      "error",
      "stale",
      `the plan was decided against IR version ${doc.ir_version}, but the IR is ${version}: review each case against the IR diff, then set ir_version`,
    );
  }

  const all = new Map(enumerateNodes(model).map((n) => [n.id, n]));
  const server = serverRuleCases(model);
  const omitted = doc.omitted_layers ?? {};
  const impactIds = new Set((doc.impact ?? []).map((m) => m.id));
  const seenImpact = new Set<string>();
  for (const m of doc.impact ?? []) {
    if (seenImpact.has(m.id)) add("error", "duplicate", `impact ${m.id} is declared twice`);
    seenImpact.add(m.id);
  }
  const untested = ctx.untested ?? {};
  const seen = new Set<string>();

  (doc.cases ?? []).forEach((c, i) => {
    const at = `cases[${i}] ${c.node}`;
    if (c.layer === "manual") {
      if (!isText(c.reason)) add("error", "manual", `${at}: a manual case needs a reason — which observation no automated layer can make`);
    } else if (c.reason !== undefined) {
      add("error", "schema", `${at}: reason belongs to manual cases only`);
    }
    if (c.level !== undefined && c.layer !== "integration") add("error", "schema", `${at}: level belongs to integration cases only`);
    if (c.environment !== undefined && c.layer !== "e2e" && c.layer !== "manual") {
      add("error", "schema", `${at}: environment belongs to e2e and manual cases only`);
    }
    if (c.layer !== "manual" && omitted[c.layer] !== undefined) {
      add("error", "layer", `${at}: routed to ${c.layer}, which omitted_layers leaves out`);
    }
    const marker = c.reason ? findPendingMarker(c.reason) : undefined;
    if (marker) add("warn", "pending", `${at}: the reason carries ${marker}`);

    if (impactIds.has(c.node)) {
      if (untested[c.node] !== undefined) add("error", "untested", `${at}: ${c.node} is declared untested in trace.yaml, and also has a case`);
      const key = `${c.node} ${c.layer}`;
      if (seen.has(key)) add("error", "duplicate", `${at}: ${c.node} is routed to ${c.layer} twice`);
      seen.add(key);
      return;
    }
    let restates = true;
    for (const id of expandNode(model, c.node)) {
      const node = all.get(id);
      if (!node) {
        add("error", "node", `${at}: no node ${id} in ${model.ir.usecase} (nor an impact entry)`);
        restates = false;
        continue;
      }
      if (!PLANNED_KINDS.includes(node.kind) || (node.kind === "transition" && node.coveredBy.length > 0)) {
        add(
          "error",
          "node",
          node.kind === "outcome"
            ? `${at}: an outcome is asserted inside the test of its transition or scenario (by a marker), not by a case of its own`
            : node.kind === "input_cell"
              ? `${at}: an input cell is confirmed through the scenarios and rule cases that cover it`
              : `${at}: ${id} is confirmed by the test of ${node.coveredBy.join(", ")}, which walks it`,
        );
        restates = false;
        continue;
      }
      if (untested[id] !== undefined) add("error", "untested", `${at}: ${id} is declared untested in trace.yaml, and also has a case`);
      const key = `${id} ${c.layer}`;
      if (seen.has(key)) add("error", "duplicate", `${at}: ${id} is routed to ${c.layer} twice`);
      seen.add(key);
      const method = methodLayers(node, server);
      if (!method.includes(c.layer)) restates = false;

      if (node.kind === "rule_case") {
        if (c.layer !== method[0]) {
          add(
            "error",
            "layer",
            server.get(id)
              ? `${at}: ${id} belongs to a server-kept rule, so only a backend test proves it (not ${c.layer})`
              : `${at}: ${id} becomes a pure function and its unit test (not ${c.layer})`,
          );
        }
        continue;
      }
      if (node.kind === "scenario" && c.layer === "e2e" && !node.critical) {
        add("error", "layer", `${at}: e2e carries critical scenarios only — mark the scenario critical in the IR, or leave it to integration`);
        continue;
      }
      const allowed = LAYERS_BY_KIND[node.kind] ?? [];
      if (!allowed.includes(c.layer)) {
        add("error", "layer", `${at}: a ${node.kind.replace("_", " ")} is confirmed at ${allowed.join(" / ")}, not ${c.layer}`);
      }
    }
    if (restates && c.priority === undefined && c.level === undefined && c.environment === undefined) {
      add("warn", "redundant", `${at}: the method already routes it to ${c.layer}; write a case only to add a decision (priority, level, environment)`);
    }
  });

  // what is left after omissions and untested: every node that gets a test has a layer; a critical scenario keeps a detector
  const layersOf = new Map<string, PlanLayer[]>();
  for (const c of resolveCases(model, doc, ctx)) layersOf.set(c.node, [...(layersOf.get(c.node) ?? []), c.layer]);
  for (const node of plannedNodes(model)) {
    if (untested[node.id] !== undefined) {
      if (node.kind === "scenario" && node.critical) add("error", "untested", `${node.id}: a critical scenario cannot be declared untested`);
      continue;
    }
    const layers = layersOf.get(node.id) ?? [];
    if (layers.length === 0) {
      add(
        "error",
        "coverage",
        `${node.id} (${node.kind.replace("_", " ")}: ${node.label}) has no layer left after omitted_layers — give it a case, or declare it untested in trace.yaml`,
      );
      continue;
    }
    if (node.kind === "scenario" && node.critical && omitted.e2e !== undefined && !layers.includes("manual")) {
      add("error", "layer", `${node.id}: e2e is omitted, so the critical scenario gets a manual case`);
    }
  }

  const work = new Map((ctx.routingWork ?? []).map((w) => [w.id, w]));
  const { server: serverPlatforms, verification } = routingPlatforms();
  for (const m of doc.impact ?? []) {
    if (!layersOf.has(m.id)) add("error", "coverage", `${m.id} (impact) has no case`);
    if (ctx.routingWork === undefined) {
      if (m.work !== undefined) add("error", "impact", `${m.id}: names work ${m.work}, but the plan names no routing file`);
      continue;
    }
    // a surface with no work item (a screen the change does not touch, checked for regressions only) is written inline
    if (m.work === undefined) continue;
    const w = work.get(m.work);
    if (!w) add("error", "impact", `${m.id}: no work item ${m.work} in the routing file`);
    else if (serverPlatforms.includes(w.platform) || w.platform === verification || w.platform === "codegen") {
      add("error", "impact", `${m.id}: ${m.work} is ${w.platform} work, not a client surface a person or a test can look at`);
    }
  }
  return out;
}

// ---- checklist ----

function scenarioSteps(model: Model, scenarioId: string): string[] {
  const sc = model.ir.scenarios.find((s) => s.id === scenarioId)!;
  const lines = (sc.given ?? []).map((g) => `Given: ${g}`);
  if (!model.hasStateMachine || !sc.path || !model.initial) {
    if (sc.steps) {
      sc.steps.forEach((s, i) => {
        const expected = s.then ?? [];
        lines.push(`${i + 1}. ${s.when}${expected.length > 0 ? ` — ${expected.join("; ")}` : ""}`);
      });
      return lines;
    }
    lines.push(...(sc.when ?? []).map((w) => `When: ${w}`), ...(sc.then ?? []).map((t) => `Then: ${t}`));
    return lines;
  }
  let current = model.initial;
  sc.path.forEach((event, i) => {
    const cell = model.cells.get(cellKey(current, event))?.[0];
    const ev = model.events.get(event);
    const action = `${ev?.actor ?? "?"}: ${ev?.label ?? event}`;
    if (!cell || cell.impossible || !cell.to) {
      lines.push(`${i + 1}. ${action} — not possible in ${current}; fix the scenario path in the IR`);
      return;
    }
    const to = model.states.get(cell.to)?.label ?? cell.to;
    const expected = outcomeTexts(cell.outcome).filter((t) => t !== "");
    lines.push(`${i + 1}. ${action} → ${to}${expected.length > 0 ? ` — ${expected.join("; ")}` : ""}`);
    current = cell.to;
  });
  return lines;
}

function nodeSteps(model: Model, node: TraceNode): string[] {
  if (node.kind === "scenario") return scenarioSteps(model, node.id);
  if (node.kind === "race" || node.kind === "race_outcome") {
    const race = (model.ir.races ?? []).find((r) => {
      const id = raceNodeId(r.state, r.between);
      return node.id === id || node.id === raceOutcomeNodeId(id);
    });
    if (!race) return [];
    return [
      `In ${race.state}: ${race.between.join(" and ")} arrive together; ${raceWinnerText(race.winner)}`,
      ...outcomeTexts(race.outcome).map((t) => `Then: ${t}`),
    ];
  }
  return [`Check: ${node.label}`];
}

const AUTOMATED: readonly PlanLayer[] = ["e2e", "integration", "backend", "unit"];

/** Case nodes the checklist cannot render: neither an IR node nor an impact entry (--plan reports them) */
export function unknownCaseNodes(model: Model, doc: PlanDoc | undefined, ctx: PlanContext = {}): string[] {
  const known = new Set([...enumerateNodes(model).map((n) => n.id), ...(doc?.impact ?? []).map((m) => m.id)]);
  return [...new Set(resolveCases(model, doc, ctx).map((c) => c.node).filter((id) => !known.has(id)))];
}

/**
 * The checklist: what a person runs or looks at first (manual cases with their steps rendered from the IR,
 * then the impact checks), then the automated cases as the tags their tests must carry
 */
export function renderChecklist(model: Model, doc: PlanDoc | undefined, ctx: PlanContext = {}): string {
  const all = new Map(enumerateNodes(model).map((n) => [n.id, n]));
  const impacts = new Map((doc?.impact ?? []).map((m) => [m.id, m]));
  const work = new Map((ctx.routingWork ?? []).map((w) => [w.id, w]));
  const uc = model.ir.usecase;
  const cases = resolveCases(model, doc, ctx);
  const meta = (c: RoutedCase) => {
    const m = [c.priority, c.level, c.environment].filter(Boolean).join(", ");
    return m ? ` (${m})` : "";
  };
  const out: string[] = [`# Checklist — ${uc} ${model.ir.name}`, ""];

  const manual = cases.filter((c) => c.layer === "manual" && !impacts.has(c.node));
  if (manual.length > 0) {
    out.push("## Manual", "");
    for (const c of manual) {
      const node = all.get(c.node);
      if (!node) continue;
      out.push(`- [ ] \`${uc}__${c.node}\` ${node.label}${meta(c)}`);
      if (c.reason) out.push(`  - Why manual: ${c.reason}`);
      for (const s of nodeSteps(model, node)) out.push(`  - ${s}`);
    }
    out.push("");
  }

  const impactCases = cases.filter((c) => impacts.has(c.node));
  if (impactCases.length > 0) {
    out.push("## Impact", "");
    for (const c of impactCases) {
      const m = impacts.get(c.node)!;
      const w = m.work ? work.get(m.work) : undefined;
      const where = w ? `${w.platform}: ${w.what ?? w.id}` : `${m.surface ?? ""}${m.screen ? ` > ${m.screen}` : ""}`;
      // the trace reads impact tags when the plan is passed with the results, like any node's
      out.push(`- [ ] \`${uc}__${m.id}\` ${where} — ${c.layer}${meta(c)}`, `  - Check: ${m.check}`);
      if (c.reason) out.push(`  - Why manual: ${c.reason}`);
      if (w) {
        const from = w.requirements.map((r) => `${r.id} ${r.text}`).join("; ");
        out.push(`  - Found by routing: ${w.id}${from ? ` (from ${from})` : ""}${w.evidence ? ` — ${w.evidence}` : ""}`);
      } else if (m.evidence) {
        out.push(`  - Found by: ${m.basis} — ${Array.isArray(m.evidence) ? m.evidence.join("; ") : m.evidence}`);
      }
      if (m.question) out.push(`  - Question for the spec owner: ${m.question}`);
    }
    out.push("");
  }

  const automated = cases.filter((c) => c.layer !== "manual" && !impacts.has(c.node));
  if (automated.length > 0) {
    out.push("## Automated", "", "The tag each test carries in its name (`--tags` checks them).", "");
    for (const layer of AUTOMATED) {
      const inLayer = automated.filter((c) => c.layer === layer);
      if (inLayer.length === 0) continue;
      out.push(`- ${layer}: ${inLayer.map((c) => `\`${uc}__${c.node}\`${meta(c)}`).join(", ")}`);
    }
    out.push("");
  }

  const untested = Object.entries(ctx.untested ?? {});
  if (untested.length > 0) {
    out.push("## Not tested", "");
    for (const [id, reason] of untested) out.push(`- \`${uc}__${id}\` — ${reason}`);
    out.push("");
  }
  const omitted = Object.entries(doc?.omitted_layers ?? {});
  if (omitted.length > 0) {
    out.push("## Layers left out", "");
    for (const [layer, reason] of omitted) out.push(`- ${layer} — ${reason}`);
    out.push("");
  }
  return out.join("\n");
}

/** The work items of a parsed routing file, with the requirements each comes from */
export function routingWorkOf(doc: unknown): RoutingWork[] {
  if (!isRecord(doc) || !Array.isArray(doc.work)) return [];
  const reqs = new Map(
    (Array.isArray(doc.requirements) ? doc.requirements : []).filter(isRecord).map((r) => [String(r.id ?? ""), String(r.text ?? "")]),
  );
  return doc.work.filter(isRecord).map((w) => ({
    id: String(w.id ?? ""),
    platform: String(w.platform ?? ""),
    what: typeof w.what === "string" ? w.what : undefined,
    evidence: typeof w.evidence === "string" ? w.evidence : undefined,
    requirements: (Array.isArray(w.from) ? w.from : []).map((id) => ({ id: String(id), text: reqs.get(String(id)) ?? "" })),
  }));
}

/** What the trace reads from a plan: the resolved cases, and the impact entries as nodes of their own */
export function tracePlan(model: Model, doc: PlanDoc, ctx: PlanContext = {}): TracePlan {
  const work = new Map((ctx.routingWork ?? []).map((w) => [w.id, w]));
  return {
    cases: resolveCases(model, doc, ctx).map((c) => ({ node: c.node, layer: c.layer })),
    impact: (doc.impact ?? []).map((m) => {
      const w = m.work ? work.get(m.work) : undefined;
      return { id: m.id, label: `impact on ${w ? `${w.platform}: ${w.what ?? w.id}` : (m.surface ?? m.id)} — ${m.check}` };
    }),
  };
}
