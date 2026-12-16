# UseCase IR — format

The UseCase IR is the **single source of behavior**, converted from a spec (a PRD or
similar). Everything downstream (test generation, implementation generation, test
planning) reads this IR. Downstream artifacts are forbidden from inventing behavior
that is not in the IR — decisions the spec does not make go on the question list, and
generation happens only after the answers are folded back into the IR.

The checker in `src/` is the source of truth for the checks (this document is the explanation).

## Two authoring modes

| Mode | When to use | Exhaustiveness engine |
| --- | --- | --- |
| **states mode** | the subject is a state machine (orders, applications, sessions — things that transition) | every states × events cell |
| **form mode** (no states) | the subject is inputs and saving (settings screens, registration forms) | every inputs × conditions cell |

## Common header

```yaml
usecase: UC-ORDER-CANCEL-001   # an ID starting with UC-
name: Order cancellation
source:
  spec: "https://…"            # link to the spec (required)
  version: "v1"                # spec version (optional — used for drift tracking)
  sources:                     # further sources the IR was converted from (optional)
    - { spec: "https://…/design", version: "2026-10-22T14:10Z", label: design doc }
```

`usecase`, `name`, `source.spec` and at least one scenario are always required.

`sources` lists what else the IR was converted from besides `source.spec`: design docs, design
files, the implementation in mode B (its repository and commit). Each entry needs `spec` (a link,
not listed twice and not the same as `source.spec`); `version` and `label` (what the digest calls
it) are optional in a draft. Label a design doc `design doc` (or `design doc: <name>`): the PRD check
compares those entries with the frame's `design_docs` ([prd.md](prd.md#what-is-checked)). An approved IR needs a `version` for every entry, because an edit to
any source voids the approval ([approval.md](approval.md#binding-the-approval-to-one-exact-ir)).
`states`, `events` and `transitions` are declared together or not at all, and
`initial` is required whenever `states` is present.

## states mode

```yaml
initial: PLACED
states:
  - { id: PLACED, label: Order placed }
  - { id: COMPLETED, label: Delivered, terminal: true }
events:
  - { id: cancel, label: cancel the order, actor: customer } # actor is an open vocabulary
transitions:
  - from: PLACED
    on: cancel
    to: CANCELED
    outcome: ['"Canceled" is shown']    # the observable result (write it as a literal)
  - from: PLACED
    on: [hand_over, complete]       # from/on accept arrays for bulk declarations
    impossible: true
    reason: "unpacked orders never reach hand-over"   # impossible requires a reason
  - from: PLACED
    on: resend_notice
    ignored: true                   # the event arrives but changes nothing
    reason: "a repeated notice for the same order is ignored"   # ignored requires a reason too
races:
  - state: PLACED
    between: [pack, cancel]         # a pair of events with different actors
    winner: first                   # or one of the between events, when the kind of event decides it
    outcome: ["the operation that commits first wins"]
```

`impossible` says the event never arrives; `ignored` says it arrives and changes neither the state nor
the display (a duplicate notice, a timer that no longer applies). Declaring an event that does arrive as
impossible drops the ignoring behavior from the IR, so nothing tests it. An ignored cell is not a
transition, so it creates no race or coverage obligation, but the trace gives it a node that a test must
cover ("it arrived, and nothing changed"). A transition back to its own state whose outcome says nothing
changes is an ignored cell written as a transition, and the checker's `outcomes` warns on it.

`winner: first` declares that arrival order decides the race. Fixing the winner to one of the events
would state the wrong behavior for the order in which the other one arrives first; write an outcome that
holds either way.

An event's `actor` is who acts, not who reports the result. When an action can fail (the request is
rejected, the network drops), its failure is another event of the same actor — `redispatch` and
`redispatch_fails`, both by the operator — usually a transition back to the state it starts from.
Giving the failure to `system` makes the checker ask how the action races its own failure, which cannot
happen. Keep `system` for what happens with nobody acting: a timer running out, an expiry.

**A decision another part makes is its own step.** The rule above is for a failure that is part of
the action: the action and its failure leave the same state, so they share the actor. When the action
hands a decision to another part (a check, a lookup, a validation on the server) and the user can see
it pending or act while it runs, split it: the customer's `tap_checkout` leads to a `CHECKING` state,
and the server's `checkout_allowed`, `checkout_refused` and `check_failed` leave it. These events leave
`CHECKING`, not the state `tap_checkout` leaves, so they race only what the user can do while the
check runs (go back, press again), never the action that started them. Folding the answer into the
user's event (`tap_checkout_refused` by the customer) hides who decides, the moment the decision can
fail, and what the user can do while it runs, and leaves no event for the part that owns the decision
to back in its design doc ([pdd.md](pdd.md#writing-a-design-doc)). When nothing is observable between
the action and its answer, keep the same-actor failure event. When different parts decide different
reasons for the same outcome (an area check owned by one service, a carrier restriction owned by
another), give each reason its own event or condition, so each design doc can name the cells it backs.
The outcome stays what the user sees; the event only says who answered and what.

A state the usecase leaves and comes back to (the app in the background, another screen on top)
needs one `to` for the return event. When where the user lands depends on the state they left
from — playing resumes, an error stays an error — do not duplicate the state per origin
(`BACKGROUND_FROM_PLAYING`, …): the matrix doubles and the questions get worse, not better.
Fix the return to the state the spec talks about most, declare leaving from the other states
`impossible` with the reason that this usecase covers leaving from that state only, or declare
one assumption ("returns to the state it left from") and ask it. Either way the decision is
visible in the IR, which a duplicated state machine hides.

When the target of a transition is itself undecided (does an empty result hide the module or
leave an empty frame?), `to` still has to name a state: use the state the spec comes closest
to, and put the `TBD` in the outcome. The question stays visible, and the target is corrected
when the answer arrives. Fixing a return target this way has a side effect on scenarios: every
path that leaves and returns walks through that target, so a path written to cover another
state after a return can read oddly; take the path `--suggest-paths` proposes rather than
inventing a more natural-looking one.

`races` pairs events of different actors. The same event arriving twice (a double press, two people doing
the same thing at once) is not a race between two events; write it as a rule with one case per way it can
arrive ([scenarios / rules](#scenarios--rules)), with what the user sees as `expected`. The checker rejects a
race that names one event twice or two events of the same actor.

One answer often settles many races ("the operator's cancel wins over whatever the driver does, in any
state"), so one declaration can cover them. `state` may list states, and `between` may name one event,
which then races every event of another actor that is possible in each listed state; `against` limits
that to one actor. The checker expands the declaration into one race per state and pair, so every
check and the trace see the same races as if they were written out, and a race declared twice is an
error:

```yaml
races:
  - state: [PLACED, PACKED]
    between: [cancel]               # cancel against every event of another actor possible in each state
    against: warehouse              # optional: only that actor's events
    winner: cancel                  # the one event, or first
    outcome: ["the order is canceled"]
```

To estimate how many races a usecase has before declaring them, count, per state, the events of
one actor times the events of every other actor that can occur there; a transition back to the
same state counts as an event that can occur, so a looping event (replay at the end of a video)
adds a race per user event in that state. A grouped declaration covers the pairs that share one
answer.

State ids are UPPER_SNAKE_CASE and event ids lower_snake_case, both ASCII; scenario ids
start with `SC-` and rule ids with `RULE-`. An event's `actor` is required, and `to` and
`outcome` are required on every transition that is not `impossible` or `ignored`. A
terminal state may not be the `from` of any transition, and the IR must declare at least
one terminal state.

Checker checks: exhaustiveness (every cell declared) / determinism (no duplicates) /
terminals (no transition leaves a terminal state) / reachability / escapability / race
declaration obligation / path validity / transition coverage / rule kinds (a `never` rule, or
the reason none is needed, once races are declared — [Rule kinds](#rule-kinds)). `--suggest-paths` proposes
scenario paths that exercise uncovered transitions.

### Outcome items — plain or structured

An outcome item is either a plain string or a structured object:

```yaml
outcome:
  - '"Canceled" is shown'                       # plain string
  - surface: WEB                                # structured: which surface observes it
    ui: 'the order status changes to "Canceled"'
  - observation: orderStateObservation          # a named observation (checked against
    keys: { state: CANCELED }                   #  the registry when --definitions is given)
```

`surface` is free-form (WEB / MOBILE / API / …) — use it when one behavior is
observed differently per surface. Either form is fine; structured items become
useful once downstream generators route assertions by surface or observation name.

### Two authoring principles

1. **Tests know nothing about the implementation.** Transition outcomes are written
   only in terms of what a user can observe — displayed text and states. Never
   internal function names, endpoints, or storage details.
2. **Semantic checking happens exactly once, on the UseCase IR.** Downstream
   artifacts (target IRs, generated tests, generated code) never restate behavior;
   they hold only references to which upstream behavior they target
   (see [pipeline.md](pipeline.md)).

## inputs (input axis matrix — usable in both modes)

The mechanism that gives a universe of exhaustiveness to subjects without states
(forms). For every declared input × condition cell, an explicit stance is mandatory:
either `covers` (some scenario / rule case exercises it) or `na` (the reason it cannot
occur).

```yaml
inputs:
  - id: email
    kind: field        # default conditions for field: empty / boundary
  - id: newsletter_opt_in
    kind: option       # default conditions for option: default / set
  - id: postal_code
    kind: field
    conditions: [empty, malformed, boundary]   # the condition set can be overridden
    na: { boundary: "fixed 7 digits, so no boundary exists" }
    label: Postal code                         # optional: what a reader calls the input
    condition_labels: { malformed: not 7 digits }  # optional: what a reader calls a condition
```

`label` and `condition_labels` are the input-axis counterpart of a state's or event's `label`:
optional, and used wherever the IR is rendered for a reader (the questions for uncovered cells, the
rendered PRD's input table, the digest), with the id or the condition shown where none is given.
Covers, checks and traces keep using the ids. A `condition_labels` key must be one of the input's
conditions, like an `na` key.

The default conditions cover only edge cases: the valid-value happy path is owned by
the scenarios. `required: true` on an input is optional metadata; the checker does not
use it.

On the scenario / rule case side, declare the exercised cell as
`covers: "email×empty"`. The cell syntax is `<inputId>×<condition>` — the separator
is the character `×` (U+00D7), which is part of the format (and is therefore
forbidden inside input ids). Every `covers` reference is checked against the declared
inputs and their conditions; an unknown input or condition is an error. When a cell's
answer is still open, cover it with a rule case whose `expected` carries `TBD`, so the
question stays visible as a pending warn.

Limit: the checker cannot detect an input that was never declared, just as it cannot
detect a missing event. Finding the universe is the job of the spec and its reviewers;
the format only enforces closure over what is declared.

Which ids must be ASCII: state ids, event ids and the `UC-` / `SC-` / `RULE-` ids
follow the fixed formats above. Input ids, input conditions, and the element and
literal keys in [bindings](bindings.md) are spec-vocabulary ids (in the spec's language)
— the format allows non-ASCII there, so a team writing specs in another language can
keep its own vocabulary. Bindings event keys name IR events: in states mode they are the
ASCII event ids; in form mode, which has no IR events, they are spec vocabulary too.

### Existing region — the states a change joins (mode B)

When a change adds an element to an existing region of a screen (a card, a dialog, a row of a
list) or alters one, the new element must say what it shows in every state the region already
shows: loading, a failed fetch, an unknown value, no permission, empty. A spec usually describes
only the new element, so these cells are the ones nobody decides. Read the region's states from the
implementation and declare them as an input axis, then name the region:

```yaml
region: { name: the contract card, axis: contract fetch }

inputs:
  - id: contract fetch
    kind: option
    conditions: [loaded, failed, none]   # the states the card shows today, read from the code

assumptions:
  - id: B1
    question: When the contract fetch fails, what does the new account-manager row show?
    proposal: '"Unknown", like the card's other rows'
    basis: "<base>:src/ContractCard.tsx:40 shows every row as Unknown when the fetch fails"
```

Every rule case of the new element then covers a cell of that axis, so an undecided
new element × existing state is an uncovered cell, and the checker asks it. The states are
code-derived facts, so the mode B obligation applies ([pipeline.md](pipeline.md#input-modes--who-answers-the-questions)):
each existing behavior is an assumption with the line as its basis, and the new element's behavior
the spec does not state is a reverse question. A region that is itself a state machine may use
states and events instead.

The checker (`region`) requires the axis to exist with at least two conditions, and at least one
`existing` ref of kind `state` (the line that renders a state). It cannot tell whether the axis
lists every state; that is the reviewer's job, as with any input.

### existing — the contracts a change touches

A change also alters the meaning of things already written: a function whose condition narrows,
a comment that describes the old rule, a test title that names the old state, an assertion that
counts rows. Tests that name the IR's scenarios do not see them, and an author who writes tests
without reading the implementation cannot find them. List them in the IR, read from the code:

```yaml
existing:
  - id: EXIST-001
    concept: the number of empty markers on the card   # what the change alters
    terms: ["—", toHaveCount]                          # words that find more lines bound to it
    refs:
      - kind: test-title          # state | identifier | comment | test-title | assertion
        at: src/card.test.ts:120  # <file>:<line> at the base revision
        text: shows no contract and no invoice
        decision: update          # update: this change edits it / keep: it stays, with the reason
        reason: the new row adds a third marker, so the title names it too
```

- One entry per concept the change alters (a state the new element joins, the range of a
  decision, a count, a name). Its refs are every identifier, doc comment, test title and counting
  assertion bound to it; search the changed area and its shared parent with the terms
- After writing the change, verify the list against the diff: every `update` line changed, and a
  search of the terms in the changed directories finds nothing the refs do not list (add each hit
  as `update` or as `keep` with its reason). A frozen author's suite is given the test-title and
  assertion refs, so it knows which existing tests the change moves; the generator edits them
- The checker checks the shape (`structure`); verifying refs against the base revision and the
  diff needs the repository, so it belongs to the generation tooling

### server — the checks behind what a change sends

A client change that sends a value to an API (a URL parameter passed as a query variable, a form
field in a mutation input) is answered by server code the client tests never run: fakes return
canned data and do not repeat the server's input checks. A value the server rejects (an untrimmed
blank, an unknown enum, a malformed id) then reaches production as an error screen. List, for each
variable or input field the change sends, the handler that receives it and every check on that
value, read from the server code at the base revision:

```yaml
server:
  - id: SERVER-001
    sends: Products.category          # <operation>.<variable>[.<input field>]
    resolver: { at: api/products/resolver.go:88, text: requireNonEmpty(category) }
    checks:                           # [] when the handler checks nothing
      - kind: trim-non-empty          # trim-non-empty | enum | format | other
        at: api/products/params.go:68
        text: strings.TrimSpace(raw)
        cell: category×blank          # the inputs cell this check decides
```

- Each check's `cell` is an input × condition of `inputs`, so it needs `covers` or `na` like any
  other cell: the client either handles the value the server rejects, or says why it cannot arrive
- Every variable or field the diff touches needs an entry; a send with no entry is a server fact
  nobody read
- The checker checks the shape (`structure`) and that each cell is a declared input condition
  (`server`); matching the diff's sends to entries and verifying `at` against the base revision
  need the repository, so like `existing` they belong to the generation tooling

## scenarios / rules

```yaml
scenarios:
  # states mode: the path; expected results come from the transitions it walks
  - id: SC-001
    name: an order progresses to delivered
    critical: true              # marks the most important paths to turn into E2E tests
    path: [pack, hand_over, complete]  # an event sequence from initial
    given: ["one paid order exists"]   # optional: the starting data
  # form mode: given / when / then
  - id: SC-002
    name: saving a valid email address
    given: ["the settings screen is open"]
    when: ['enter "a@example.com" as the email address', "save"]
    then: ['"Your email address has been updated" is shown']  # observable results only, as literals
  # form mode with steps: each action with the results that follow it
  - id: SC-003
    name: changing the email address twice
    given: ["the settings screen is open"]
    steps:
      - when: 'enter "a@example.com" as the email address and save'
        then: ['"Your email address has been updated" is shown']
      - when: 'enter "b@example.com" as the email address and save'
        then: ['the email address field shows "b@example.com"']
rules:
  - id: RULE-001
    name: cancellation fee
    cases:
      - { input: "cancellation before packing", expected: "cancellation fee is $0" }
```

- **States mode: a scenario is a path.** `path` is required, and its expected results
  are the outcomes of the transitions it walks, so the scenario does not restate them.
  `given` is allowed and describes the starting data (step definitions resolve it, and
  warn when it describes a state other than the initial one). `when` / `then` belong to
  form mode: in states mode the checker neither traces nor asserts them
- **Form mode: `given`, `when` and `then` are all required** on every scenario. Write
  each field's required / optional / boundary behavior as rule cases (one case per field
  condition), constraints as error scenarios plus boundary cases, and settings options
  as rules. Restate internal behavior such as asynchrony or idempotency as something
  observable in a rule, and put postconditions in each scenario's `then`
- **`steps` keeps each result next to the action it follows.** A scenario whose results come
  after different actions writes `steps` (each a `when` and its `then`) instead of `when` /
  `then`. The checker reads it as `when` and `then` in order, so tests and step definitions see
  the same text, and the checklist renders each result under its step. Writing both is an error, and so is a
  step key other than `when` and `then` (a misspelled `then` would drop its results)
- A plain YAML scalar that contains `: ` (a colon followed by a space) is read as a key, and the
  parse fails or silently changes shape. Prose in another language can carry such a colon in the
  middle of a sentence; quote the whole string, or use a different punctuation mark
- ` #` (a space, then `#`) in a plain scalar starts a comment, so `reason: held until #3558 ships`
  reads as "held until" and the rest is silently dropped. Ticket numbers and hashtags in spec text
  hit this; quote the whole string. The checker reports a plain value followed by `#` with no space
  after it (`#3558`), and leaves a comment written with a space (`# note`) alone
- **Write expected / then / outcome as literals** — "shows an appropriate error" is
  forbidden. If expected stays abstract, the generated test and the implementation
  cannot share the same text, and the wording is decided implicitly during
  implementation (a blind generation trial showed exactly this). If the wording is not in
  the spec, leave a `TBD` and put it on the question list. The checker's `outcomes` warns on
  a vague word ("appropriate", "properly", "an error") in a text with no quoted literal
- The checker tracks `TBD` / `TODO` / `FIXME` / `UNRESOLVED` as pending warns — in
  transition and race outcomes, transition reasons, rule case `expected` and scenario
  `then`. Zero warns = every question answered, which is the approval condition
- **Every decision is a rule.** Classification (an enum or an error kind mapped to what is
  shown), building the values a request sends, and mapping a state to its display go in `rules`
  with a case table, even when the spec does not write them as a table. Rules become pure
  functions with unit tests ([generation.md](generation.md#product-code)), so no decision stays
  inline in a component
- **Cases that tell branches apart.** Every rule has at least two cases whose `expected` differ;
  a table with one answer cannot tell its branches apart (the checker's `rules`). An ordering or
  paging rule has cases for both directions — ascending and descending, or the next and the
  previous page (the checker finds these rules by their words; a project adds its own words in
  the config). Fixtures come from the cases: each test's data holds at least two items that
  differ in what the test asserts, and enum values are the ones the server's code returns
- **Order records that can share a time.** A list ordered by time, where one write can create
  two records with the same time (an activity ends and the next one starts), needs a rule that
  orders them; otherwise the order falls to ids or keys, and the screen can show the later step
  above the earlier one. When the spec does not say, it is a question

### Rule kinds

Most rules are decisions: a case table that maps an input to what is shown. Some rules are
promises that hold whatever happens, and a case table alone hides which. `kind` names the
promise and `property` states it in one sentence; the cases stay examples of it:

```yaml
rules:
  - id: RULE-002
    name: a canceled order is never handed over
    kind: never        # never / eventually / limit / unique / order / permission
    property: "an order never ends both canceled and handed over"
    cases:
      - { input: "cancel commits before pack", expected: "the order is canceled; packing shows a \"Canceled\" notice" }
      - { input: "hand_over commits before cancel", expected: "the cancellation is rejected and the returns flow is offered" }
rule_kinds_na:
  eventually: "no step waits on another actor"   # a kind this usecase needs no rule for, and why
```

| kind | the promise | its cases are tested at |
| --- | --- | --- |
| `never` | something must not happen (two holders of one thing, a state after an end) | backend |
| `eventually` | something must end up happening (a request is answered or expires) | backend |
| `limit` | a bound (at most, at least, until) | unit |
| `unique` | no two of something | backend |
| `order` | a sequence or a sort order; gets the both-directions check above | unit |
| `permission` | who may do something | backend |

`never`, `eventually`, `unique` and `permission` are promises only the server can keep (mutual
exclusion, expiry, a constraint, access control), so their cases are backend tests against a real
database and there is no client pure function for them; a rule without a kind, `limit` and `order`
stay pure functions with unit tests ([generation.md](generation.md#test-layers--route-each-scenario-to-the-cheapest-layer-that-can-catch-it)).
A limit or an order the server applies (a capped query, a sorted page) is also confirmed at backend,
through the scenario that reads it.

- The property is what the approver reads: the digest shows it under the rule, so the owner
  approves the sentence, not only the examples. A later step that turns the property into a
  check (a property-based test, a model checker) has to show its translation next to this
  sentence for approval
- The checker asks for a kind only where the IR shows it is at stake. Today there are two signals,
  both warns, so they land on the question list:
  - declared races mean two actors can act on the same thing at once, so a rule of kind `never`
    or `rule_kinds_na.never` + reason is asked for
  - a rule with no kind whose name or case inputs use a permission word (`permission`, `role`,
    `read-only`, …) or a uniqueness word (`unique`, `duplicate`, …) is asked for `kind:
    permission` / `kind: unique`, or `rule_kinds_na` for that kind. Without the kind the rule is
    routed as a pure function and tested at unit, where nothing proves the server keeps it. A
    team that writes rules in another language adds its words in the configuration
    (`ruleKindWords`); English words match whole, other scripts as substrings
  For `eventually`, `limit` and `order` there is no such signal (an ordering rule is caught by the
  rules check's direction words), and the review asks for them in prose
- `rule_kinds_na` is the rule-kinds counterpart of an input's `na`: a stance, with the reason
- Read the property against the cases: every operation or condition the sentence names
  needs at least one case. A property that says "even when pack or hand-over arrives at the
  same time" with cases for pack only leaves hand-over undecided on screen,
  which is a question, not something a test plan or a generator may fill in

## Assumptions and the question list

When the spec is silent on a decision, do not fill it in silently. Each open decision is
either **asked** or **assumed** (which one is decided by rule —
[pipeline.md](pipeline.md#accept-by-default)):

1. **Asked** (must-ask): carve a `TBD` (pending warn). It stays open until the owner
   answers, and blocks approval. Put the marker where the answer will go, so that folding the
   answer in (`--answers`, which replaces the marker with the answer text) leaves a statement of
   the behavior. Either the marker stands for the unknown part of a sentence that already states
   the rest (`the request is rejected and TBD(Q4: the message shown) is shown`), or it is the
   whole text and carries the question (`expected: "TBD(Q4: can a note carry an attachment?)"`).
   Never end a question with the marker (`whether a note can carry an attachment is TBD(Q4)`):
   the answer replaces only the marker, and the question is left around it
2. **Assumed**: apply the proposed answer and declare it, so the IR is complete and
   checkable while the owner reviews the list

```yaml
assumptions:
  - id: W4 # the question id from the review
    question: What does the customer see when a late request is rejected?
    proposal: '"This request can no longer be accepted" is shown'
    basis: the existing rejection message for expired requests

transitions:
  - from: OFFERED
    on: accept_late
    to: OFFERED
    outcome: ['"This request can no longer be accepted" is shown ASSUMED(W4)']
```

- Every text that came from an assumption carries `ASSUMED(<id>)` — outcome, reason,
  rules expected, scenario given/when/then, input na reasons. It is how a reviewer finds
  everything an assumption touched, and what gets replaced when the owner disagrees
- `question`, `proposal` and `basis` are required. An assumption without a basis is a
  guess; ask it instead
- The checker (`assumptions`) rejects a marker that points at an undeclared assumption and
  warns about a declared assumption nothing uses
- When the owner answers differently, write their answer, remove the marker and the
  declaration. When they accept, nothing changes — the approval lists the accepted ids
  ([approval.md](approval.md))

Keep the invariant that **the checker's warns are the question list itself**: pending
warns are the questions still open, the `assumptions` list is the answers still awaiting
review.

## Check command

```bash
npm run check -- <ir.yaml> [--suggest-paths] [--bindings <bindings.yaml>] [--json] [--strict]
```

- Exit codes: 0 = no errors / 1 = errors (with `--strict`, warns too) / 2 = invalid input
- `--definitions <registry.yaml>`: cross-checks the `observation:` names in outcomes
  against a vocabulary registry (a YAML of the form `observations.<name>.keys.<key>`)
  (optional)
- `--questions [--profile <profile.yaml>]`: prints the IRs' open questions instead of the
  findings — markers as the text to complete, undeclared cells and races as questions in the
  profile's phrases (races that share one event against the same actor as one question), the
  other findings in the checker's words, then the assumed answers as a table. The same list the
  rendered PRD puts under its open questions ([prd.md](prd.md#the-rendered-prd)), for a review of
  a spec that has no PRD frame; a profile localizes the wording
