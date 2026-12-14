# The pipeline — approval, phases, and day-to-day operation

ESDD decomposes specification verification into two parts: **test execution by
machines, and approval by humans**. This document covers the operational side of the
method: where the single approval point sits, what the two phases mean, how the IR is
edited day to day, and how downstream artifacts stay thin.

## The shape of the pipeline

```
Specification (PRD / design docs / design files / bug reports)
  ↓  transform (AI or human)
UseCase IR (the spec written as a state machine / input axes)
  ↓  machine checks (exhaustiveness, determinism, reachability, coverage, …)
Check results = a list of questions about the spec (undefined combinations, …)
  ↓  a human answers; the IR is revised
A human approves the IR once every check passes   ← the single human approval point
  ↓  transform (generation)
target IRs → test code / implementation code → execution
  ↓  machine check (behavior trace, trace.md)
```

Nothing is generated from an IR before it is approved — neither tests nor implementation.
A run that reads test results or tags for an IR with no approval record gets an `unapproved-tests`
warn (an error under `--strict`).

Quality assurance concentrates on the two ends:

- **Upstream QA = approving the spec.** The checker turns undefined combinations into
  a question list; the human's job narrows to answering those questions and approving
  an IR that passes every check. There is exactly one approval point in the pipeline.
- **Downstream QA = test results.** The pass/fail verdict comes from a machine.
- **The transformations in between carry no semantic checks.** Going from IR to
  target IRs to code, the only thing to verify is **content preservation**: nothing
  from upstream was lost, and nothing that isn't upstream was added (the no-invention
  rule). Concentrating semantic checking at the single upstream point is what makes
  the intermediate artifacts machine-reviewable.

Human review does not disappear — it changes character: from exhaustively reading
artifacts end to end, to answering machine-generated questions and deciding, when a
test fails, whether to fix the spec or the implementation.

What an approved IR records about its approval, and how it is committed, checked and
updated, is in [approval.md](approval.md).

## Scope

The pipeline covers the **UI behavior** of web and mobile apps: states, transitions,
displayed text, input validation. It does not cover UX quality such as layout or
visual design. Keeping the appearance and type of input fields out of the IR is a
deliberate decision — that information belongs to the design-tool and component
layers, not the behavioral contract.

## Two phases

The upstream (IR checking and approval) is identical in both phases; what changes is
what a generated test's verdict means.

| | Phase 1: implementation exists | Phase 2: implementation does not exist yet |
| --- | --- | --- |
| What is generated | integration tests for every scenario, plus E2E for the critical ones | frontend code **and** integration tests together |
| Expected verdict | **Green** | Red on the old build, **Green on the generated build** |
| A Red means | **drift detected** between spec and implementation — a human decides which side to fix | on the old build: proof the tests actually verify the feature (the detector criterion) |

For an IR written for an existing feature, Phase 1 can also be validated by checking that
the generated tests verify the same things as the feature's existing tests.

Not using E2E as the verification layer in Phase 2 is deliberate: E2E presupposes
that environment, test data, and the full journey between screens already exist —
far too costly in a phase that generates the implementation itself. Integration tests
against a fake server have no environment-induced flakiness: a scenario's `given` maps
to registered fake responses, and its side-effect outcomes map to assertions on the
requests the fake received, so both are deterministic. Because frontend and
tests are generated together, the mapping to screen elements is closed inside the
generation step (see [bindings.md](bindings.md) and [generation.md](generation.md)).

Before generating either phase's code, decide which platforms the change has work on — the server,
generated client code, each client — from the schema and the existing screens, not from the spec's
words ([routing.md](routing.md)). A change whose screen needs a field the server does not have yet is
routed server-first; the generator writes only what does not wait for it.

## Input modes — who answers the questions

**The implementation may propose answers; only the spec owner decides them.** Filling
holes from the code without telling the owner silently promotes whatever the code
currently does into the spec, destroying the ability to detect drift.

Declare one of two input modes when you start converting a spec:

| | Mode A: spec only | Mode B: spec + implementation |
| --- | --- | --- |
| Sources | the spec and the owner's answers | the spec, the implementation, its existing tests |
| Use for | features with no implementation yet; reviewing the spec itself; deliberate blind runs | features that already exist (the default when an implementation exists) |
| Holes in the spec | become questions | may be filled from the code, but only as recorded deltas |

In mode A, never assert at a finer granularity than the spec commits to; a finer fact
becomes a question. A review of the spec itself reads in mode A only the parts nothing
implements yet. Before converting, search for merged and open changes that implement the
spec (its ticket and sub-tickets, the screens and API names it adds): specs are often
revised while the feature is being built, and an open change's branch is then the
implementation. The parts those changes cover are read in mode B, with the change and
commit recorded in `source.sources`.

A code-derived answer takes the tier its relation to the spec gives it
([Accept by default](#accept-by-default)):

| The code… | Question |
| --- | --- |
| does what the spec says | none; the code confirms the fact |
| decides what the spec leaves open | an assumption whose basis is the code location; the reverse question is on the assumption list |
| does something else than the spec says | must-ask: which is right, and does the implementation follow the revised spec |

Agreement with the code removes only the "which is right" question. A gap the spec and the code
share is still a gap: a dead end both of them have (the one who holds a turn does not act, and
nobody else can release it), or a fact the spec shows on one surface that another surface showing
the same list leaves out. Code matching the spec cannot reveal either, so the converter's own
checks for dead ends and missing cases run on implemented parts too.

Mode B carries one obligation that keeps it from becoming circular: **no code-derived
fact enters the IR silently.** Each one is recorded twice — as a delta (version n →
n+1, listed as a table in the IR's header comment) and as a reverse question to the
owner ("the implementation does X, the spec says Y or nothing — which is right?").
Treat a mode B run that produced no delta table and no reverse questions as a sign the
loop is broken, unless its report says every code-derived fact matched the spec. Record the mode in `source.version` and the implementation reference
(repository, commit) as an entry of `source.sources`. Read the implementation only where an IR slot
points: branches and visible text for transitions and outcomes, validation and
fallbacks for rules, concurrent handlers for races, form validation for inputs, flags
that change behavior. Existing tests are secondary evidence — they show contracts that
used to hold. Bug-report input also defaults to mode B (the fix and the code may be
read); record the sources used in `source.sources`
([generation.md](generation.md#bug-tickets--mechanism-scenarios)).

What the trials showed:

- Tests generated without reading the implementation missed a navigation path inside a
  sheet and wording that differed by notification channel; both were fixed only after
  reading the implementation. This is why mode B is the default
- A mode A IR predicted real drift without reading the code. A mode B IR settled a
  generated test's Red at once: the IR rule was right and the test's text contract was
  stale
- When the spec was current, the IR's outcomes were a superset of the existing tests'
  behavioral assertions, with no loss in conversion (plus exhaustiveness, races and
  impossible cells the tests cannot express). When it was stale, the differences
  pinpointed the staleness

## Running a review round

A review round turns check results into questions, collects answers, and repeats until
the IR can be approved. The converter's job is a faithful conversion, turning check
results into questions, and adding contradictions or ambiguities it noticed while
converting; it never decides answers (no invention). The rules below keep the rounds short:
how the questions are written, how the answers are collected, how severe each question is,
which ones are asked rather than assumed, and how far a proposal reaches.

### Writing the questions

- **Every finding becomes a question in the first round.** Map each error and each
  pending marker to some question (aggregating is fine — one question per decision),
  and state the mapping in the report as counts (e.g. "16 errors → Q1–Q6, W1–W3;
  16 pending → W4–W12, R1"). Anything the approval check would reject must be asked in
  round one, or it surfaces only when someone tries to approve
- **Each question carries one proposed answer.** Give a concrete answer the owner can
  accept as-is, with a short reason (the closest statement in the spec, the existing
  feature the spec says to treat this "the same as", the usual behavior of similar
  features). For questions about displayed text, propose the literal text — and when
  the same situation already has text in the product, propose that text rather than
  inventing new wording. A proposal is not an answer: for a must-ask question it stays
  out of the IR, and the question counts as open until the owner accepts or replaces it.
  Ask open-ended questions that have no proposal as free text
- **Options beside the proposal change one thing at a time.** When a question offers options
  (a sheet the owner picks from), vary them along the question's axes one at a time from the
  proposal: where the thing goes, its form, the condition it shows under, which surface
  carries it. Options that all share the proposal's surface or form leave the owner only free
  text for the rest. When the spec's own words name a form ("the name copies on click"),
  that literal reading is always an option, next to the form a similar feature uses. For
  wording that does not say what to change ("make it clearer"), take the options from the
  places where components of the same kind on the same screen already differ: differences on
  one axis (the same component, the same form) are options of one question, and a difference
  on another axis is a question of its own, since one question lets the owner pick only one. In a replay of
  past questions, more than a third of the proposals that missed the owner's answer had no
  option matching it either
- **A similar feature that differs from the spec's words is always an option.** When a
  similar existing feature behaves differently from the literal reading of the spec on some
  axis, that axis's question offers both: "the same as existing X" (citing the file and line)
  and "as the spec says", each with its behavior and how it differs from the other. A
  difference written only in a table or a note cannot be picked (in one trial, the owner chose
  the similar feature's behavior, which the generator had found and tabled, and no option
  offered it). If the axis has no question yet, add one to the change's questions. The
  proposal stays the similar feature unless the spec's text describes that axis, and the
  other is never dropped. "The same as X" means the same contents, not only the same form:
  an option that copies X's container (a menu, say) sorts this component's actions by the
  criterion X used ([Pattern registry](generation.md#pattern-registry-select--instantiate),
  step 2) and says in its description which go in and which stay out. An option with X's form
  and other contents is not called "the same as X"; its label names the difference (in five
  trials in a row, the proposal put every action into the copied form, and the owner fixed the
  contents in a note)
- **Find the differences with a comparison table, not by search.** Comments and search hits
  find only what someone wrote about. Pair the target component with the components of the same
  kind on the same screen (the other cards on the page, the rows of another list), and fill a
  table region by region (header, body, footer) along the axes of the comparison: where actions
  sit and their form (a button, a menu, a select), how dates and states are shown, the toggles.
  Each row cites both sides' files and lines and says same or different, and no row is left
  empty: a region without comments is where differences are missed. Two components that both
  have a sub-part of one kind (a stepper, a badge) are not "same" until what that sub-part shows
  is compared too (step names only, or dates as well, and where). A code comment that describes
  how the component shows something ("not here; grouped there") becomes a row of its own. In a
  replay of one ticket, a table without these rows found the menu difference in all three runs
  and the stepper's dates in none; with them, both in all three
- **The condition something shows under comes from the screen that already shows it.** For the
  axis "in which rows or states is it shown", when an existing screen or list already shows the
  same element (the same fact, the same way in), its condition, cited by file and line, is the
  proposal. Words in the title or the body that describe a situation ("after X", "when Y") do not
  count as the spec stating that axis; an option narrowed to them is offered under a name that
  says so ("narrower than <screen>"). The spec's own reading becomes the proposal only when it
  states the condition itself ("show it only when…", "never show it for…")
- **Ask about the component's own surface, not only its differences.** Comparing with similar
  components finds only the forms those components have. Also list what the target component
  shows, region by region (header, body, footer), and ask about the crowded places — several
  controls of one kind side by side (toggles, action buttons), or code that works around lack
  of room (truncation, a maximum width, a comment about keeping things on one line) — with
  "keep as is" and a rearrangement (merge the controls, split the row) as options. When the
  questions are cut to a few, keep first what affects the whole component, not what matches
  the title's modifier, and move the rest to the change's questions (in four trials in a row,
  only differences from similar components were asked, and neither of the two rearrangements
  the person made inside the component was in any question)
- **Check the existing screen before using it as a basis.** When a proposal says "the
  same as existing X" (the same situation's text, the neighboring column, existing
  values on the same screen), look up how X appears today — in the client code, its
  formatter, or existing UI tests and snapshots — and cite that file as the basis.
  Check three things:
  - **text**: the wording X uses
  - **format**: currency symbol (and its width), thousands separators, units, how zero
    is shown
  - **empty, failed and no-permission states**: what X shows when a value is missing,
    fails to load, or is not allowed — blank, filled with zero, or the row hidden

  If what X does today contradicts another rule in the spec (X fills with zero; the
  spec says "never show zero for a failure"), the question is must-ask, not an
  assumption. An unchecked "same as existing" is a guess and is not a basis. When a run is
  told not to read the implementation at all (a blind review), every "same as existing X"
  becomes a must-ask question: "what does X show today — please transcribe it into the spec". This is
  the one place mode A reads the implementation, and only for how the existing thing is
  displayed; the new feature's behavior still comes from the spec and the answers
- **Check every fact a question states, not only its basis.** Before the question list goes
  out, check each claim it makes about the existing product — in its context, its reason and
  each option (a cited file and line, what an existing screen does) — against the base version
  the run works from. Fix or drop what does not hold, and rewrite an option whose meaning
  changes with it. What the code cannot settle (data in an environment, someone's intent) is
  marked unverified, not stated as fact. The report says how many claims were checked and how
  many fixed. In one trial an option rested on something the similar existing screen did not do
- **Check a proposal against the case that raised the question.** When a question comes from a
  concrete case (a record, a frame, a failing example, a data point), apply the proposal to that
  case with the data or code at hand before offering it, and write what was checked and the
  result in the basis (e.g. "on the case behind the question: X → review; across the data: N rows
  change"). If it cannot be checked, say so in the basis and do not mark the option as
  recommended. If the check shows the proposal does not cover the case, change the proposal, not
  the question. In one trial the owner accepted a proposal that, checked afterwards, changed
  nothing — including the case that raised the question
- **Displayed text the spec does not give is referenced, not written.** The outcome says
  what is visible (an error is shown, the list is empty, a toast appears) and points to
  where the text lives: "an error is shown (text: design file, element 3-a, error state)".
  Where the text lives differs by team (a design file, a strings table next to the spec,
  the existing product) and is often not settled early, so the converter does not pick
  one; it asks once per screen where the text's source of truth is, and proposes the
  source the spec already links. One question per screen, not one per string — the owner
  can answer that in a word. A string gets a question of its own only when two sources
  disagree, or the spec disagrees with itself (a contradiction, so must-ask). Once the
  source is settled, the text under it is out of the review's scope and the report says so.
  What a check can verify is that every visible-text outcome names its source, not
  whether the text is right
- **Several IRs from one spec: shared material first.** A spec that spans screens
  usually has pages that apply to all of them (definitions, the values of an input axis,
  non-functional rules) and pages per screen. Convert the shared pages first into the
  input axes and rules every IR takes, then each screen's IR with those in; group screens
  that hand state to each other (a list and its detail, two tabs) into one pass, by that
  dependency rather than by page count. One question list for the spec, with ids that
  continue across passes, so a later pass does not re-ask an earlier one
- **Read the spec pages the spec links to before asking.** A spec often points to another
  team's page for a behavior it relies on (a search service's rules, the order of a shared
  list). Before raising a question near such a link, read the linked page as a reference: if it
  answers the question, do not ask; cite the page and heading as the basis, and make the proposal
  agree with it. Ask nothing about the referenced page itself, and list it among the sources read.
  Minutes, surveys and chat threads stay out even when linked: they record how a decision came
  about, not the behavior. In one trial, some questions were already answered on a linked page,
  and some proposals contradicted it
- **Group the questions by the part of the screen they are about.** Within a screen, keep the
  questions on one heading or element together, put the group with the most severe question first,
  and number the questions in that order on the first round. Numbers that jump between topics
  make an owner who answers one by one switch context at every question; ask a group in a row, and
  name it before its first question. The most severe questions overall are named in the report's
  summary instead. A later round's new question keeps its continuing id and joins its group
- **Accept by default; ask only what must be asked** (below). Owners should spend their
  time on the decisions that need them, not on confirming the obvious one by one

### Collecting the answers

- **Override in bulk.** Let the owner reply with ranges — `OK: W1–W8` confirms, `W4: "…"`
  replaces one. A reply that matches neither form is not counted; ask again. In an
  interactive session, a form with the proposals pre-selected does the same job: one row
  per question with "proposal" or "change" (free text only for change), or, where the
  question offers options, those options with the proposal pre-selected and free text for
  anything else; questions from one IR at a time, critical first. A note the owner adds to a choice is part of the answer
  and wins over the option's description where they differ; words the note quotes (a label,
  a message) are used verbatim and replace the proposed literal. If the note cannot be
  followed, the question is reopened, not moved to the change's review
- **Ask where the run is tracked.** Send the question list to the place that tracks this
  run (the issue that will also hold its approval; a comment on the spec document when
  nothing else tracks the run), take the answers there, and do not move the conversation
  mid-run. A tool never writes into the spec document — a comment or an edit — without
  the operator confirming the content first, and does not edit the spec body or its list
  of open decisions unless asked
- **Keep an answer ledger.** Record every question, its proposal, the answer, who
  answered and when, and which IR cells or rules it changed. Chat and comments are
  only how answers arrive; the ledger is the source of truth. Answers normally have to
  be written back into the spec before they count. A run may instead declare the
  ledger an addendum to the spec (for example when the spec document cannot be edited)
  — the operator declares this, with the reason, at the top of the ledger, and the
  ledger is added to `source.sources` with its date as the version. Then tag each IR entry it produced with
  the answer id, and list the answers in the
  change that commits the approved IR, so reviewers can see where spec text that is
  not in the spec document came from.
  The ledger is a file the checker folds in (`--answers <ledger.yaml> <ir.yaml> ...`), so the
  second round starts from the answers mechanically rather than from someone's edit:

  ```yaml
  answers:
    - { id: Q4, answer: "the site-wide setting is updated too", by: owner, at: 2026-01-02 }
    - { id: W3, accepted: true, by: owner, at: 2026-01-02 }   # the proposal stands
    - { id: W7, answer: "the row is hidden", by: owner, at: 2026-01-02 }   # the proposal is replaced
  ```

  An answered `TBD(Q4: …)` becomes the answer wherever it appears (so does a marker the project
  configures in `pendingMarkers`, written the same way); a replaced assumption's
  applied text becomes the answer and its declaration is removed; an accepted one is left for
  the approval to name. One answer goes into every place that carried the marker, and the run
  lists those places with the text each had when there is more than one, so the reader checks the
  answer holds in each (an assumption that was applied to "stops" in one place and "resumes" in
  another needs its places fixed one by one). The IR file is edited in place with its comments, order and quoting kept
  (flow collections and comment spacing come out in the YAML library's normal form), so the diff
  is the round's result. Ids the IRs do not carry are reported, not ignored.
  `--answers` reads only `id`, `answer`, `accepted`, `by` and `at`; the ledger may carry more, and
  two more fields are worth carrying from the start, because they are what gets lost when answers
  arrive in chat: `source` (where the decision was made: a message link, a comment, "spoken, by X
  on Y") and `applies_to` (the spec item and the IR places the answer changed, as the run names
  them). A third, `rating`, is set by the re-review from the answer, not asked of the answerer, so the
  precision of the questions can be counted across rounds: `changed` (the answer moved the spec away
  from the proposal), `confirmed` (the answer or an acceptance kept the proposal), `not-needed` (the
  answer says it was already decided or does not matter) or `unanswered`; an unanswered question
  gets an entry with only its id and `rating`. A decision that answers no question (a revision of the spec that changes behavior, a scope
  change, an agreement at a kickoff) goes in the same file under `decisions:` with its own ids
  (`D-1`, …) and the same fields, so one file lists everything decided about the spec, each with
  where it was decided and what it changed. A decision without a source is not a decision yet;
  put it back on the question list
- **Keep run records apart.** One record holds a run's in-progress state (stage,
  gates, approval, links to outputs); a separate index spans runs (which specs wait on
  answers, which tests wait on an implementation). When they disagree, the run tracker
  wins and the index is corrected

Answers often open new questions — an answer that adds a state brings that state's
undefined cells with it. Re-run the checks after every batch of answers, on every IR of
the spec, not only the one the question came from: an answer about a shared axis (a
user segment, a sign-in state, an experiment group) goes into every IR that carries the
axis. When two screens got different answers to the same decision (the list updates the
site-wide setting, the detail only filters), do not pick one — ask whether the difference
is intended, as a new question with the next id. Reconciling answers across IRs is part
of the round, done by whoever holds the IRs and the ledger.

### Questions and severity

Each check result becomes a question of a fixed shape and severity. Severity orders the
questions in the report (critical first); it is separate from the must-ask / assume /
note tier below, which decides how a question is handled.

| Check / finding | Question | Severity |
| --- | --- | --- |
| `exhaustiveness` (state × event undefined) | "In {state}, what happens when {event} occurs? (If it cannot occur, why?)" | critical |
| `inputs` (input × condition uncovered) | "What happens when {input} is {condition}?" | critical |
| `escapability` / `reachability` | "{state} has no way out / no way in — is that intended?" | critical |
| contradiction (converter finding) | "Section A says X, section B says Y — which is right?" | critical |
| scope the owner has not decided: a use case or non-goal taken from material that only defers it ("next phase", "later"), or from the author's own reading; a non-goal that conflicts with a flow | "Does this spec build {X}?" with the questions that depend on the answer listed under it | critical, asked first |
| `races` (same state, different actors, no declaration) | "In {state}, if {A} and {B} happen at almost the same time, which wins, and what does the user see?" | warning |
| `pending` (TBD), undecided copy, unobservable outcome, unknown actor or surface | quote the passage and ask for the concrete value | warning |
| candidate events missing from the universe (only with evidence, below), format limits | ask as a candidate | suggestion |
| `coverage` (transitions no spec flow walks), `--suggest-paths` | "Should this path be part of the spec's main use cases?" | suggestion |

- **Ask scope first.** A scope question decides which other questions exist: when the owner drops
  a use case, every question about it goes away. Put scope questions at the top of the report and
  list under each one the questions that depend on its answer, so the owner can answer the scope
  and skip the rest until it is settled. The checker never raises scope: it only sees the use cases
  it was given, so the converter or the author raises it. In a PRD frame, mark the question
  `scope: true` and the rendered PRD lists it first ([prd.md](prd.md)). In one trial a drafted spec turned a
  "next phase" note into a non-goal and asked about scope only as a suggestion, while twelve critical
  questions went to a use case the owner then dropped; the scope answer halved the next round
- **Aggregate.** When one gap spans several cells (an event undefined in six states),
  ask once and list the cells. Do not raise the same point twice in a report. Path
  errors caused by an undefined cell are derived findings; fold them into that cell's
  question
- **Reference both sides.** Give each question the spec location and the IR reference
  (`STATE × event`, `input × condition`, rule or scenario id). The IR reference is the key for
  matching answers on re-review. When the spec spans pages, the location names the page and the
  heading inside it, with a link to the page ("Order list › Filters"), not an abbreviation such as
  "01 ②" that only the converter can resolve; a contradiction names both places. In one trial
  the owner could not find the passages a question compared without searching for them
- **Say who decides.** Tag each question with who can answer it: the spec owner, the
  implementation team, or another team (a backend, a recommendation service). Only the owner's
  questions go to the owner; the rest are answered where they belong and recorded in the same
  ledger. In one trial this moved a third of the questions off the owner's list. A fact about the
  existing system splits the same way: what the user observes (how long until a new record shows up
  on another screen) is the owner's, as an assumption with the code as its basis; how it is achieved
  (a sync interval, a job) is the implementation team's
- **Keep question ids stable.** An id never changes between rounds, and ids are unique across
  every IR of one spec or PRD. An assumption used by two IRs keeps one id and is declared in each
  IR that carries its marker, with the same question, proposal and basis (the assumptions check
  wants the declaration next to the marker); the question list shows it once, so the owner
  reviews one decision, not one per IR. `--prd` checks that the declarations agree (`prd-assumptions`)
- **Don't duplicate the owner's own list.** If the spec already lists an item as an open
  decision, reference it and name the cell it fills instead of raising a new question
- **Raise a candidate event only with evidence.** Cancel, timeout, network failure, no
  permission, a double action and empty input fit almost any feature, so listing them by habit
  buries the questions that matter. Raise one only when the spec, the design doc, the code or a
  similar existing screen shows it can happen in this feature (there is a submit that can fail,
  an external call, two people acting on the same thing, a branch in the code), and cite that
  evidence. In one trial, reviewers said the question lists were full of trivial items; generic
  candidates were among them

### Accept by default

Each question is put in one of three tiers when it is raised. **The tier comes from
rules, not from how confident the proposer feels:**

| Tier | Which questions | Handling |
| --- | --- | --- |
| **Must ask** | contradictions in the spec; anything touching money, legal or compliance, personal data, or safety; a critical gap (undefined combination, dead end) whose proposal has no basis in the spec or in an existing feature | marked `TBD`; asked explicitly; blocks approval until answered |
| **Assume** | everything else with a basis: text, format or empty/failed handling checked against the existing screen, behavior "the same as" a feature the spec names, races with an obvious winner, gaps the spec's own nearby rules settle, platform facts (the OS suspending the app wins over a tap; a result that arrives after the user left the screen is not shown) | the proposal is applied to the IR as a declared assumption (`ASSUMED(<id>)`, [usecase-ir.md](usecase-ir.md#assumptions-and-the-question-list)); listed for review |
| **Note** | suggestions (candidate events the spec does not mention) | in the report only |

At approval the owner sees two things: the answers to the must-ask questions, and the
list of assumptions — question, applied answer, basis. Approving the IR accepts every
assumption on that list, and the approval record names them (`assumptions_accepted`,
[approval.md](approval.md#the-approval-record)), so "approved with these assumptions"
is explicit in the file and in its history. The owner only writes something for the
assumptions they disagree with.

The report gives each tier its own section, in this order: the must-ask questions with their
proposals; the assumptions as a compact list (question, applied answer, basis) with one line on
how to override them; the notes in an appendix, one line each and without proposals. The
summary carries the must-ask questions in full and only the counts of the others. Do not put the
tiers in one table with the tier as a column: every row then reads as a decision to make, and in
one trial reviewers reported the list as mostly trivial although most rows were assumptions and
notes. A question answered `not-needed` on re-review says in one line what made it too small; the
next round on the same spec does not raise that kind again unless a must-ask rule applies.

In one trial, this would have cut 24 answers to about 8, plus one list to scan. The risk
is that defaults get rubber-stamped; two things keep that in check: must-ask is decided
by rule, and every assumption stays marked in the IR and listed in the change that
commits it, so a test that later fails on an assumption traces straight back to it.

In a later trial, the only problems found after approval were assumptions based on an
existing screen that nobody had looked at: zero written with a currency symbol next to
columns that show a plain `0`, "the same as a failed load of column X" when X actually
fills failures with zero, and a half-width currency symbol where the table uses
full-width. Each forced the approval to be redone, and each would have been caught in
round one by the check above.

### Scope of a proposal

A short spec (a ticket, a bug report) rarely says how far a change reaches, so each proposal
and each applied assumption needs a scope. In blind trials against human implementations,
proposals missed it both ways: four reached past what the ticket named, three stopped short of
it. The rule: **change everything the spec names, and nothing outside it.** What names it, from
strongest to weakest — a weaker source decides only what the stronger ones leave open:

1. The owner's answers
2. What the owner wrote before work started: the title, the body, and the comments on the
   ticket, in time order. A later statement widens an earlier one ("this one too", "while
   we're at it"); only an explicit exclusion ("only X", "not Y") narrows. A list in the body is
   a minimum, and agreeing to an order ("first", "for now") narrows nothing. The descriptions of
   earlier changes made for the same ticket are read too: a follow-up one of them settles
   ("fixed in a separate change", "released after X") is a decision, not a question
3. The title's words. A component word (a table, a card, a row) means the whole component, not
   the part that matches a modifier; when the code and tests call a component by that word, the
   word reaches what they call by it. Look the name up the way the code, tests, fakes and
   displayed text may call the component, not only verbatim: its parts (the modifier and the
   component word apart), the name with a word between them (a state, as in "active card"),
   and the component's name in code. A name with a state word in it identifies the component;
   it does not narrow the change to that state (in one trial, a state word in the name led to
   a one-state option that stopped the run, and the person changed the component in every
   state). Reading the reach is a question only when the readings change different components
   or screens: a single component drawn the same in every state is settled here, and narrowing
   it to one state is an option that adds a branch the component does not have
4. When the title names no surface, the surfaces the body and its screenshots show
5. In a review task that states the form to reach ("only Y may do X", in the done condition or
   in parentheses), only the places that break the form. The others become options of a
   question, one of them "add nothing outside the named scope"

Some things neither widen nor narrow it, and none of them is the surer side below: the stated
purpose and the added scope of an earlier change on the same ticket (a field "added to show the
count" does not narrow "who"), a recommendation about where the work goes, the means the ticket
suggests, similar existing screens (including one showing the same fact from the other side),
and how widely a component is used. Another screen that shows the same fact is out of scope
while it keeps showing correct facts under the current definition. If the change would leave it
empty, failing, or contradicting the rest of its page, it is in scope, and its fix ships before
the change that breaks it. A fact the ticket asks for that an earlier change did not add, but the
screen can build from data it already reads, is frontend work, not a new backend contract.

An answer reaches what it names. "Remove X" does not take X's neighbors with it (the empty
state shown beside X, say); where removing X would leave nothing on screen, the existing display
stays. Guidance or a control added for a reason (the spec says the user sees it and realizes
they must act) shows only in the states where that reason holds; showing it elsewhere is an
option, not the assumption.

When the whole of what the ticket names needs backend work, but a narrower source the product
already reads gives a correct part of it (no wrong rows, only missing ones), ask whether to ship
that part first. It is must-ask, since only the owner can accept the gap, and the question names
what will be missing. The proposal is to ship the part; the rest stays as follow-up work.
A question whose answer cannot turn into code yet (it waits on that backend work) says so.

When the sources leave the reach unclear, the applied assumption takes the surer scope and the
other is always an option. With no named extension, the surer scope is what sits in the same
component and is changed through the same control; the rest of the page is an option. If the
other option changes what the product shows today, the question is must-ask. Nothing inside
the named scope is trimmed for being small.

## Editable by diff

Every element in the IR keeps a **stable ID** (states, events, scenarios, rules,
inputs), and ordering follows fixed rules. A behavior change is therefore written as
a meaningful diff — "this combination's outcome changed", "this transition was
added" — rather than by regenerating the whole IR.

A fresh conversion orders states and events by their definition order and transitions
by (from, on). When an approved IR is updated, existing entries keep their place and new
ones are appended to their list, so the diff shows only what changed
([approval.md](approval.md#updating-an-approved-ir)).

This is what makes the loop sustainable operationally:

- **A behavior change travels as an IR diff, approved and merged before the feature
  change** ([approval.md](approval.md#review-and-merge)); the feature change and its tests
  cite that IR. This is the only mechanism that keeps spec and tests from drifting apart.
- If full regeneration were the only tool, every small change would put the entire
  approved IR back under review, and the practice would not survive.
- The flow is one-directional and always starts from the spec. **If rewriting the IR
  from the implementation ever becomes routine, that is the sign the loop is no
  longer a loop.**
- Preservation also runs in reverse: every gated test assertion must trace to an IR
  outcome. An assertion with no IR origin is an orphan, and an orphan is a drift alarm.

## Target IRs — decisions only, never behavior

Behavior lives in exactly one place: the UseCase IR. Each deliverable (integration
test code, E2E test code, generated components, …) gets its own thin **target IR**
layered on top. A target IR never restates behavior; it holds only the decisions that
belong to that target, plus references upstream:

```yaml
# target IR for E2E tests (excerpt)
suite: E2E-EXAMPLE-001
usecase: UC-EXAMPLE-001    # behavior is only a reference to the UseCase IR
cases:
  - id: TC-1
    scenario: SC-001       # points at a scenario in the UseCase IR
    priority: high         # a decision specific to this target
    environment: staging   # choice of execution environment
```

Test steps are not written here: scenarios in the UseCase IR are defined as paths
through the transitions, so steps are **derived mechanically by walking the path**.
What remains in a target IR are only the decisions that can be made nowhere else:
which scenarios to include (all of them for integration tests, `critical: true` only
for E2E), priority, environment. Because behavior lives in one place, a spec change
has exactly one place to fix.

The [test plan](test-plan.md) is the target IR of the test layers. The layer the method gives
each node is derived, so the plan holds only what the method leaves open (priority, environment,
manual cases, left-out layers, impact), checked by `--plan` against the IR.

The [generation decision record](generation.md#generation-decision-records) is the
target IR for generated implementation code — same contract: selections, references,
and undecided points; no behavior, no code.
