# Test plan — which layer confirms each node, decided before tests are written

An approved UseCase IR says what the feature does. It does not say which test confirms each
behavior: a scenario could be an integration test, an E2E test, both, or a check a person runs by
hand. That choice is made once, in the **test plan**, and the generators and the trace follow it.
A plan made while generating gets made again by every generator, differently.

The test plan is the [target IR](pipeline.md#target-irs--decisions-only-never-behavior) of the test
layers. Like every target IR, it holds decisions and references, never behavior. `--plan` checks it
against the IR, and `--checklist` renders it for the people who run or review it.

```
approved UseCase IR
   ↓ plan (a decision per node; checked by --plan)
test plan ── --checklist ──→ checklist (manual steps rendered from the IR, a test tag per automated case)
   ↓ generation (docs/generation.md) and manual runs
tests that ran ── --results ──→ behavior trace (docs/trace.md)
```

## What a plan holds, and what it must not

| Holds (decisions) | Never holds (behavior) |
| --- | --- |
| the layer of each case: `unit`, `backend`, `integration`, `e2e`, `manual` | steps, actions, expected results, givens: the checklist renders them from the IR |
| priority, the E2E environment, the integration level of a mobile app | a new expectation the IR lacks: it goes on the question list for the IR instead |
| why a node gets no test (`excluded`), why the project leaves a layer out (`omitted_layers`), why a case is manual | an expected result reworded: change the IR, and every plan follows |
| the surfaces outside the usecase that the change reaches (`impact`), with the evidence for each | something read from the code, stated as a fact in `impact.check`: write it as `impact.question` for the spec owner |

`--plan` rejects the keys that would restate behavior (`name`, `steps`, `action`, `expected`,
`given`, `when`, `then`, `outcome`) and tells the author where the behavior comes from instead.

## Format

```yaml
plan: UC-ORDER-CANCEL-001          # the target usecase
omitted_layers:                    # optional: layer → why the project leaves it out on this client
  backend: "..."
cases:
  - { node: SC-001, layer: integration, priority: high }
  - { node: SC-001, layer: e2e, priority: high, environment: staging }
  - { node: RULE-001, layer: unit }               # a rule id stands for every case of the rule
  - { node: RACE-PLACED-pack-cancel, layer: backend }
  - { node: SC-003, layer: manual, reason: "why no automated layer can make this observation" }
  - { node: SC-004, layer: integration, level: state_machine }   # a mobile app: name the level
  - { node: IMP-001, layer: integration }
excluded:                          # node → why it gets no test
  T-PACKED-pack: "..."
impact:
  - id: IMP-001
    surface: order history         # a surface or feature outside this usecase
    screen: "My account > Orders"  # optional
    basis: spec                    # spec: read from the IR and the spec; code: found in the code
    evidence: "SC-002, SC-003"     # where it was read
    check: "a canceled order is listed with the status Canceled"   # what to look at there
    question: "..."                # optional: what the code shows and the spec does not say
```

A case names a node by its [trace node id](trace.md#nodes--the-universe-is-derived-from-the-ir): the
same id the test name carries as `<usecase>__<node>`. One node may have cases at several layers
(a critical scenario at integration and E2E). [examples/order-cancel.plan.yaml](../examples/order-cancel.plan.yaml)
is a complete plan for the example IR.

## Which nodes a plan routes

Every node the trace will ask about, except the ones a test confirms on the way:

| Node | Routed | Why |
| --- | --- | --- |
| scenario, rule case, race, race outcome, ignored cell | always | each needs a test of its own |
| transition | only when no scenario walks it | a scenario's test confirms the transitions on its path ([trace.md](trace.md#nodes--the-universe-is-derived-from-the-ir)) |
| outcome | never | it is asserted inside the test of its transition or scenario, with a marker |
| input cell | never | it is confirmed through the scenarios and rule cases that cover it |
| impact entry | always | it is the plan's own entry, so nothing else confirms it |

Each routed node gets at least one case or an `excluded` entry with a reason (`plan-coverage`).
A critical scenario cannot be excluded.

## Which layer each node may take

The routing is the method's ([generation.md](generation.md#test-layers--route-each-scenario-to-the-cheapest-layer-that-can-catch-it)),
not a per-project choice, so `--plan` enforces it (`plan-layer`):

| Node | Layers |
| --- | --- |
| scenario | `integration` for every scenario (or `backend` for a mechanism scenario, [generation.md](generation.md#bug-tickets--mechanism-scenarios)); `e2e` too, and only, when the IR marks it `critical`; `manual` in addition when needed |
| rule case | `unit`; `backend` only, when the rule's kind is server-kept (`never`, `eventually`, `unique`, `permission`) |
| race (who wins) | `unit` or `backend`: E2E cannot produce the timing |
| race outcome (what the losing side sees) | `unit`, `backend` or `integration` |
| transition, ignored cell | `unit`, `backend`, `integration` or `manual` |
| impact entry | any layer |

`level` (`state_machine` or `screenshot`) is written on integration cases only, for a mobile app
whose integration splits into levels ([generation.md](generation.md#integration-on-mobile-apps--name-the-layer)).
`environment` is written on `e2e` and `manual` cases only.

### A layer the project leaves out

A project may leave a layer out on a client it ranks low, and says so in `omitted_layers` with the
reason. Then no case may use that layer. When E2E is left out, each critical scenario gets a manual
case instead: the drift detector against the real system is not dropped silently. When integration
is left out, scenarios are not asked for an integration case. The checklist lists the left-out
layers, so every report says the client has no tests there.

### Manual cases

`manual` is for an observation no automated layer can make: a person judging whether wording reads
clearly, a device or a physical step the test environment does not have. Each manual case carries
`reason` saying which. "No time to automate" is not a reason the plan records: that case is an
automated case that has not been written yet, and the trace reports it as uncovered. A manual case
does not count in the trace; its result is recorded where the project records manual runs.

## The checklist (`--checklist`)

```bash
npm run check -- examples/order-cancel.usecase.yaml --plan examples/order-cancel.plan.yaml --checklist
```

One line per case, grouped by layer, then the excluded nodes and the left-out layers. The
checklist is a view of the plan, never edited by hand: change the plan or the IR and render again.

- **Manual cases carry their steps**, rendered from the IR: the scenario's givens, then each event
  on its path with its actor, the state it leads to and the transition's outcomes. A form-mode
  scenario renders its given / when / then. A race renders the state, the two events, the winner and
  the outcome. Since the steps come from the IR, a manual run checks exactly what the automated
  layers check
- **Automated cases carry their test tag** (`<usecase>__<node>`), the name the generated test must
  carry; `--tags` later checks that a test names it ([trace.md](trace.md#tag-coverage--every-scenario-and-rule-case-named-before-the-first-run---tags))
- **An impact entry** carries its id and `check`, with no tag: it is not an IR node, and the trace
  would reject a tag naming it

## Impact — where else the change shows

The IR describes the feature the spec is about. The same change often shows somewhere else: a list,
a history, a report or another client that displays the records this usecase writes. `impact` lists
those places so the plan routes a check to each.

- `basis: spec`: read from the IR (its surfaces, its actors) and the spec's sections on related
  features. Always collected
- `basis: code`: found by reading the code, where the spec does not mention it (who reads the field
  this usecase writes, which screens show it). `evidence` names the files
- `check` says what to look at, as an observable fact. Something the code does that the spec does
  not say is written as `question` and goes back to the spec owner; it is not added to the IR by the
  plan

## Checks

| check | level | what it reports |
| --- | --- | --- |
| plan-schema | error | malformed plan: unknown keys, keys that restate behavior, unknown layer / priority / level, `reason` / `level` / `environment` on the wrong layer, an impact entry without id, surface, basis, evidence or check |
| plan-usecase | error | the plan names another usecase than the IR, or its IR is not among the inputs |
| plan-node | error | a case or exclusion names a node the IR does not have, an outcome, or an input cell |
| plan-duplicate | error | the same node routed to the same layer twice |
| plan-coverage | error | a routed node or impact entry with no case and no exclusion |
| plan-layer | error | a node on a layer the method does not allow for it, a case on a left-out layer, a scenario without integration, a critical scenario without E2E (or, when E2E is left out, without a manual case), a non-critical scenario at E2E |
| plan-manual | error | a manual case without a reason |
| plan-excluded | error | an exclusion without a reason, of a critical scenario, or of a node that also has a case; a warn for excluding a transition a scenario already walks |
| plan-pending | warn | a pending marker (`TBD`, …) in a reason |

## Limits

`--plan` checks that every node has a decision the method allows. It does not judge the decision:
whether a manual reason is true, whether a priority is right, whether `impact` found every surface
the change reaches. Those stay with the reviewer. Collecting `basis: code` entries needs the
codebase, so a project's planning skill does it with its own search steps.
