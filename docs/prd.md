# Writing a PRD with ESDD

The usual order is: write the PRD in prose, then convert it into UseCase IRs and let the checker
find what the prose left out. Writing the PRD *from* the IRs reverses that order: the questions
the checker would ask after the fact get answered while the PRD is written, and the behavior in
the PRD is the behavior that was checked, by construction.

A PRD has two parts, and they are held in two places:

| Part | Held in | Checked by |
| --- | --- | --- |
| Why: the problem, who it is for, goals and how they are measured, what is left out | the **PRD frame** (`*.prd.yaml`) | the frame checks below |
| What: the behavior of each usecase | the **UseCase IRs** the frame links ([usecase-ir.md](usecase-ir.md)) | the IR checker |

The PRD document is **rendered** from frame + IRs + a profile. It is a view: changes go to the frame
or the IRs, and the document is rendered again. Rendering is deterministic, so a re-render after an
answer shows exactly what the answer changed.

Out of scope for the PRD: how it is built (APIs, data model, architecture). That belongs to the
design doc that follows the PRD; how a design doc is read as a spec source and written against the
IRs is in [pdd.md](pdd.md).

## The PRD frame

```yaml
prd: PRD-ORDER-CANCEL          # an ID starting with PRD-
title: Self-service order cancellation
owner: "@product-owner"        # optional
status: draft                  # draft / in_review / approved
summary: one sentence a reader can repeat

problem:                       # what is wrong today, as observed facts
  - "Customers can only cancel by contacting support"
users:                         # the ids are the actors the IRs' events name
  - { id: customer, label: the customer, description: "the person who placed the order" }  # label: the name the PRD uses (the id when omitted)
goals:
  - id: G1
    statement: Customers cancel without contacting support
    metric: share of cancellations done in the app   # required — TBD while undecided
    target: "80% within three months"                # optional
non_goals:                     # required; [] says "nothing is left out", a missing key says nothing
  - "Partial cancellation"
usecases:                      # IR files, relative to this file; [] while status is draft and no IR is written yet
  - order-cancel.usecase.yaml
design_docs:                   # optional: the design docs of this PRD, linked as the IRs' source.sources link them
  - { spec: "https://example.com/design/order-cancel", label: Order cancel design }   # label: the name the PRD shows
sections:                      # free sections a profile places by id (Markdown)
  rollout: "Released to everyone at once"
questions:                     # the owner's, asked, not answered yet, and not a field of the frame or an IR
  - { id: W2, question: "Can a customer cancel a gift order?", proposal: "Only the buyer can" }
  - { id: Q1, question: "Does this PRD build partial cancellation?", proposal: "No", scope: true }  # scope: listed first
  - { id: Q2, question: "Is a canceled order refunded at once?", severity: critical }   # critical: listed right after scope
```

[examples/order-cancel.prd.yaml](../examples/order-cancel.prd.yaml) is a complete frame.

## What is checked

```bash
npm run check -- --prd <frame.prd.yaml> [--profile <profile.yaml>] [--strict]
```

The frame and every IR it links are checked together:

| Check | What it enforces |
| --- | --- |
| prd-structure | the fields above; every goal has a metric; `non_goals` is written; `usecases` lists an IR once the frame is past `draft` (a draft frame may be checked and rendered before any IR, Authoring loop step 1) |
| prd-pending | `TBD` / `TODO` / `FIXME` / `UNRESOLVED` left in the frame (warn) |
| prd-actors | every actor in the IRs' events is one of `users`, and every user acts in some usecase (warn): a PRD that never says who an actor is leaves the reader guessing, and a user who does nothing is a missing event or not a user |
| prd-usecases | no usecase linked twice |
| prd-questions | a question in `questions` is still open, or has no proposal (warn) |
| prd-assumptions | an assumption id declared in two IRs with a different question, proposal or basis: one id is one decision ([pipeline.md](pipeline.md#questions-and-severity), "Keep question ids stable") |
| prd-design-docs | a design doc a linked IR lists in `source.sources` is not in `design_docs`, or one in `design_docs` is in no IR's `source.sources` (warn). Compared by `spec` as written; the rendered PRD shows that link as it is, so a local path resolves from where the PRD is read only once the design doc is published and the link replaced. An entry counts as a design doc when the frame lists it or its `label` starts with "design doc" (a project sets other words in its config's `designDocLabels`). The first case is a design doc a later review will not find from the PRD; the second, one not read into the IRs yet, or one that neither backs nor adds any IR item and can go. Design docs that are local files are also read for their open points (a local path with no file there is an error): an id two of them define, or an implementation team's point in `questions` (it stays in its design doc), is an error ([pdd.md](pdd.md#writing-a-design-doc), steps 5 and 6) |
| prd-sections | a section the profile marks `required` is missing, or a frame section the profile does not place (warn) |
| the IR checks | everything in [usecase-ir.md](usecase-ir.md), per linked IR |

With `status: approved`, every warn becomes an error: an approved PRD has no open question left, and
each linked IR gets the approval check ([approval.md](approval.md)), since an approved PRD stands on
approved IRs. `--approved` additionally requires `status: approved`, for frames committed as approved
(in CI, say).

## The rendered PRD

```bash
npm run check -- --prd <frame.prd.yaml> [--profile <profile.yaml>] --render
npm run check -- --prd <frame.prd.yaml> [--profile <profile.yaml>] --rendered <prd.md>
```

`--rendered` checks a committed rendered PRD against a fresh render (`prd-rendered`): the document is
never edited by hand, so any difference is an edit to move into the frame or the IRs.

- **Requirements** are written one per transition declaration, in the EARS style
  (*While \<state\>, when \<actor\> does \<event\>, the system shall …*), with the transition's
  outcomes listed under it. EARS is chosen because every part of its sentence maps to one field
  of a transition, so the sentence can be produced without inventing words. A declaration with
  several `from` states is one sentence naming them all, as it is one decision; a transition back
  to its own state uses the `stay` phrase
- **Cases that do not occur** list the `impossible` declarations with their reasons. They are
  decisions too, and a reader who disagrees with one has found a gap in the spec
- **Simultaneous operations** come from `races`, **Rules** from `rules` (one table per rule),
  **Input conditions** from `inputs`, and **Acceptance criteria** from `scenarios` as
  Given / When / Then
- **Open questions** are computed at render time, so the list cannot go stale. A `TBD` left in the
  frame or an IR is shown as the text to complete, under the heading or usecase the reader finds it
  in, not as the checker's location; a long section is shown by its lines that carry the marker.
  A marker with an id (`TBD(Q3)`) is one question wherever it appears, in a rule's case and the
  scenario that checks it or in two IRs that share the decision, so it is shown once with every
  place it appears; when its places carry different texts (a sub-question in one of them), every
  distinct text is shown, joined, so no part is dropped. A marker without an id is shown at each place.
  The frame's `questions` come next, with their ids and proposals, except the ones marked `scope: true`
  and `severity: critical`: scope questions come first, before every other open question, because
  their answers decide which of the others still exist, and critical ones right after them, so a
  decision that blocks approval is not read last. A critical question that has an IR place is a
  marker, not a frame question; a profile whose ids say the severity (`critical_ids: "^Q\\d"` when
  critical ids start with Q) lists those markers with the critical ones too ([pipeline.md](pipeline.md#questions-and-severity), "Ask scope first"). The other findings follow as the checker words them (they are
  already questions; ids in them are replaced by labels). An undeclared cell or race, a state nothing leads to or out of, an input cell nothing covers and an
  actor `users` does not name are worded with the profile's `undeclared` / `unraced` / `unreachable` /
  `trapped` / `uncovered` / `unknown_actor` phrase instead; races that share one event against the same
  actor (the operator's cancel against whatever the driver does, in any state) are one question,
  and one `races` declaration answers it ([usecase-ir.md](usecase-ir.md#states-mode)). Coverage is left out: filling it is the
  author's job (`--suggest-paths`), not a decision for the owner. Then come the assumed answers, which become final when the IRs are approved
  ([usecase-ir.md](usecase-ir.md#assumptions-and-the-question-list))
- `ASSUMED(<id>)` markers stay in the IR for tracing; the rendered text shows the profile's
  `assumed` phrase in their place
- The same open-questions list is available for IRs that have no frame — a review of an existing
  spec — with `node src/cli.ts <ir.yaml> --questions [--profile <profile.yaml>]`

## Profiles

What differs between companies is the layout and the wording, not the method. A profile file holds
that part; keys it leaves out keep the default.

```yaml
title: false           # leave out the title line when the destination shows the title itself
sections:              # the order and headings; replaces the default list when given
  - { id: summary, heading: TL;DR }
  - { heading: Background, level: 1 }                  # no id: a heading only, grouping what follows
  - { id: problem, heading: Problem, level: 2 }        # level: the Markdown heading level (default 2)
  - { id: use_cases, heading: What it does }
  - { id: rollout, heading: Rollout, required: true }   # any id other than the built-ins is read from frame.sections
  - { id: notes, heading: Notes, always: true }        # kept as an empty heading when the frame leaves it empty
  - { id: open_questions, heading: Decisions still needed }
fold: [not_applicable, inputs]   # sub-sections rendered as a folded <details> block (see below)
actors: { customer: the customer, system: the app }   # names for actors the frame's users do not list (and for --questions)
critical_ids: "^Q\\d"  # question ids that are critical: their markers and frame questions are listed right after scope
phrases:               # sentence patterns; placeholders {state} {event} {actor} {to} {a} {b} {winner} {reason}
  transition: "In “{state}”, when {actor} chooses “{event}”, the order becomes “{to}”."
  assumed: " (assumed: {id})"   # replaces ASSUMED(<id>) in the rendered text
labels:                # sub-headings and table headers
  acceptance: Acceptance tests
digest:                # the approval digest's fixed words (--digest --profile), same keys as a config's digest
  states: Lifecycle
```

Built-in section ids: `summary`, `problem`, `users`, `goals`, `non_goals`, `use_case_list` (one line
per usecase with its critical scenarios), `use_cases` (each usecase one heading level below the section),
`design_docs` (one line per design doc; left out when the frame lists none, unless marked `always`),
`open_questions`.
To follow a template a team already uses, copy its headings, order and levels into the profile and add
only the sections the checks need that the template lacks (goals with metrics, users). Phrase keys: `transition`, `stay` (a transition back to the same state), `ignored`, `impossible`, `race`, `race_first`, `undeclared`, `unraced`, `assumed`, `unreachable`, `trapped`, `uncovered`, `unknown_actor`.
`fold` names the usecase sub-sections a reader opens only when checking the machine's work —
the impossible declarations and the input matrix are the usual ones; `requirements`, `races`,
`rules` and `acceptance` can be folded too. A folded sub-section is rendered as an HTML
`<details>` block with the label as its summary, which Markdown renderers and wiki importers
show collapsed. Folding changes nothing about what is checked.
A profile for a team that writes specs in another language translates `phrases` and `labels`, and
`digest` for the approval digest (`--digest --profile`, the same keys a config's `digest` takes;
the profile's words win over the config's), so one profile serves the PRD, the questions and the
digest; the IR texts stay in the language they were written in.
[examples/prd-profile.yaml](../examples/prd-profile.yaml) is a complete profile.

Where the rendered Markdown goes (a docs tool, a wiki, the repository) is the project's choice and
not part of the method.

## Authoring loop

The loop an author (or an agent working for one) follows. The same rules as everywhere in ESDD
apply: nothing is invented, and an undecided point is carved in as `TBD` or declared as an
assumption — never filled in silently.

1. **Frame first.** Ask the owner for the problem, the users, the goals with a metric each, and
   what is left out. Write what they say; a goal without a metric gets `metric: TBD`, not a
   plausible-sounding metric. Ask too for the context a reader needs that no field holds, and keep
   it in free sections the profile places: the premises and terms the behavior rests on (what one
   item is, such as a request and its attempts), the effect on other channels or products, and
   the changes to screens that already exist (a renamed button, a new tab in an existing list)
2. **Split into usecases.** One IR per thing that has its own lifecycle (states mode) or its own
   form (form mode). Name the actors with the `users` ids
3. **Draft each IR** from what the owner described ([pipeline.md](pipeline.md) input modes). The
   frame is the spec these IRs are converted from, so each IR's `source.spec` names the frame file;
   there is no separate PRD document until it is rendered. Cells the owner did not talk about stay
   undeclared — the checker will ask about them
4. **Ask what nobody declared.** The checker only closes over what is declared: an event, an
   input or an actor the owner never mentioned produces no finding
   ([usecase-ir.md](usecase-ir.md#inputs-input-axis-matrix--usable-in-both-modes), Limit).
   A review has the prose spec to read for these; an author has only the owner, so ask for them:
   - events similar features usually have: cancel, timeout, network failure, no permission,
     the same operation twice, empty input. A failure of an action belongs to the actor of that
     action, and the same operation twice is a rule
     ([usecase-ir.md](usecase-ir.md#states-mode))
   - a user in `users` who acts in no usecase (`prd-actors` warns), and for each actor, what it can do in each state
   - outcomes the owner gave as internal behavior ("it is saved"): what does the user see?
   - displayed text left abstract ("an error is shown"): the text itself
   - a `non_goals` entry that a usecase's behavior contradicts
   - races across usecases (a cancel against the other side's progress), which an IR cannot
     express: ask anyway and note the limit
   - several causes that lead into one state: does anything later depend on which cause it was
     (a message, a recorded reason)? If so, it is a rule keyed by the cause
   - screens built over the states (a list, a tab, a filter, a count, a notification): what each
     shows, and when an item leaves it

   These are candidates, asked with a proposal like any question
   ([pipeline.md](pipeline.md#questions-and-severity)). A candidate the owner keeps is declared,
   and the checker then asks for its cells. A candidate the owner rejects is written down too: as
   a `non_goals` entry when it is out of scope, or as an `impossible` declaration with the reason
   when it cannot occur. That way the rendered PRD records the decision, and the next reader does
   not ask again. A candidate the owner has not answered yet goes into the frame's `questions`, with
   its id and severity from the question list, so it stays on the open questions instead of being lost
5. **Check** with `--prd`. The findings are the question list. Ask them, or apply a proposed answer
   as an assumption where [pipeline.md](pipeline.md#accept-by-default) allows it. Write an answer
   into the frame or the IR as the behavior itself; which question it answered belongs in the
   answer ledger, not in the text the PRD renders (only `ASSUMED(<id>)` markers stay). Repeat until no
   error is left; an answer that adds an event or a state brings its own candidates and cells
6. **Write the design docs, and link them.** Most features need at least one, so by default continue
   straight into them, against the IRs just checked: one design doc, or one per part when separate
   teams own the parts, such as each API and each client ([pdd.md](pdd.md#writing-a-design-doc)). Skip it only
   when the owner confirms the feature needs no new API, data or limits. The PRD belongs to the spec owner
   (usually product); the design doc belongs to the implementation team (engineering). Written in this
   loop, the design doc is therefore a draft that team takes over: its design choices are proposals
   for the team to review, and only questions about behavior come back to the spec owner
   ([pipeline.md](pipeline.md#questions-and-severity), "Say who decides"). Link each design doc from
   the PRD in two places:
   - in the frame's `design_docs`, so the rendered PRD carries it and the check holds the link to the
     IRs: a design doc an IR took something from must be listed, and a listed one must be read into
     some IR (`prd-design-docs`);
   - where the PRD is published, the way the doc tool links documents (a child page, or a
     parent/child relation), with a title or document type that marks it as a design doc: a review
     judges a linked page by that, so a later review [finds it](pdd.md#finding-the-design-docs).

   The design doc's new rule cases and cells come back as questions in this loop: run steps 4 and 5
   again, on everything the design doc added, until no error is left, before rendering. Step 4
   matters as much as the check: the checker only closes over what the author declared, and the
   design doc's own refusals, limits and timing (a date in the future, a value cleared by an import)
   bring candidates nobody declared. Of its open points with no IR place, the owner's go in the
   frame's `questions`; the implementation team's stay in the design doc's open-point list, so the
   rendered PRD carries only the owner's decisions. List the design doc in the `source.sources` of
   every IR it backs or adds to.

   When the design material is the existing implementation, the consequences it brings are
   proposals, not decided behavior: each one the owner has not stated is a question, or an
   assumption with the code as its basis ([pipeline.md](pipeline.md#input-modes--who-answers-the-questions),
   mode B: no code-derived fact enters the IR silently)
7. **Render** and share the document for review. Comments on it are answers: fold them into the
   frame or the IRs and render again — never edit the rendered document by hand (`--rendered` checks it)
8. **Approve** the IRs ([approval.md](approval.md)) and set `status: approved`; the `--prd` check
   then refuses any open question
