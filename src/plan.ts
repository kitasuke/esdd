// Test plan checks and the checklist view (docs/test-plan.md). A test plan is the target IR of the
// test layers: for every node the trace will ask about, the layer that confirms it, or why it gets
// no test. It holds decisions only; the behavior stays in the UseCase IR, and the checklist renders
// the steps from the IR instead of the plan.

import { parse as parseYaml } from "yaml";
import { findPendingMarker, outcomeTexts, raceWinnerText } from "./text.ts";
import { enumerateNodes, type NodeKind, raceNodeId, raceOutcomeNodeId, ruleCaseNodeId, type TraceNode } from "./trace.ts";
import { cellKey, type Finding, isServerRule, type Model } from "./types.ts";

export const PLAN_LAYERS = ["unit", "backend", "integration", "e2e", "manual"] as const;
export type PlanLayer = (typeof PLAN_LAYERS)[number];
export const PRIORITIES = ["high", "medium", "low"] as const;
/** The integration layers of a mobile app with an on-device state machine (docs/generation.md) */
export const INTEGRATION_LEVELS = ["state_machine", "screenshot"] as const;

/** Keys that would restate behavior: the plan points at the IR instead */
const BEHAVIOR_KEYS = ["name", "title", "steps", "action", "expected", "given", "when", "then", "outcome"];
const CASE_KEYS = ["node", "layer", "level", "priority", "environment", "reason"];
const IMPACT_KEYS = ["id", "surface", "screen", "basis", "evidence", "check", "question"];
const TOP_KEYS = ["plan", "omitted_layers", "cases", "excluded", "impact"];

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
  surface: string;
  screen?: string;
  basis: "spec" | "code";
  evidence: string | string[];
  check: string;
  question?: string;
}

export interface PlanDoc {
  /** Target usecase id */
  plan: string;
  /** layer → why this project leaves it out (docs/generation.md "Every platform gets unit, integration and E2E") */
  omitted_layers?: Partial<Record<PlanLayer, string>>;
  cases: PlanCase[];
  /** node → why it gets no case */
  excluded?: Record<string, string>;
  impact?: PlanImpact[];
}

/** Node kinds a plan routes. Outcomes are confirmed inside their transition's test and input cells via covers */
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
  const err = (message: string) => findings.push({ level: "error", check: "plan-schema", message });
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
  for (const key of Object.keys(raw)) if (!TOP_KEYS.includes(key)) err(`unknown key ${key} (allowed: ${TOP_KEYS.join(", ")})`);
  if (!isText(raw.plan)) err("plan must be a string holding the target usecase id");
  if (!Array.isArray(raw.cases)) err("cases must be a list");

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
  if (raw.excluded !== undefined && !isRecord(raw.excluded)) err("excluded must be a map of node → reason");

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
    for (const key of ["surface", "check"]) if (!isText(m[key])) err(`${at}: ${key} is missing`);
    if (m.basis !== "spec" && m.basis !== "code") err(`${at}: basis must be spec or code`);
    const ev = m.evidence;
    if (!isText(ev) && !(Array.isArray(ev) && ev.length > 0 && ev.every(isText))) err(`${at}: evidence is missing`);
  });

  if (findings.length > 0) return { doc: undefined, findings };
  return { doc: raw as unknown as PlanDoc, findings };
}

/** The nodes a plan must route: every node of a routed kind, except transitions some scenario walks */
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

/** A case's node, with `RULE-001` standing for every case of the rule */
function expandNode(model: Model, node: string): string[] {
  const rule = (model.ir.rules ?? []).find((r) => r.id === node);
  return rule ? rule.cases.map((_, i) => ruleCaseNodeId(rule.id, i)) : [node];
}

export function runPlanChecks(doc: PlanDoc, model: Model): Finding[] {
  const out: Finding[] = [];
  const add = (level: Finding["level"], check: string, message: string) => out.push({ level, check: `plan-${check}`, message });

  if (doc.plan !== model.ir.usecase) {
    add("error", "usecase", `plan names ${doc.plan}, but the IR is ${model.ir.usecase}`);
    return out;
  }

  const all = new Map(enumerateNodes(model).map((n) => [n.id, n]));
  const planned = plannedNodes(model);
  const plannedIds = new Set(planned.map((n) => n.id));
  const server = serverRuleCases(model);
  const omitted = doc.omitted_layers ?? {};
  const impactIds = new Set((doc.impact ?? []).map((m) => m.id));
  const excluded = doc.excluded ?? {};

  /** node id → layers routed to it */
  const routed = new Map<string, PlanLayer[]>();
  const seen = new Set<string>();

  doc.cases.forEach((c, i) => {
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
      routed.set(c.node, [...(routed.get(c.node) ?? []), c.layer]);
      return;
    }
    const ids = expandNode(model, c.node);
    for (const id of ids) {
      const node = all.get(id);
      if (!node) {
        add("error", "node", `${at}: no node ${id} in ${model.ir.usecase} (nor an impact entry)`);
        continue;
      }
      if (!PLANNED_KINDS.includes(node.kind)) {
        add(
          "error",
          "node",
          node.kind === "outcome"
            ? `${at}: an outcome is confirmed inside the test of its transition or scenario (by a marker), not by a case of its own`
            : `${at}: an input cell is confirmed through the scenarios and rule cases that cover it`,
        );
        continue;
      }
      const key = `${id} ${c.layer}`;
      if (seen.has(key)) add("error", "duplicate", `${at}: ${id} is routed to ${c.layer} twice`);
      seen.add(key);
      routed.set(id, [...(routed.get(id) ?? []), c.layer]);

      if (node.kind === "rule_case") {
        const want: PlanLayer = server.get(id) ? "backend" : "unit";
        if (c.layer !== want) {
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
        add("error", "layer", `${at}: e2e carries critical scenarios only — mark the scenario critical in the IR, or route it to integration`);
        continue;
      }
      const allowed = LAYERS_BY_KIND[node.kind] ?? [];
      if (!allowed.includes(c.layer)) {
        add("error", "layer", `${at}: a ${node.kind.replace("_", " ")} is confirmed at ${allowed.join(" / ")}, not ${c.layer}`);
      }
    }
  });

  for (const [id, reason] of Object.entries(excluded)) {
    const node = all.get(id);
    if (!node && !impactIds.has(id)) add("error", "node", `excluded.${id}: no such node or impact entry`);
    if (!isText(reason)) add("error", "excluded", `excluded.${id}: the reason is empty`);
    else {
      const marker = findPendingMarker(reason);
      if (marker) add("warn", "pending", `excluded.${id}: the reason carries ${marker}`);
    }
    if (routed.has(id)) add("error", "excluded", `excluded.${id}: the node also has a case`);
    if (node?.kind === "scenario" && node.critical) add("error", "excluded", `excluded.${id}: a critical scenario cannot be excluded`);
    if (node && !plannedIds.has(id) && node.kind === "transition") {
      add("warn", "excluded", `excluded.${id}: the transition is walked by ${node.coveredBy.join(", ")}, so it needs no stance`);
    }
  }

  for (const node of planned) {
    if (excluded[node.id] !== undefined) continue;
    const layers = routed.get(node.id) ?? [];
    if (layers.length === 0) {
      add("error", "coverage", `${node.id} (${node.kind.replace("_", " ")}: ${node.label}) has no case and no exclusion`);
      continue;
    }
    if (node.kind === "scenario") {
      if (omitted.integration === undefined && !layers.includes("integration") && !layers.includes("backend")) {
        add("error", "layer", `${node.id}: every scenario gets an integration case (the main body of coverage)`);
      }
      if (node.critical && !layers.includes("e2e")) {
        if (omitted.e2e === undefined) add("error", "layer", `${node.id}: a critical scenario gets an e2e case`);
        else if (!layers.includes("manual")) add("error", "layer", `${node.id}: e2e is omitted, so the critical scenario gets a manual case`);
      }
    }
  }

  for (const m of doc.impact ?? []) {
    if (excluded[m.id] === undefined && !routed.has(m.id)) add("error", "coverage", `${m.id} (impact: ${m.surface}) has no case and no exclusion`);
  }
  return out;
}

// ---- checklist ----

const LAYER_ORDER: readonly PlanLayer[] = ["manual", "e2e", "integration", "backend", "unit"];

function scenarioSteps(model: Model, scenarioId: string): string[] {
  const sc = model.ir.scenarios.find((s) => s.id === scenarioId)!;
  const lines = (sc.given ?? []).map((g) => `Given: ${g}`);
  if (!model.hasStateMachine || !sc.path || !model.initial) {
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

function nodeSteps(model: Model, node: TraceNode | undefined, impact: PlanImpact | undefined): string[] {
  if (impact) {
    return [`Where: ${impact.surface}${impact.screen ? ` > ${impact.screen}` : ""}`, `Check: ${impact.check}`];
  }
  if (!node) return [];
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
  return [];
}

/** The checklist: one line per case, grouped by layer. Manual cases carry their steps, rendered from the IR */
export function renderChecklist(doc: PlanDoc, model: Model): string {
  const all = new Map(enumerateNodes(model).map((n) => [n.id, n]));
  const impacts = new Map((doc.impact ?? []).map((m) => [m.id, m]));
  const uc = model.ir.usecase;
  const out: string[] = [`# Checklist — ${uc} ${model.ir.name}`, ""];
  for (const layer of LAYER_ORDER) {
    const cases = doc.cases.filter((c) => c.layer === layer);
    if (cases.length === 0) continue;
    out.push(`## ${layer}`, "");
    for (const c of cases) {
      for (const id of impacts.has(c.node) ? [c.node] : expandNode(model, c.node)) {
        const node = all.get(id);
        const impact = impacts.get(id);
        const label = impact ? `impact: ${impact.surface}${impact.screen ? ` > ${impact.screen}` : ""}` : (node?.label ?? "");
        const meta = [c.priority, c.level, c.environment].filter(Boolean).join(", ");
        // an impact entry is not an IR node, so it carries no test-name tag (the trace would reject one)
        const name = impact ? id : `\`${uc}__${id}\``;
        out.push(`- [ ] ${name} ${label}${meta ? ` (${meta})` : ""}`);
        if (impact && layer !== "manual") out.push(`  - Check: ${impact.check}`);
        if (layer === "manual") {
          if (c.reason) out.push(`  - Why manual: ${c.reason}`);
          for (const s of nodeSteps(model, node, impact)) out.push(`  - ${s}`);
        }
      }
    }
    out.push("");
  }
  const excluded = Object.entries(doc.excluded ?? {});
  if (excluded.length > 0) {
    out.push("## Not tested", "");
    for (const [id, reason] of excluded) out.push(`- \`${uc}__${id}\` — ${reason}`);
    out.push("");
  }
  const omitted = Object.entries(doc.omitted_layers ?? {});
  if (omitted.length > 0) {
    out.push("## Layers left out", "");
    for (const [layer, reason] of omitted) out.push(`- ${layer} — ${reason}`);
    out.push("");
  }
  return out.join("\n");
}
