# Test plan — the test decisions the method leaves open

An approved UseCase IR says what the feature does, and the method already says which test layer
confirms most of it ([generation.md](generation.md#test-layers--route-each-scenario-to-the-cheapest-layer-that-can-catch-it)):
every scenario at integration, critical scenarios at E2E too, rule cases at unit (backend for a
server-kept rule), each race's winner at backend and the losing side's view at integration. That
routing is derived from the IR; nobody writes it down.

What the method cannot decide is left to the **test plan**: priority, the E2E environment, the
integration level on a mobile app, which observations need a person and why, which layers a project
leaves out, and where else the change shows. The plan is the
[target IR](pipeline.md#target-irs--decisions-only-never-behavior) of the test layers: decisions
and references only, never behavior. `--plan` checks it against the IR, and `--checklist` renders
the method's routing and the plan's decisions together for the people who run or review the tests. The
[test-plan skill](../skills/test-plan/SKILL.md) writes the plan, and the
[checklist skill](../skills/checklist/SKILL.md) renders the checklist, records the manual runs and traces.

```
approved UseCase IR ── the method's routing (derived) ─┐
routing file (docs/routing.md) ── impact ──────────────┤
trace.yaml ── untested ────────────────────────────────┤
test plan (decisions only; --plan checks it) ──────────┴─→ --checklist → manual steps, impact checks, test tags
   ↓ generation (docs/generation.md), and manual runs recorded by a person
test results + manual runs ── --results … --plan ──→ behavior trace: every planned layer has its result
```

Each fact is written once:

| Fact | Lives in |
| --- | --- |
| what the feature does | the UseCase IR |
| which layer the method gives each node | nowhere: derived from the IR |
| a node that gets no test, and why | `untested` in [trace.yaml](trace.md#traceyaml--stances-optional) |
| the other screens and clients the change reaches, with evidence | the [routing file](routing.md)'s work items |
| priority, environment, level, manual cases, left-out layers, what to check on each impacted surface | the test plan |
| the IR version those decisions were made against | the test plan's `ir_version` |
| what a person found when running a manual case or an impact check | the manual run record (`--results manual=`) |

## What a plan holds, and what it must not

| Holds (decisions) | Never holds |
| --- | --- |
| a case that adds a decision to a routed node: priority, environment, mobile integration level | a case that only repeats the method's routing (`plan-redundant` warns) |
| a manual case, with why no automated layer can make the observation | steps, actions, expected results, givens: the checklist renders them from the IR |
| the layers the project leaves out, with why | a node that gets no test: declared once, in trace.yaml's `untested` |
| what to check on each impacted surface | where the impacted surface is and how it was found, when a routing file exists: that is its work item |

`--plan` rejects the keys that would restate behavior (`name`, `steps`, `action`, `expected`,
`given`, `when`, `then`, `outcome`) and `excluded`, and tells the author where each fact lives.

## Format

```yaml
plan: UC-ORDER-CANCEL-001          # the target usecase
ir_version: "v1"                   # the IR's version (source.version, then each source.sources version) the decisions were made against
routing: order-cancel.routing.yaml # optional: the routing file of the same change, relative to the plan
omitted_layers:                    # optional: layer → why the project leaves it out on this client
  backend: "..."
cases:                             # only cases that carry a decision
  - { node: SC-001, layer: e2e, priority: high, environment: staging }
  - { node: SC-003, layer: manual, reason: "why no automated layer can make this observation" }
  - { node: SC-004, layer: integration, level: state_machine }   # a mobile app: name the level
  - { node: IMP-001, layer: integration, priority: medium }
impact:
  - id: IMP-001
    work: W6                       # the routing work item for the surface
    check: "a canceled order is listed with the status Canceled"   # what to look at there
    question: "..."                # optional: what the code shows and the spec does not say
```

A case names a node by its [trace node id](trace.md#nodes--the-universe-is-derived-from-the-ir), the
same id a test carries as `<usecase>__<node>` in its name; a rule id stands for every case of the
rule. A case on a node and layer the method already routes annotates that case; a case on another
layer adds one. [examples/order-cancel.plan.yaml](../examples/order-cancel.plan.yaml) is the plan
for the example IR: four cases and one impact entry, against eleven cases the method derives.

### Tied to one version of the IR

A decision holds for the behavior it was made against: a manual reason written for one version of a
scenario may not fit the next. So the plan records the IR's version as `ir_version`: its
`source.version`, followed by the version of each entry in `source.sources`, joined with ` + `
(`v1 + d3` for a spec at `v1` and one design doc at `d3`; an IR with no sources is just `v1`).
`--plan` fails (`plan-stale`) when any of them changed, a revised design doc as much as a revised
spec: review each case against the IR's diff, then update `ir_version`. The error names the exact
string to record. Nodes the new IR adds need no review, since the method routes them. An IR with no
version at all cannot be tied to, which is a warn.

## The method's routing

The nodes that get a test of their own, and the layer each gets without a plan:

| Node | Layer without a plan | A plan may add |
| --- | --- | --- |
| scenario | `integration`; `e2e` too when the IR marks it `critical` | `manual`; `backend` for a [mechanism scenario](generation.md#bug-tickets--mechanism-scenarios). `e2e` only on a critical scenario |
| rule case | `unit`; `backend` when the rule's kind is server-kept (`never`, `eventually`, `unique`, `permission`) | nothing: the layer follows the rule |
| race (who wins) | `backend` | `unit`. E2E cannot produce the timing |
| race outcome (what the losing side sees) | `integration` | `unit`, `backend` |
| ignored cell, and a transition no scenario walks | `integration` | `unit`, `backend`, `manual` |

A transition a scenario walks is confirmed by that scenario's test, an outcome by a marker in the
test of its transition or scenario, and an input cell through the scenarios and rule cases that
cover it ([trace.md](trace.md#nodes--the-universe-is-derived-from-the-ir)); a case on any of them is
rejected (`plan-node`). `level` (`state_machine` or `screenshot`) goes on integration cases only,
for a mobile app whose integration splits into levels ([generation.md](generation.md#integration-on-mobile-apps--name-the-layer));
`environment` on `e2e` and `manual` cases only.

### A node that gets no test

Declared in trace.yaml's `untested` with the reason, and passed with `--trace`: the plan drops it
from the routing, the checklist lists it under "Not tested", and the trace later reads the same
declaration. A node with both a case and an `untested` declaration is an error, and a critical
scenario cannot be declared untested.

### A layer the project leaves out

A project may leave a layer out on a client it ranks low, and says so in `omitted_layers` with the
reason. The method's cases on that layer drop, and no case may use it. A node left with no layer
needs a case on another layer it allows, or an `untested` declaration (`plan-coverage`). When E2E is
left out, each critical scenario gets a manual case, so the check against the real system is not
dropped silently. The checklist lists the left-out layers, so every report says the client has no
tests there.

### Manual cases

`manual` is for an observation no automated layer can make: a person judging whether wording reads
clearly, a device or a physical step the test environment does not have. Each manual case carries
`reason` saying which. "No time to automate" is not such a reason: that case is an automated case
not written yet, and the trace reports it as uncovered. A manual case is added next to the method's
cases, not in place of them.

### Manual runs

A person who runs a manual case or an impact check records the run, named by the tag the checklist
gives it:

```yaml
manual_runs:
  - tag: UC-ORDER-CANCEL-001__SC-003
    result: pass # pass | fail | blocked
    by: support reviewer
    at: "2026-11-30 staging" # starts with YYYY-MM-DD
    evidence: "screenshot of the fee notice on the canceled order, attached to the release checklist"
```

`--results manual=<file or dir>` reads it as results at the `manual` layer: `pass` is Green, `fail`
Red, `blocked` Skip, and `tag`, `by`, `at` and `evidence` are all required, since a run with no one
and nothing behind it proves nothing. A manual run is evidence a person recorded, not a test whose
oracle can be broken, so it asks for no negative control.
[examples/order-cancel.manual-runs.yaml](../examples/order-cancel.manual-runs.yaml) records the
example's two manual checks.

## Impact — where else the change shows

The IR describes the feature the spec is about. The same change often shows somewhere else: a list,
a history, a report or another client that displays the records this usecase writes. Routing
already finds those places, with evidence, when it looks for every screen that shows the same fact
([routing.md](routing.md#steps), step 3), so the plan does not search again:

- With a routing file, each impact entry names its client work item (`work: W6`) and says what to
  check there. Writing `surface`, `basis` or `evidence` next to `work` is rejected: the work item
  records them once. A work item on a server, code-generation or verification platform is not a
  surface to look at
- A surface the change does not touch, checked for regressions only (a history the flow writes as a
  by-product, the other side of a paired client), has no work item: routing lists only work. Write it
  inline as below, next to the entries that name work
- Without a routing file (a change with no generated client), an entry carries `surface`, optional
  `screen`, `basis` (`spec` when read from the IR and the spec, `code` when found in the code) and
  `evidence`
- `check` says what to look at, as an observable fact. Something the code does that the spec does
  not say is written as `question` and goes back to the spec owner; the plan does not add it to the IR
- Each impact entry needs a case: its layer is a decision the method cannot make
- An impact entry is a trace node when the plan is passed with the results: a test names it as
  `<usecase>__IMP-001`, or a manual run does, and `--tags` with `--plan` asks a test to name every
  impact entry an automated layer checks

## The checklist (`--checklist`)

```bash
npm run check -- examples/order-cancel.usecase.yaml --plan examples/order-cancel.plan.yaml \
  --trace examples/order-cancel.trace.yaml --checklist
npm run check -- examples/order-cancel.usecase.yaml --checklist   # the method's routing alone
```

`--checklist` runs the plan checks first, and renders nothing when the plan or trace.yaml has an
error: a checklist from an invalid plan would send people to check the wrong things. The checklist is
a view, never edited by hand: change the IR, the plan, trace.yaml or the routing
file and render again. It leads with what a person does:

1. **Manual**: each manual case with its reason and its steps, rendered from the IR: the scenario's
   givens, then each event on its path with its actor, the state it leads to and the transition's
   outcomes (a form-mode scenario renders its given / when / then, or each of its `steps` with the results that follow it; a race its state, events, winner
   and outcome). A manual run checks exactly what the automated layers check
2. **Impact**: each impact entry with its tag, its surface, its layer and what to check, and the
   routing work item and requirement it was found from, which leads back to the spec
3. **Automated**: one line per layer, listing the `<usecase>__<node>` tags the tests must carry;
   `--tags` checks them later ([trace.md](trace.md#tag-coverage--every-scenario-and-rule-case-named-before-the-first-run---tags))
4. **Not tested** (from trace.yaml) and **Layers left out**

## Traceability

Every link from the spec to a result is checked, in both directions:

| Link | Checked by |
| --- | --- |
| spec → IR | the IR's `source` versions and the approval record ([approval.md](approval.md)) |
| IR → plan | case node ids resolve in the IR (`plan-node`); `ir_version` equals the IR's version (`plan-stale`) |
| routing → plan | an impact entry names a client work item of the routing file (`plan-impact`); the checklist shows the requirement it comes from |
| plan → tests | `--tags` with `--plan`: every scenario, rule case and automated impact entry is named by a test |
| plan → results | `--results … --plan`: every layer the plan resolved for a node has a result at that layer, a manual run included (`trace-plan`); a Green at another layer does not stand in for it |
| results → spec | a test's tag names a node, the node is in the IR, the IR names its source |

```bash
npm run check -- examples/order-cancel.usecase.yaml --plan examples/order-cancel.plan.yaml \
  --trace examples/order-cancel.trace.yaml \
  --results unit=examples/order-cancel.unit-results.xml \
  --results integration=examples/order-cancel.integration-results.xml \
  --results e2e=examples/order-cancel.e2e-results.xml \
  --results manual=examples/order-cancel.manual-runs.yaml
```

With a plan, the trace table gains a `planned` column (the layers the plan resolved) and a `manual`
column, so a report shows what was decided next to what ran.

## Checks

| check | level | what it reports |
| --- | --- | --- |
| plan-stale | error | `ir_version` missing or different from the IR's version: `source.version` and each `source.sources` version, joined with ` + ` (a warn when the IR has none) |
| plan-schema | error | malformed plan: unknown keys, `excluded`, keys that restate behavior, unknown layer / priority / level, `reason` / `level` / `environment` on the wrong layer, an impact entry without id or check, `work` next to `surface` / `basis` / `evidence`, an inline entry without them |
| plan-usecase | error | the plan names another usecase than the IR, or its IR is not among the inputs |
| plan-node | error | a case names a node the IR does not have, an outcome, an input cell, or a transition a scenario walks |
| plan-duplicate | error | the same node on the same layer twice in the plan; an impact id declared twice |
| plan-layer | error | a case on a layer the method does not allow for its node, on a left-out layer, `e2e` on a non-critical scenario; a critical scenario without a manual case when E2E is left out |
| plan-coverage | error | a node with no layer left after `omitted_layers` and no `untested` declaration; an impact entry with no case |
| plan-untested | error | a node or impact entry with both a case and an `untested` declaration; a critical scenario declared untested |
| plan-impact | error | `work` when the plan names no routing file, a work id the file lacks, or a work item that is not a client surface |
| plan-manual | error | a manual case without a reason |
| plan-redundant | warn | a case that only repeats the method's routing, with no decision on it |
| plan-pending | warn | a pending marker (`TBD`, …) in a reason |
| trace-plan | error | (`--results … --plan`) a layer the plan resolved for a node, or a manual case, with no result at that layer |

## Limits

`--plan` checks that every decision is one the method allows and that nothing is said twice. It
does not judge the decisions: whether a manual reason is true, whether a priority is right, whether
routing found every surface the change reaches. Those stay with the reviewer.
