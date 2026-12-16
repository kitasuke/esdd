// ESDD UseCase IR checker CLI
//
// Usage:
//   node src/cli.ts <ir.yaml> [<ir.yaml> ...] [--definitions <definitions.yaml>]
//                   [--bindings <bindings.yaml>] [--steps <steps.yaml>] [--suggest-paths] [--json] [--strict]
//                   [--results <unit|backend|integration|e2e|manual>=<junit.xml|dir|go-test.json|log|runs.yaml> ...]
//                   [--trace <trace.yaml>] [--scenarios <dir>] [--tags <test file> ...] [--tag-map <map.tsv> ...] [--approved [--frozen <draft.yaml> ...]]
//   node src/cli.ts <ir.yaml> [<ir.yaml> ...] --digest [--profile <profile.yaml>]
//   node src/cli.ts <ir.yaml> [<ir.yaml> ...] --answers <ledger.yaml>
//   node src/cli.ts <ir.yaml> [<ir.yaml> ...] --questions [--profile <profile.yaml>]
//   node src/cli.ts --prd <frame.prd.yaml> [--profile <profile.yaml>] [--render | --rendered <prd.md>]
//   node src/cli.ts --design <design-doc.md> <ir.yaml> [<ir.yaml> ...]
//   node src/cli.ts --concerns <review.md> [<review.md> ...]
//   node src/cli.ts --routing <routing.yaml> [<routing.yaml> ...]
//   node src/cli.ts <ir.yaml> --plan <plan.yaml> [--trace <trace.yaml>] [--checklist]
//   node src/cli.ts <ir.yaml> --checklist [--trace <trace.yaml>]
//   any of the above with --config <config.ts> (the project configuration, src/config.ts)
//
// --bindings checks a locator/literal contract (docs/bindings.md).
// When the target usecase's IR is passed alongside, the full-population
// cross-check of literal_coverage also runs.
// --steps checks step definitions (docs/generation.md "Step definitions and scenario files").
// With the target IR passed alongside, every IR event / given / outcome / rule case must resolve.
// --results manual=<runs.yaml> reads the runs a person recorded for manual cases and impact checks.
// --results cross-checks that every behavior node of the IR is confirmed by a test that
// actually ran (the behavior trace — docs/trace.md). --trace holds the untested / owned_by /
// negative_controls declarations. --scenarios reads negative_control.controls[].nodes from
// scenario files and checks that every node Green through a direct test has a negative control.
// --tags reads test source files (no results) and checks that every scenario and rule case is named
// by `<usecase>__<node>` in at least one of them — tag coverage, before any test runs (docs/trace.md).
// --tag-map does the same for tests that name nodes of an IR the change does not commit: the tags sit in
// a map (tag, test file, test name) instead of the test names, and each row must name a declared test
// in a file that carries no tag itself (docs/trace.md "Tags for an IR that is not committed").
// --approved checks the IRs as approved IRs (docs/approval.md): the approval record and spec version
// are required, the file name must match the usecase id, and pending markers become errors.
// --frozen <draft> (with --approved, repeatable) compares each approved IR with the frozen draft of the same
// usecase whose hash was approved: parsed, only the versions in source and source.approval may differ.
// --digest runs no checks: it prints each IR as the approval digest, Markdown for the approver
// (one item per line, input coverage and assumptions as tables — docs/approval.md); --profile sets
// its labels (the profile's digest key).
// --answers folds a review round's answers into the IRs in place (docs/pipeline.md "Keep an answer
// ledger"): TBD markers and replaced assumptions become the answers; run the checks again after.
// --questions prints the IRs' open questions as the rendered PRD words them (docs/prd.md), for a
// review that has no PRD frame; --profile localizes the phrases
// --prd checks a PRD frame together with the IRs it links (docs/prd.md); with --render it prints the
// PRD as Markdown instead, laid out by the profile (the default profile when --profile is omitted).
// --rendered checks that a committed rendered PRD equals a fresh render (it is never edited by hand).
// An approved frame's IRs get the approval check, and design docs that are local files are read for
// their open point ids.
// With --approved, the frame's status has to be approved (every warn is then an error).
// --design checks a design doc against the IRs it folds into (docs/pdd.md "Writing a design doc"): the
// behavior table's shape, that its IR column resolves in the IRs, that proposed rows name an open point in
// the list, the open points' ids, proposals and deciders, the concerns table, and (warn) IR items with no
// row named nowhere.
// --concerns checks only the concerns table, in a design doc review (docs/pdd.md "Reviewing a design doc").
// --routing checks routing files (docs/routing.md): which platforms a change has work on, in what
// order; platform names come from the configuration's routing field.
// --plan checks a test plan against the IR passed alongside (docs/test-plan.md). The method's routing is
// derived from the IR; the plan holds only the decisions it leaves open, and --trace supplies the untested
// declarations. --checklist prints the checklist instead (from the IR alone when no plan is passed):
// manual cases with their steps rendered from the IR, impact checks, then the automated cases' tags.
//
// Exit codes: 0 = no errors / 1 = errors (with --strict, warns too) / 2 = invalid input

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { parse as parseYaml } from "yaml";
import { applyAnswers, describeApplied, parseLedger } from "./answers.ts";
import { parseBindings, runBindingsChecks } from "./bindings.ts";
import { checkScope, coveredCells, inputConditions, runChecks } from "./checks.ts";
import { loadObservationNames } from "./definitions.ts";
import { renderDigest } from "./digest.ts";
import { checkApproved, checkBinding, checkTestsFromApproved, escalatePending } from "./approval.ts";
import { checkDesign, checkReportConcerns, parseDesignDoc } from "./design.ts";
import { existsSync } from "node:fs";
import { configure, type EsddConfig } from "./config.ts";
import { parseIR } from "./parse.ts";
import {
  checkPrd,
  checkProfile,
  type LinkedDesignDoc,
  type LinkedUseCase,
  mergeProfile,
  parsePrd,
  renderPrd,
  renderQuestions,
} from "./prd.ts";
import { checkRouting } from "./routing.ts";
import { parsePlan, type PlanDoc, renderChecklist, resolveCases, type RoutingWork, routingWorkOf, runPlanChecks, tracePlan, unknownCaseNodes } from "./plan.ts";
import { parseSteps, runStepsChecks } from "./steps.ts";
import { suggestPaths } from "./paths.ts";
import {
  checkTagCoverage,
  checkTagMap,
  collectScenarioControls,
  formatTraceTable,
  LAYERS,
  type Layer,
  parseGoTestJson,
  parseJUnit,
  parseOutcomeMarkers,
  parseTagMap,
  parseManualRuns,
  parseTrace,
  runTrace,
  type ScenarioControls,
  tagCoverageSummary,
  type TagCoverageRow,
  type TestSource,
  type TestCaseResult,
  type TraceDoc,
  type TraceRow,
  traceSummary,
  pairSummary,
  type PairCoverage,
} from "./trace.ts";
import { cellKey, type Finding, type Model } from "./types.ts";

interface Args {
  files: string[];
  bindings: string[];
  steps: string[];
  results: { layer: Layer; path: string }[];
  scenarios?: string;
  traces: string[];
  tags: string[];
  tagMaps: string[];
  definitions?: string;
  suggest: boolean;
  json: boolean;
  strict: boolean;
  approved: boolean;
  frozen: string[];
  digest: boolean;
  questions: boolean;
  prd?: string;
  rendered?: string;
  design?: string;
  concerns: string[];
  routing: string[];
  plans: string[];
  checklist: boolean;
  profile?: string;
  answers?: string;
  render: boolean;
  config?: string;
}

// When run via `pnpm --filter`, cwd is the package directory, so resolve
// relative paths against the caller (INIT_CWD, assumed to be the repo root)
function resolveInput(p: string): string {
  if (isAbsolute(p)) return p;
  return resolve(process.env["INIT_CWD"] ?? process.cwd(), p);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    files: [],
    bindings: [],
    steps: [],
    results: [],
    traces: [],
    tags: [],
    concerns: [],
    routing: [],
    plans: [],
    checklist: false,
    tagMaps: [],
    suggest: false,
    json: false,
    strict: false,
    approved: false,
    frozen: [],
    digest: false,
    questions: false,
    render: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      // `pnpm run` passes `--` through verbatim, so skip it as a separator
      continue;
    }
    if (a === "--definitions") {
      args.definitions = argv[++i];
    } else if (a === "--bindings") {
      const p = argv[++i];
      if (p) args.bindings.push(p);
    } else if (a === "--steps") {
      const p = argv[++i];
      if (p) args.steps.push(p);
    } else if (a === "--results") {
      const v = argv[++i] ?? "";
      const eq = v.indexOf("=");
      const layer = v.slice(0, eq);
      if (eq < 0 || !(LAYERS as readonly string[]).includes(layer)) {
        console.error(`--results takes <${LAYERS.join("|")}>=<path>: ${v}`);
        process.exit(2);
      }
      args.results.push({ layer: layer as Layer, path: v.slice(eq + 1) });
    } else if (a === "--scenarios") {
      args.scenarios = argv[++i];
    } else if (a === "--tags") {
      const p = argv[++i];
      if (p) args.tags.push(p);
    } else if (a === "--tag-map") {
      const p = argv[++i];
      if (p) args.tagMaps.push(p);
    } else if (a === "--trace") {
      const p = argv[++i];
      if (p) args.traces.push(p);
    } else if (a === "--suggest-paths") {
      args.suggest = true;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--strict") {
      args.strict = true;
    } else if (a === "--approved") {
      args.approved = true;
    } else if (a === "--frozen") {
      const p = argv[++i];
      if (p) args.frozen.push(p);
    } else if (a === "--digest") {
      args.digest = true;
    } else if (a === "--questions") {
      args.questions = true;
    } else if (a === "--prd") {
      args.prd = argv[++i];
    } else if (a === "--rendered") {
      args.rendered = argv[++i];
    } else if (a === "--design") {
      args.design = argv[++i];
    } else if (a === "--concerns") {
      // every report up to the next option, as the usage shows (--concerns <review.md> [<review.md> ...])
      while (i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) args.concerns.push(argv[++i]!);
    } else if (a === "--routing") {
      const p = argv[++i];
      if (p) args.routing.push(p);
    } else if (a === "--plan") {
      const p = argv[++i];
      if (p) args.plans.push(p);
    } else if (a === "--checklist") {
      args.checklist = true;
    } else if (a === "--answers") {
      args.answers = argv[++i];
    } else if (a === "--profile") {
      args.profile = argv[++i];
    } else if (a === "--render") {
      args.render = true;
    } else if (a === "--config") {
      args.config = argv[++i];
    } else if (a.startsWith("--")) {
      console.error(`unknown option: ${a}`);
      process.exit(2);
    } else {
      args.files.push(a);
    }
  }
  return args;
}

/** A file is returned as is; a directory yields the files under it with the given extensions, recursively */
function collectFiles(path: string, exts: string[]): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((e) => {
    const child = join(path, e.name);
    if (e.isDirectory()) return collectFiles(child, exts);
    return exts.some((x) => e.name.endsWith(x)) ? [child] : [];
  });
}

/** Collects, from scenario files, the negative control records that name IR nodes */
function loadScenarioControls(dir: string): ScenarioControls {
  let files: string[];
  try {
    files = collectFiles(resolveInput(dir), [".yaml", ".yml"]);
  } catch (e) {
    console.error(`cannot read --scenarios ${dir}: ${(e as Error).message}`);
    process.exit(2);
  }
  return collectScenarioControls(files.map((f) => ({ path: f, text: readFileSync(f, "utf8") })));
}

function loadResults(specs: Args["results"]): TestCaseResult[] {
  const results: TestCaseResult[] = [];
  for (const { layer, path } of specs) {
    let files: string[];
    if (layer === "manual") {
      // a manual run record (docs/test-plan.md "Manual runs"): YAML, one row per run a person made
      try {
        for (const f of collectFiles(resolveInput(path), [".yaml", ".yml"])) results.push(...parseManualRuns(readFileSync(f, "utf8"), f));
      } catch (e) {
        console.error(`cannot read --results manual=${path}: ${(e as Error).message}`);
        process.exit(2);
      }
      continue;
    }
    try {
      files = collectFiles(resolveInput(path), [".xml"]);
    } catch (e) {
      console.error(`cannot read --results ${path}: ${(e as Error).message}`);
      process.exit(2);
    }
    if (files.length === 0) {
      console.error(`--results contains no JUnit XML: ${path}`);
      process.exit(2);
    }
    for (const f of files) {
      // .json / .jsonl are read as `go test -json` output; .log / .txt as a log that only carries
      // outcome markers (e.g. a device log — no test cases). A directory scan picks up .xml only
      const text = readFileSync(f, "utf8");
      if (/\.jsonl?$/.test(f)) results.push(...parseGoTestJson(text, layer, f));
      else if (!/\.(log|txt)$/.test(f)) results.push(...parseJUnit(text, layer, f));
      results.push(...parseOutcomeMarkers(text, layer, f));
    }
  }
  return results;
}

function matrixStats(model: Model): { total: number; transitions: number; impossible: number; ignored: number } {
  const nonTerminal = [...model.states.values()].filter((s) => !s.terminal).length;
  const total = nonTerminal * model.events.size;
  let transitions = 0;
  let impossible = 0;
  let ignored = 0;
  for (const list of model.cells.values()) {
    for (const c of list) {
      if (model.states.get(c.from)?.terminal) continue;
      if (c.ignored) ignored++;
      else if (c.impossible) impossible++;
      else transitions++;
    }
  }
  return { total, transitions, impossible, ignored };
}

function coverageStats(model: Model): { covered: number; total: number } {
  const covered = coveredCells(model);
  let total = 0;
  let hit = 0;
  for (const list of model.cells.values()) {
    for (const c of list) {
      if (c.impossible) continue;
      total++;
      if (covered.has(cellKey(c.from, c.on))) hit++;
    }
  }
  return { covered: hit, total };
}

function readOrExit(file: string): string {
  try {
    return readFileSync(resolveInput(file), "utf8");
  } catch (e) {
    console.error(`cannot read ${file}: ${(e as Error).message}`);
    process.exit(2);
  }
}

/** The work items of the routing file a plan names, read relative to the plan; undefined when it names none */
function loadPlanRouting(planFile: string, doc: PlanDoc): RoutingWork[] | undefined {
  if (!doc.routing) return undefined;
  const path = resolve(dirname(resolveInput(planFile)), doc.routing);
  try {
    return routingWorkOf(parseYaml(readFileSync(path, "utf8")));
  } catch (e) {
    console.error(`cannot read the routing file of ${planFile}: ${(e as Error).message.split("\n")[0]}`);
    process.exit(2);
  }
}

/** --prd: the frame and its IRs are checked together; --render prints the PRD instead of the findings */
function runPrd(args: Args, framePath: string): void {
  const printFindings = (findings: Finding[]) => {
    for (const f of findings) console.log(`${f.level === "error" ? "ERROR" : "WARN "} [${f.check}] ${f.message}`);
  };
  const { frame, findings: frameParse } = parsePrd(readOrExit(framePath));
  if (!frame) {
    printFindings(frameParse);
    process.exit(args.render ? 2 : 1);
  }
  const dir = dirname(resolveInput(framePath));
  const linked: LinkedUseCase[] = [];
  const irParse: Finding[] = [];
  for (const file of frame.usecases) {
    const { model, findings } = parseIR(readOrExit(resolve(dir, file)));
    irParse.push(...findings.map((f) => ({ ...f, message: `${file}: ${f.message}` })));
    if (model) linked.push({ file, model });
  }
  if (irParse.some((f) => f.level === "error")) {
    // an IR that does not parse cannot be rendered or cross-checked
    printFindings(irParse);
    process.exit(args.render ? 2 : 1);
  }
  const profile = mergeProfile(args.profile ? parseYaml(readOrExit(args.profile)) : undefined);
  // the design docs that are local files are read for their open points; a link to a page is not
  const designDocs: LinkedDesignDoc[] = [];
  const unreadable: Finding[] = [];
  for (const d of frame.design_docs ?? []) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(d.spec)) continue;
    const file = [resolve(dir, d.spec), resolveInput(d.spec)].find((f) => existsSync(f));
    // a local design doc that is gone (deleted, renamed) would otherwise skip its open point checks silently
    if (!file) {
      unreadable.push({ level: "error", check: "prd-design-docs", message: `design_docs: ${d.spec} is a local path but no file is there. Fix the path, or link the published doc` });
      continue;
    }
    designDocs.push({ spec: d.spec, doc: parseDesignDoc(readFileSync(file, "utf8")) });
  }
  const prdFindings = [...unreadable, ...checkPrd(frame, linked.map((l) => l.model), designDocs), ...checkProfile(frame, profile)];
  // an approved PRD stands on approved IRs: each linked IR passes the approval check (docs/approval.md)
  if (frame.status === "approved") {
    for (const l of linked) prdFindings.push(...checkApproved(l.model, resolve(dir, l.file)).map((f) => ({ ...f, message: `${l.file}: ${f.message}` })));
  }
  // --approved: a frame committed as approved has to say so
  if (args.approved && frame.status !== "approved") {
    prdFindings.push({ level: "error", check: "prd-approval", message: `${frame.prd}: status is ${frame.status}; a frame checked with --approved must be approved` });
  }
  if (args.render) {
    process.stdout.write(renderPrd(frame, linked, prdFindings, profile));
    return;
  }
  // the rendered PRD is never edited by hand: it is what a fresh render prints (docs/prd.md, step 7)
  if (args.rendered) {
    const fresh = renderPrd(frame, linked, prdFindings, profile).split("\n");
    const kept = readOrExit(args.rendered).split("\n");
    const at = fresh.findIndex((line, i) => line !== kept[i]);
    const line = at === -1 && kept.length !== fresh.length ? Math.min(kept.length, fresh.length) : at;
    if (line !== -1) {
      prdFindings.push({
        level: "error",
        check: "prd-rendered",
        message: `${args.rendered} differs from a fresh render at line ${line + 1}. Render it again from the frame and the IRs instead of editing it`,
      });
    }
  }
  const all = [
    ...prdFindings,
    ...linked.flatMap((l) => runChecks(l.model).map((f) => ({ ...f, message: `${l.model.ir.usecase}: ${f.message}` }))),
  ];
  // an approved PRD has no open questions left
  if (frame.status === "approved") {
    for (const f of all.filter((x) => x.level === "warn")) f.level = "error";
  }
  printFindings(all);
  const errors = all.filter((f) => f.level === "error").length;
  const warns = all.length - errors;
  console.log(`${frame.prd}: ${errors} error(s), ${warns} warn(s) across ${linked.length} usecase(s)`);
  if (errors > 0 || (args.strict && warns > 0)) process.exit(1);
}

/** --design: the design doc is checked against the IRs passed with it */
function runDesign(args: Args, docPath: string): void {
  const irParse: Finding[] = [];
  const models: Model[] = [];
  for (const file of args.files) {
    const { model, findings } = parseIR(readOrExit(file));
    irParse.push(...findings.filter((f) => f.level === "error").map((f) => ({ ...f, message: `${file}: ${f.message}` })));
    if (model) models.push(model);
  }
  const findings = irParse.length > 0 ? irParse : checkDesign(parseDesignDoc(readOrExit(docPath)), models);
  const errors = findings.filter((f) => f.level === "error").length;
  const warns = findings.length - errors;
  if (args.json) {
    console.log(JSON.stringify([{ file: docPath, ok: errors === 0, findings }], null, 2));
  } else {
    for (const f of findings) console.log(`${f.level === "error" ? "ERROR" : "WARN "} [${f.check}] ${f.message}`);
    console.log(`${docPath}: ${errors} error(s), ${warns} warn(s) against ${models.length} usecase(s)`);
  }
  if (irParse.length > 0) process.exit(2);
  if (errors > 0 || (args.strict && warns > 0)) process.exit(1);
}

/** --concerns: each review report's concerns table is checked on its own */
function runConcerns(files: string[], json: boolean): void {
  const results = files.map((file) => {
    const findings = checkReportConcerns(readOrExit(file));
    return { file, ok: findings.length === 0, findings };
  });
  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      for (const f of r.findings) console.log(`ERROR [${f.check}] ${r.file}: ${f.message}`);
      console.log(`${r.file}: ${r.findings.length} error(s)`);
    }
  }
  if (results.some((r) => !r.ok)) process.exit(1);
}

/** --routing: each routing file is checked on its own (docs/routing.md) */
function runRouting(files: string[], json: boolean): void {
  let failed = false;
  const results: { file: string; ok: boolean; findings: Finding[] }[] = [];
  for (const file of files) {
    let findings: Finding[];
    try {
      findings = checkRouting(parseYaml(readOrExit(file)));
    } catch (e) {
      findings = [{ level: "error", check: "routing-shape", message: `not YAML: ${(e as Error).message.split("\n")[0]}` }];
    }
    if (findings.length > 0) failed = true;
    results.push({ file, ok: findings.length === 0, findings });
  }
  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      console.log(`\n=== ${r.file} ===`);
      for (const f of r.findings) console.log(`  ERROR [${f.check}] ${f.message}`);
      console.log(r.ok ? "  ✓ all checks passed" : `  → ERROR ${r.findings.length}`);
    }
  }
  if (failed) process.exit(1);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.config) {
    // a TypeScript module whose default export is the EsddConfig (Node runs it directly)
    try {
      const mod = (await import(pathToFileURL(resolveInput(args.config)).href)) as { default?: EsddConfig };
      configure(mod.default ?? {});
    } catch (e) {
      console.error(`cannot load --config ${args.config}: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  if (args.prd) {
    runPrd(args, args.prd);
    return;
  }
  if (args.design) {
    if (args.files.length === 0) {
      console.error("--design takes the IRs the design doc folds into: --design <doc.md> <ir.yaml> [<ir.yaml> ...]");
      process.exit(2);
    }
    runDesign(args, args.design);
    return;
  }
  if (args.concerns.length > 0) {
    runConcerns(args.concerns, args.json);
    return;
  }
  if (args.routing.length > 0) {
    runRouting(args.routing, args.json);
    return;
  }
  if (args.files.length === 0 && args.bindings.length === 0 && args.steps.length === 0) {
    console.error(
      "usage: node src/cli.ts <ir.yaml> [--definitions <path>] [--bindings <path>] [--steps <path>] [--suggest-paths] [--json] [--strict] [--approved [--frozen <draft.yaml> ...]] [--digest [--profile <path>]] [--answers <ledger.yaml>] [--questions [--profile <path>]] [--prd <frame> [--profile <path>] [--render | --rendered <prd.md>]] [--design <doc.md> <ir.yaml> ...] [--concerns <review.md> ...] [--routing <routing.yaml> ...] [--plan <plan.yaml> [--checklist]] [--results <layer>=<path> ...] [--trace <path>] [--scenarios <dir>] [--tags <test file> ...] [--tag-map <map.tsv> ...] [--config <config.ts>]",
    );
    process.exit(2);
  }

  if (args.answers) {
    // folds answers into the IR files in place, no checks (run them again after)
    const { ledger, errors } = parseLedger(readOrExit(args.answers));
    if (!ledger) {
      for (const e of errors) console.error(e);
      process.exit(2);
    }
    const unmatched = new Set(ledger.answers.map((a) => a.id));
    for (const file of args.files) {
      const path = resolveInput(file);
      let source: string;
      try {
        source = readFileSync(path, "utf8");
      } catch (e) {
        console.error(`cannot read: ${file}: ${(e as Error).message}`);
        process.exit(2);
      }
      const result = applyAnswers(source, ledger);
      for (const a of result.applied) unmatched.delete(a.id);
      if (result.source !== source) writeFileSync(path, result.source);
      for (const line of describeApplied(file, result)) console.log(line);
    }
    if (unmatched.size > 0) {
      console.error(`no IR carries a marker for: ${[...unmatched].join(", ")} (an answered id that is not in these IRs, or a marker already replaced)`);
      process.exit(1);
    }
    console.log("run the checks again: an answer that adds a state or an event brings undeclared cells with it");
    return;
  }

  if (args.digest) {
    // no checks here (run them separately before asking for approval); an unparsable IR is invalid input
    const profile = mergeProfile(args.profile ? parseYaml(readOrExit(args.profile)) : undefined);
    const pages: string[] = [];
    for (const file of args.files) {
      let source: string;
      try {
        source = readFileSync(resolveInput(file), "utf8");
      } catch (e) {
        console.error(`cannot read: ${file}: ${(e as Error).message}`);
        process.exit(2);
      }
      const { model, findings } = parseIR(source);
      if (!model) {
        console.error(`cannot render a digest (the IR does not parse): ${file}: ${findings.map((f) => f.message).join(" / ")}`);
        process.exit(2);
      }
      pages.push(renderDigest(model, profile.digest));
    }
    process.stdout.write(pages.join("\n---\n\n"));
    return;
  }

  if (args.questions) {
    // the question list of IRs reviewed without a frame; an unparsable IR is invalid input
    const models: Model[] = [];
    for (const file of args.files) {
      let source: string;
      try {
        source = readFileSync(resolveInput(file), "utf8");
      } catch (e) {
        console.error(`cannot read: ${file}: ${(e as Error).message}`);
        process.exit(2);
      }
      const { model, findings } = parseIR(source);
      if (!model) {
        console.error(`cannot list questions (the IR does not parse): ${file}: ${findings.map((f) => f.message).join(" / ")}`);
        process.exit(2);
      }
      models.push(model);
    }
    process.stdout.write(renderQuestions(models, mergeProfile(args.profile ? parseYaml(readOrExit(args.profile)) : undefined)));
    return;
  }

  if (args.checklist) {
    // the checklist is rendered only from inputs that pass their checks: a malformed trace.yaml or a plan with
    // errors stops here (exit 1) instead of rendering a checklist that silently drops a declaration.
    // With no plan, the method's routing alone is rendered
    const byUsecase = new Map<string, Model>();
    for (const file of args.files) {
      const { model, findings } = parseIR(readOrExit(file));
      if (!model) {
        console.error(`cannot render a checklist (the IR does not parse): ${file}: ${findings.map((f) => f.message).join(" / ")}`);
        process.exit(2);
      }
      byUsecase.set(model.ir.usecase, model);
    }
    const untestedOf = new Map<string, Record<string, string> | undefined>();
    const refused: string[] = [];
    for (const file of args.traces) {
      const { doc, findings } = parseTrace(readOrExit(file));
      for (const f of findings.filter((f) => f.level === "error")) refused.push(`${file}: [${f.check}] ${f.message}`);
      if (doc) untestedOf.set(doc.trace, doc.untested);
    }
    const pages: string[] = [];
    if (args.plans.length === 0) {
      for (const model of byUsecase.values()) pages.push(renderChecklist(model, undefined, { untested: untestedOf.get(model.ir.usecase) }));
    }
    for (const file of args.plans) {
      const { doc, findings } = parsePlan(readOrExit(file));
      const model = doc ? byUsecase.get(doc.plan) : undefined;
      if (!doc || !model) {
        console.error(`cannot render a checklist: ${file}: ${doc ? `the IR of ${doc.plan} is not among the inputs` : findings.map((f) => f.message).join(" / ")}`);
        process.exit(2);
      }
      const ctx = { untested: untestedOf.get(doc.plan), routingWork: loadPlanRouting(file, doc) };
      const unknown = unknownCaseNodes(model, doc, ctx);
      if (unknown.length > 0) {
        console.error(`cannot render a checklist: ${file}: the plan's cases name ${unknown.join(", ")}, which the IR does not have (run --plan without --checklist for the checks)`);
        process.exit(2);
      }
      const errors = runPlanChecks(doc, model, ctx).filter((f) => f.level === "error");
      for (const f of errors) refused.push(`${file}: [${f.check}] ${f.message}`);
      if (errors.length === 0) pages.push(renderChecklist(model, doc, ctx));
    }
    if (refused.length > 0) {
      console.error("cannot render a checklist: fix these first (--plan without --checklist reports them all)");
      for (const line of refused) console.error(`  ERROR ${line}`);
      process.exit(1);
    }
    process.stdout.write(pages.join("\n---\n\n"));
    return;
  }

  if (((args.traces.length > 0 && args.plans.length === 0) || args.scenarios) && args.results.length === 0) {
    console.error("--trace / --scenarios must be passed together with --results (the JUnit XML of the tests that ran), or --trace with --plan");
    process.exit(2);
  }
  const testResults = args.results.length > 0 ? loadResults(args.results) : undefined;
  const testSources: TestSource[] = args.tags.map((path) => ({ path, text: readOrExit(path) }));
  const tagMapFindings: Finding[] = [];
  const tagMapUsecases = new Map<string, string>();
  for (const map of args.tagMaps) {
    const { rows, findings } = parseTagMap(map, readOrExit(map));
    tagMapFindings.push(...findings);
    const checked = checkTagMap(rows, (f) => {
      try {
        return readFileSync(resolveInput(f), "utf8");
      } catch {
        return undefined;
      }
    });
    tagMapFindings.push(...checked.findings);
    testSources.push(...checked.sources);
    for (const row of rows) {
      const usecase = row.tag.slice(0, row.tag.indexOf("__"));
      if (!tagMapUsecases.has(usecase)) tagMapUsecases.set(usecase, `${row.map}:${row.line}`);
    }
  }
  const scenarioControls = args.scenarios ? loadScenarioControls(args.scenarios) : undefined;
  const traceDocs = new Map<string, TraceDoc>();
  const traceFindings: Finding[] = [...tagMapFindings];
  for (const file of args.traces) {
    let source: string;
    try {
      source = readFileSync(resolveInput(file), "utf8");
    } catch (e) {
      console.error(`cannot read ${file}: ${(e as Error).message}`);
      process.exit(2);
    }
    const { doc, findings } = parseTrace(source);
    traceFindings.push(...findings.map((f) => ({ ...f, message: `${file}: ${f.message}` })));
    if (doc) traceDocs.set(doc.trace, doc);
  }

  let observationNames: Set<string> | undefined;
  if (args.definitions) {
    try {
      observationNames = loadObservationNames(resolveInput(args.definitions));
    } catch (e) {
      console.error(`cannot load definitions: ${(e as Error).message}`);
      process.exit(2);
    }
  }

  // test plans by usecase: the trace and tag coverage follow their decisions (docs/test-plan.md "Traceability")
  const plansByUsecase = new Map<string, { file: string; doc: PlanDoc }>();
  for (const file of args.plans) {
    const { doc } = parsePlan(readOrExit(file));
    if (doc) plansByUsecase.set(doc.plan, { file, doc });
  }
  const tracePlanFor = (model: Model) => {
    const p = plansByUsecase.get(model.ir.usecase);
    if (!p) return undefined;
    return tracePlan(model, p.doc, { untested: traceDocs.get(model.ir.usecase)?.untested, routingWork: loadPlanRouting(p.file, p.doc) });
  };

  let hasError = false;
  let hasWarn = false;
  const jsonOut: Record<string, unknown>[] = [];
  // Index parsed IRs by usecase id for the --bindings cross-check
  const models = new Map<string, Model>();
  // --frozen drafts by usecase id, compared with the approved IR of the same usecase
  const frozenByUsecase = new Map<string, { file: string; raw: unknown }>();
  for (const file of args.frozen) {
    const raw: unknown = parseYaml(readOrExit(file));
    const usecase = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["usecase"] : undefined;
    if (typeof usecase !== "string") {
      console.error(`--frozen ${file} has no usecase id`);
      process.exit(2);
    }
    frozenByUsecase.set(usecase, { file, raw });
  }

  for (const file of args.files) {
    let source: string;
    try {
      source = readFileSync(resolveInput(file), "utf8");
    } catch (e) {
      console.error(`cannot read ${file}: ${(e as Error).message}`);
      process.exit(2);
    }
    const { model, findings: parseFindings } = parseIR(source);
    let findings: Finding[] = [...parseFindings];
    let suggestions: string[][] = [];
    let traceRows: TraceRow[] | undefined;
    let tracePairs: PairCoverage | undefined;
    let tagRows: TagCoverageRow[] | undefined;
    if (model) {
      findings.push(...runChecks(model, { observationNames }));
      if (args.suggest) suggestions = suggestPaths(model);
      models.set(model.ir.usecase, model);
      if (testResults) {
        const trace = runTrace(model, testResults, traceDocs.get(model.ir.usecase), scenarioControls, tracePlanFor(model));
        findings.push(...trace.findings);
        traceRows = trace.rows;
        tracePairs = trace.pairs;
      }
      if (testSources.length > 0) {
        const tags = checkTagCoverage(model, testSources, tracePlanFor(model));
        findings.push(...tags.findings);
        tagRows = tags.rows;
      }
      if (testResults || testSources.length > 0) findings.push(...checkTestsFromApproved(model));
      if (args.approved) {
        findings = escalatePending(findings);
        findings.push(...checkApproved(model, file));
        if (args.frozen.length > 0) {
          const frozen = frozenByUsecase.get(model.ir.usecase);
          if (frozen) {
            findings.push(...checkBinding(parseYaml(source), frozen.raw, frozen.file));
          } else {
            findings.push({ level: "error", check: "approval-binding", message: `no --frozen draft names ${model.ir.usecase}` });
          }
        }
      }
    }

    const errors = findings.filter((f) => f.level === "error");
    const warns = findings.filter((f) => f.level === "warn");
    if (errors.length > 0) hasError = true;
    if (warns.length > 0) hasWarn = true;

    if (args.json) {
      jsonOut.push({
        file,
        ok: errors.length === 0,
        findings,
        suggestions: suggestions.length > 0 ? suggestions : undefined,
        scope: model ? checkScope(model) : undefined,
        trace: traceRows,
        tags: tagRows,
      });
      continue;
    }

    console.log(`\n=== ${file} ===`);
    if (model?.hasStateMachine) {
      const m = matrixStats(model);
      const cov = coverageStats(model);
      console.log(
        `state machine: states=${model.states.size} events=${model.events.size} ` +
          `cells ${m.transitions + m.impossible + m.ignored}/${m.total} declared ` +
          `(transitions ${m.transitions} / impossible ${m.impossible}` +
          (m.ignored > 0 ? ` / ignored ${m.ignored}` : "") +
          ")",
      );
      console.log(`transition coverage: ${cov.covered}/${cov.total} exercised by scenarios`);
    }
    if (model && (model.ir.inputs?.length ?? 0) > 0) {
      const conds = inputConditions(model);
      let totalCells = 0;
      let naCells = 0;
      for (const inp of model.ir.inputs!) {
        const c = conds.get(inp.id) ?? [];
        totalCells += c.length;
        naCells += Object.keys(inp.na ?? {}).filter((k) => c.includes(k)).length;
      }
      console.log(
        `inputs: ${model.ir.inputs!.length} inputs, ${totalCells} cells (${naCells} declared na)`,
      );
    }
    for (const f of errors) console.log(`  ERROR [${f.check}] ${f.message}`);
    for (const f of warns) console.log(`  WARN  [${f.check}] ${f.message}`);
    if (errors.length === 0 && warns.length === 0) {
      console.log("  ✓ all checks passed");
    } else {
      console.log(`  → ERROR ${errors.length} / WARN ${warns.length}`);
    }
    if (model) {
      const scope = checkScope(model);
      console.log(`  checked: ${scope.checked.join("; ")}`);
      console.log(`  not checked: ${scope.not_checked.join("; ")}`);
    }
    if (suggestions.length > 0) {
      console.log("  suggested paths for uncovered transitions:");
      suggestions.forEach((p, i) => console.log(`    path ${i + 1}: [${p.join(", ")}]`));
    }
    if (tagRows) {
      console.log(`\n${tagCoverageSummary(tagRows)}`);
      for (const r of tagRows) {
        console.log(`  ${r.status.padEnd(7)} ${r.id}${r.files.length > 0 ? `  ${r.files.join(", ")}` : ""}`);
      }
    }
    if (traceRows) {
      console.log(`\n${traceSummary(traceRows)}`);
      if (tracePairs && tracePairs.all.length > 0) console.log(pairSummary(tracePairs));
      console.log("");
      console.log(formatTraceTable(traceRows));
    }
  }

  // A tag map row whose usecase is not among the inputs would count for nothing, so fail it
  for (const [usecase, at] of tagMapUsecases) {
    if (!models.has(usecase)) {
      traceFindings.push({
        level: "error",
        check: "tag-map",
        message: `${at}: names ${usecase}, but no IR passed has that usecase`,
      });
    }
  }

  // A trace.yaml whose target IR is not among the inputs would pass without being cross-checked, so fail it
  for (const id of traceDocs.keys()) {
    if (!models.has(id)) {
      traceFindings.push({
        level: "error",
        check: "trace-usecase",
        message: `the IR of the trace target usecase ${id} is not among the inputs`,
      });
    }
  }
  if (traceFindings.length > 0) {
    hasError ||= traceFindings.some((f) => f.level === "error");
    hasWarn ||= traceFindings.some((f) => f.level === "warn");
    if (args.json) {
      jsonOut.push({
        file: "(trace)",
        ok: !traceFindings.some((f) => f.level === "error"),
        findings: traceFindings,
      });
    } else {
      console.log("\n=== trace ===");
      for (const f of traceFindings) {
        console.log(`  ${f.level === "error" ? "ERROR" : "WARN "} [${f.check}] ${f.message}`);
      }
    }
  }

  for (const file of args.bindings) {
    let source: string;
    try {
      source = readFileSync(resolveInput(file), "utf8");
    } catch (e) {
      console.error(`cannot read ${file}: ${(e as Error).message}`);
      process.exit(2);
    }
    const { doc, findings: parseFindings } = parseBindings(source);
    const findings: Finding[] = [...parseFindings];
    let matched: string | undefined;
    if (doc) {
      const model = models.get(doc.bindings);
      if (model) {
        matched = doc.bindings;
      } else if (args.files.length > 0) {
        findings.push({
          level: "error",
          check: "bindings-usecase",
          message: `the IR of the target usecase ${doc.bindings} is not among the inputs (pass the corresponding IR alongside)`,
        });
      }
      findings.push(...runBindingsChecks(doc, { model }));
    }

    const errors = findings.filter((f) => f.level === "error");
    const warns = findings.filter((f) => f.level === "warn");
    if (errors.length > 0) hasError = true;
    if (warns.length > 0) hasWarn = true;

    if (args.json) {
      jsonOut.push({ file, ok: errors.length === 0, findings });
      continue;
    }

    console.log(`\n=== ${file} (bindings) ===`);
    if (doc) {
      const stats = [
        `elements ${Object.keys(doc.elements).length}`,
        doc.events ? `events ${Object.keys(doc.events).length}` : undefined,
        doc.literals ? `literals ${Object.keys(doc.literals).length}` : undefined,
        matched ? `IR cross-check: ${matched}` : "IR cross-check: none",
      ].filter((s) => s !== undefined);
      console.log(`bindings: ${stats.join(" / ")}`);
    }
    for (const f of errors) console.log(`  ERROR [${f.check}] ${f.message}`);
    for (const f of warns) console.log(`  WARN  [${f.check}] ${f.message}`);
    if (errors.length === 0 && warns.length === 0) {
      console.log("  ✓ all checks passed");
    } else {
      console.log(`  → ERROR ${errors.length} / WARN ${warns.length}`);
    }
  }

  for (const file of args.steps) {
    let source: string;
    try {
      source = readFileSync(resolveInput(file), "utf8");
    } catch (e) {
      console.error(`cannot read ${file}: ${(e as Error).message}`);
      process.exit(2);
    }
    const { doc, findings: parseFindings } = parseSteps(source);
    const findings: Finding[] = [...parseFindings];
    const model = doc ? models.get(doc.steps) : undefined;
    if (doc) {
      if (!model && args.files.length > 0) {
        findings.push({
          level: "error",
          check: "steps-usecase",
          message: `the IR of the target usecase ${doc.steps} is not among the inputs (pass the corresponding IR alongside)`,
        });
      }
      findings.push(...runStepsChecks(doc, { model }));
    }

    const errors = findings.filter((f) => f.level === "error");
    const warns = findings.filter((f) => f.level === "warn");
    if (errors.length > 0) hasError = true;
    if (warns.length > 0) hasWarn = true;

    if (args.json) {
      jsonOut.push({ file, ok: errors.length === 0, findings });
      continue;
    }

    console.log(`\n=== ${file} (steps) ===`);
    if (doc) {
      const counts = (["states", "givens", "events", "outcomes", "rules"] as const)
        .map((k) => `${k} ${Object.keys(doc[k] ?? {}).length}`)
        .join(" / ");
      console.log(`steps: ${counts} / IR cross-check: ${model ? doc.steps : "none"}`);
    }
    for (const f of errors) console.log(`  ERROR [${f.check}] ${f.message}`);
    for (const f of warns) console.log(`  WARN  [${f.check}] ${f.message}`);
    if (errors.length === 0 && warns.length === 0) {
      console.log("  ✓ all checks passed");
    } else {
      console.log(`  → ERROR ${errors.length} / WARN ${warns.length}`);
    }
  }

  for (const file of args.plans) {
    const { doc, findings: parseFindings } = parsePlan(readOrExit(file));
    const findings: Finding[] = [...parseFindings];
    const model = doc ? models.get(doc.plan) : undefined;
    if (doc) {
      if (model) {
        const untested = traceDocs.get(doc.plan)?.untested;
        findings.push(...runPlanChecks(doc, model, { untested, routingWork: loadPlanRouting(file, doc) }));
      }
      else {
        findings.push({
          level: "error",
          check: "plan-usecase",
          message: `the IR of the target usecase ${doc.plan} is not among the inputs (pass the corresponding IR alongside)`,
        });
      }
    }

    const errors = findings.filter((f) => f.level === "error");
    const warns = findings.filter((f) => f.level === "warn");
    if (errors.length > 0) hasError = true;
    if (warns.length > 0) hasWarn = true;

    if (args.json) {
      jsonOut.push({ file, ok: errors.length === 0, findings });
      continue;
    }

    console.log(`\n=== ${file} (test plan) ===`);
    if (doc) {
      const byLayer = new Map<string, number>();
      for (const c of model ? resolveCases(model, doc, { untested: traceDocs.get(doc.plan)?.untested }) : []) {
        byLayer.set(c.layer, (byLayer.get(c.layer) ?? 0) + 1);
      }
      const layers = [...byLayer].map(([l, n]) => `${l} ${n}`).join(" / ");
      console.log(
        `plan: ${doc.cases?.length ?? 0} decision(s), ${doc.impact?.length ?? 0} impact entr(ies) / resolved cases: ${layers || "none"} / IR cross-check: ${model ? doc.plan : "none"}`,
      );
    }
    for (const f of errors) console.log(`  ERROR [${f.check}] ${f.message}`);
    for (const f of warns) console.log(`  WARN  [${f.check}] ${f.message}`);
    if (errors.length === 0 && warns.length === 0) {
      console.log("  ✓ all checks passed");
    } else {
      console.log(`  → ERROR ${errors.length} / WARN ${warns.length}`);
    }
  }

  if (args.json) console.log(JSON.stringify(jsonOut, null, 2));
  process.exit(hasError || (args.strict && hasWarn) ? 1 : 0);
}

await main();
