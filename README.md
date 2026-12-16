# ESDD — Executable Spec-Driven Development

**ESDD turns a product spec into a machine-checkable intermediate representation (UseCase IR), asks the questions the spec forgot to answer, and generates tests — and eventually implementation — from the same single contract.**

A spec written in prose can silently omit half its own decision space. ESDD makes the omissions mechanical: declare the state machine (or the input axes) of a feature, and the checker enforces exhaustiveness — every state × event cell, every input × condition cell, every race between actors, every rule's UI literal — must be either specified, declared impossible (with a reason), or explicitly flagged as an open question. What survives the check is a contract that both tests and implementation can be generated from, so that when they disagree, the disagreement is a detected spec drift rather than a silent bug.

The method decomposes specification verification into **test execution by machines
and approval by humans**: the check results *are* the question list for the spec
owner, and there is exactly **one human approval point** — an IR that passes every
check. Scope: the UI behavior of web and mobile apps (states, transitions, displayed
text, input validation) — not layout or visual design, which belong to the
design-tool and component layers.

---

## Pipeline

```
Spec (PRD, …)
   ↓ transform
UseCase IR ……… single source of behavior (states/events/transitions/races/inputs/scenarios/rules)
   + bindings … locator / literal contract (single source of UI vocabulary)
   ↓ machine checks (this repository's checker)
check results = the question list for the spec owner
   ↓ answers are folded back in; approval once every check passes  ← the single human approval point
approved contract
   ↓ generation (decisions only, recorded in thin target IRs)
test code / implementation code (all quality concentrates in the upstream contract)
```

One IR feeds four test layers (see [docs/generation.md](docs/generation.md)):
`rules` become pure functions + unit tests, race winners and other server-side decisions
become backend tests against a real database, **all** `scenarios` become integration
tests against a fake backend (the main body of coverage), and only scenarios marked
`critical: true` become E2E tests against the real environment — kept small and
independent, as the drift detector between spec and reality.

Design principles:

- **Exhaustiveness is machine-enforced** — the machine knows the universe
  (states×events, inputs×conditions, all rules). Humans write the closure (a stance
  for every cell). The checker verifies the full population
- **No invention** — generated artifacts must not carry behavior, copy, or locators
  that do not derive from the IR / bindings. Decisions absent from the spec are not
  generated; they go on the question list
- **Open questions are carved in, not erased** — unanswered spec questions stay in
  the IR as `TBD` markers. The checker tracks them as warns and forces resolution
  before approval
- **Red is a detector** — when a generated test goes Red against the implementation,
  that is detected drift between spec and implementation. A human adjudicates which
  side is right (tests are never quietly fixed to Green)

## Quick start

Node.js 22.6+ (runs TypeScript directly).

```bash
npm install   # or pnpm install

# states-mode example: state machine exhaustiveness checks + path suggestions for uncovered transitions
npm run check -- examples/order-cancel.usecase.yaml --suggest-paths

# states mode + bindings + step definitions (the inputs examples/order-cancel.generated/ is built from)
npm run check -- examples/order-cancel.usecase.yaml --bindings examples/order-cancel.bindings.yaml \
  --steps examples/order-cancel.steps.yaml

# form mode (no states) + cross-check against bindings (the locator/literal contract)
npm run check -- examples/contact-email.usecase.yaml --bindings examples/contact-email.bindings.yaml

# the approval digest: the IR as Markdown for the approver (no checks); --profile sets its fixed words
npm run check -- examples/order-cancel.usecase.yaml --digest
npm run check -- examples/order-cancel.usecase.yaml --digest --profile examples/prd-profile.yaml

# fold a review round's answers into the IRs (TBD markers and replaced assumptions become the answers), then check again
npm run check -- examples/order-cancel.usecase.yaml --answers answers.yaml

# the open questions of an IR, worded for the spec owner (the PRD's open-questions list without a frame)
npm run check -- examples/order-cancel.usecase.yaml --questions --profile examples/prd-profile.yaml

# a PRD: check the frame (why) together with the IRs it links (what), then render the PRD document
npm run check -- --prd examples/order-cancel.prd.yaml
npm run check -- --prd examples/order-cancel.prd.yaml --profile examples/prd-profile.yaml --render

# a design doc: its behavior table and open points against the IRs it folds into
npm run check -- --design examples/order-cancel.design-authored.md examples/order-cancel.design-authored.usecase.yaml

# a design doc review: the concerns table filled from the doc under review
npm run check -- --concerns examples/order-cancel.design-review.md

# a test plan: the test decisions the method leaves open, then the checklist (method routing + decisions)
npm run check -- examples/order-cancel.usecase.yaml --plan examples/order-cancel.plan.yaml --trace examples/order-cancel.trace.yaml
npm run check -- examples/order-cancel.usecase.yaml --plan examples/order-cancel.plan.yaml --trace examples/order-cancel.trace.yaml --checklist

npm test
```

## What the checker checks

Every check is a plain graph traversal over the declared format; there is no model
checker. The format is designed so the checks are trivial, and each failure message is
phrased as a question for the author and the spec owner. Each run also prints what it
looked at and what it cannot see (`checked:` / `not checked:`, and `scope` in `--json`), so
a clean result is not read as more than it is: it says nothing about the implementation,
other usecases, or orders of more than two events.

**UseCase IR** (`docs/usecase-ir.md`):

| Check | What it enforces |
| --- | --- |
| structure | schema shape, ID formats and required fields; also text split by an ASCII comma in a flow sequence `[...]` / flow mapping `{...}` in scenario given/when/then, transitions/races outcome and rules expected (e.g. `[shows $9,000]` parsed as `shows $9` and `000`: a trailing digit followed by a 3-digit item, an unclosed bracket pair, or a key with no value) |
| exhaustiveness | every non-terminal state × event cell is declared as a transition, `impossible: true` + reason (the event never arrives) or `ignored: true` + reason (it arrives and changes nothing) |
| determinism | no duplicate declarations for the same cell |
| terminals | no transition leaves a terminal state, and at least one terminal state exists |
| reachability / escapability | no state unreachable from the initial state, no state that cannot reach a terminal |
| race obligation | if events of different actors are both possible in a state, a `races` winner declaration is required (one of the two events, or `first` when arrival order decides) |
| path validity / coverage | every scenario `path` is executable, and every transition is exercised by a scenario |
| input axis matrix | every `inputs` field/option × condition cell takes a stance via `covers` or `na` + reason |
| rules | every rule has two cases whose `expected` differ, and an ordering or paging rule (found by its words, or `kind: order`) has cases for both directions (rules whose cases still wait on a `TBD` are skipped) |
| rule kinds | a rule's `kind` is known and comes with its `property` sentence; when races are declared, a rule of kind `never` or `rule_kinds_na.never` + reason is asked for, and a rule with no kind worded as a permission or uniqueness promise is asked for that kind (warns) |
| region | an IR that names an existing `region` lists its states as an input axis (two conditions or more) and has an `existing` ref of kind `state` |
| server | each `server` check names a declared inputs cell, so `inputs` asks for its covers or na |
| outcomes | an outcome, rule case `expected` or scenario `then` with a vague word ("appropriate", "properly", "an error") and no quoted literal, and a transition back to its own state whose outcome says nothing changes, which should be `ignored` (warns) |
| pending | tracks unanswered markers such as `TBD` / `TODO` as warns, one per question: markers with different ids in one place are counted apart, and an input's `na` reasons are read too |

**bindings** (`docs/bindings.md`):

| Check | What it enforces |
| --- | --- |
| schema | each element has exactly one addressing form (role+name / label / testid / text) |
| uniqueness | two elements with the same addressing = a warn forecasting a locator mix-up |
| naming derivation | an event's `called_api` matches the name mechanically derived from operation/kind |
| literal_coverage | **every rule in the IR** has a UI-copy stance (`literal: <key>` / `ui_text: none` / `TBD`) |

**step definitions** (`docs/generation.md#checking-step-definitions`):

| Check | What it enforces |
| --- | --- |
| schema | each phrase maps to exactly one kind of call (a screen method, a fixture, an assertion) or to an `unresolved` reason |
| coverage | **every IR event, given, outcome and rule case** resolves (except the cases of a server-kept rule, which are backend tests), and no definition names something the IR lacks |
| unresolved / given-state | outcomes that cannot be asserted yet and givens that disagree with the path, as warns for the question list |

**test plan** (`docs/test-plan.md`):

| Check | What it enforces |
| --- | --- |
| decisions only | the method's routing is derived from the IR (every scenario at integration, critical ones at E2E, rule cases at unit or backend, races at backend and integration); a plan case must add a decision or a layer the method allows, never restate behavior, and a manual case says why no automated layer can observe it |
| one place per fact | a node that gets no test is declared in trace.yaml's `untested`, and an impacted surface is a routing work item; the plan names them and does not repeat them |
| coverage | a node left with no layer after `omitted_layers` gets a case or an `untested` declaration, a critical scenario keeps E2E or a manual case, and every impact entry has a case |
| traceability | the plan names the IR version it was decided against (`plan-stale`), and with `--results … --plan` every layer it resolved for a node, manual runs included, has a result at that layer (`trace-plan`) |

## Why literal_coverage

When implementation and tests are **co-generated** from the contract (bindings), they
agree constructively — a wrong contract produces a wrong implementation and a wrong
test that agree and pass. So contract review becomes the quality safety net.
literal_coverage turns the "the rule demands UI copy but the contract has none" class
of inconsistency into a machine finding at contract-review time instead of a
discovery after generation.

## What your project provides

The checker verifies the contract; the quality of the code and tests generated from it
depends mostly on what the project has written down and can check by machine. Write these
down before generating, per platform. Their contents are your project's own; ESDD only needs
them to exist:

- **Guidelines**: coding guidelines for product code, and a **testing guideline** for tests
  (which layer a check belongs to, what counts as an oracle, how to wait, how to prove a test
  can fail)
- **Machine checks**: a formatter, a linter (house rules encoded as custom rules where
  possible), a type checker and unit tests, plus lint rules aimed at test code
- **A self-review procedure** for product code and one for test code
- **A pattern registry with real examples**: the recurring building blocks of the codebase
  and its tests, each with an existing file that shows it, and the commands that run the checks

A platform missing one of these gets its generated code and tests reported as lower
confidence. See [docs/generation.md](docs/generation.md#what-a-project-provides).

## Documentation

- [docs/pipeline.md](docs/pipeline.md) — the pipeline: the single approval point, the
  two phases (drift detection vs co-generation), input modes, running review rounds (writing the
  questions, collecting the answers, severity, accept-by-default assumptions, the scope of a
  proposal), diff-editability, and target IRs
- [docs/usecase-ir.md](docs/usecase-ir.md) — the UseCase IR format and its authoring modes
- [docs/prd.md](docs/prd.md) — writing the PRD itself from the IRs: the PRD frame (problem, users,
  goals with metrics, non-goals), its checks, the rendered PRD (EARS-style requirements, acceptance
  criteria, open questions from the checker), per-company profiles, and the authoring loop
- [docs/pdd.md](docs/pdd.md) — design docs: what in a design doc is spec, how API/DB constraints map
  to IR rules, inputs and cases, comments and open threads as questions, disagreements (with the PRD,
  within the doc, with the implementation), and design-doc versions in approval freshness; plus
  writing a design doc whose constraints carry their observable consequences; `--design` checks the
  behavior table and the open points of a written one
- [docs/bindings.md](docs/bindings.md) — the bindings (locator/literal contract) format
- [docs/generation.md](docs/generation.md) — generation-side rules: test layers (incl. mobile), the
  IR-to-code conversion for tests and product code (step definitions and scenario files), test data
  and side effects, tests ahead of the implementation, acceptance-first,
  semantic drivers, the graph walk, pattern registries and decision records, bug tickets, no
  false greens, visual evidence, and handling Red.
  [examples/order-cancel.generated/](examples/order-cancel.generated/) is a worked example, produced from
  the IR, its bindings, its step definitions and a pattern registry by the example generator in [examples/generator/](examples/generator/)
- [docs/routing.md](docs/routing.md) — routing: which platforms (server, generated client code, each
  client) a change has work on, in what order and on what evidence, before anything is generated;
  `--routing` checks the routing file
- [docs/test-plan.md](docs/test-plan.md) — the test plan: only the test decisions the method leaves
  open (priority, environment, manual cases, left-out layers, impact); `--plan` checks it and
  `--checklist` renders the method's routing with those decisions, manual steps rendered from the IR
- [docs/runs.md](docs/runs.md) — operating generation runs: which steps wait for which, what runs
  locally and what in CI, and measuring the generator (marking generated changes, blind trials,
  a regression set)
- [docs/checks.md](docs/checks.md) — the check register: every check the checker reports, and the reason it exists
- [docs/approval.md](docs/approval.md) — approved IRs: the approval record, `--approved`, what the
  approver reads (`--digest` and the diff from the last approval), binding the approval to one exact IR,
  sending an approval back, partial approval, and order-preserving updates
- [docs/trace.md](docs/trace.md) — the behavior trace: cross-checks that every IR node
  is confirmed by a test that actually ran (`--results`), with negative-control records; and tag
  coverage (`--tags`, or `--tag-map` when the IR is not committed), which checks from the test
  sources alone that every scenario and rule case is named by a test, before anything runs

## Skills

[skills/](skills/) holds agent skills that run the method: [prd-review](skills/prd-review/SKILL.md),
[pdd-review](skills/pdd-review/SKILL.md), [prd-author](skills/prd-author/SKILL.md),
[pdd-author](skills/pdd-author/SKILL.md), [test-plan](skills/test-plan/SKILL.md) and [checklist](skills/checklist/SKILL.md). They are thin; the method stays in `docs/`.
[skills/README.md](skills/README.md) says how they call each other.

## Single-file build

To run the checker where `npm install` is not an option (a locked-down machine, a tool that
bundles its own copy), build it into one file:

```bash
npm run bundle   # writes dist/esdd-check.mjs
node dist/esdd-check.mjs examples/order-cancel.usecase.yaml --suggest-paths
```

The file carries the YAML parser and needs only Node 18 or later. `--config` still loads a
TypeScript module at run time, so it keeps the Node 22.6+ requirement.

## Configuration

A project narrows or extends the checker without forking it: pass a TypeScript module with
`--config <file>` whose default export is an `EsddConfig` (`src/config.ts`). Every field is optional.

| Field | What it does |
| --- | --- |
| `actors` | closes the actor vocabulary; an event with another actor is a structure error |
| `inputConditions` | the default condition sets per input kind (`field` / `option`), in the team's words |
| `pendingMarkers` | more markers that count as unanswered, besides `TBD` / `TODO` / `FIXME` / `UNRESOLVED` |
| `outcomeWords` | more `vague` words and `unchanged` words for the `outcomes` check, in the team's language |
| `ruleKindWords` | more words that mark a rule as a `permission` or `unique` promise, in the team's language ([docs/usecase-ir.md](docs/usecase-ir.md#rule-kinds)) |
| `routing` | platform names of a routing file: all platforms, the server and client ones, the verification one ([docs/routing.md](docs/routing.md#configuration)) |
| `platforms` | bindings platforms besides `web`, by name ([docs/bindings.md](docs/bindings.md#extending-platform-profiles)) |
| `designDocLabels` | the label prefixes that mark a `source.sources` entry as a design doc (default `design doc`), for the PRD check `prd-design-docs` |
| `digest` | the approval digest's fixed words (`DigestLabels` in `src/digest.ts`), for approvers who read another language |

[examples/esdd.config.ts](examples/esdd.config.ts) uses every field. A project that copies `src/` into
its own repository keeps the copy unchanged and puts what is its own in this module, so a later copy
replaces `src/` without a merge.

## Status

v0.2 — includes the IR checker, the bindings checker (web/Playwright profile), the
approved-IR check (`--approved`, including accepted assumptions and the version of every source), declared assumptions
(`ASSUMED(<id>)`), the step definitions check (`--steps`) and the behavior trace (`--results`).
Platform profiles are an extension point (for mobile and the like, each project adds its own
locator vocabulary through the configuration). A production generator is not included —
generation is run per project, following the rules in `docs/generation.md`, together
with that project's vocabulary registries. `examples/generator/` is an example-only
generator for the order-cancel example: it generates the tests and the product code, and
`npm run example:integration` runs the generated integration tests against the generated
product code in Chromium.

## License

MIT
