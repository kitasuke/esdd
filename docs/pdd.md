# Design docs with ESDD

A PRD says what a feature does and leaves out how it is built ([prd.md](prd.md)). The design doc
that follows it (a technical or product design doc: APIs, data model, limits, review threads) says
how. Converting a spec into UseCase IRs, the design doc turns out to be a source of behavior too:
a unique constraint, a length limit or the meaning of an empty request is behavior the user meets,
and often the PRD never states it. This document covers reading a design doc as a spec source
(review) and writing one so that the IRs get what they need from it (authoring).

The IR stays the single source of behavior. A design doc is read in the same conversion as the PRD,
under the same input mode ([pipeline.md](pipeline.md#input-modes--who-answers-the-questions)) and the
same review rounds. The checks this document adds (`--design`, `--concerns`) compare the design doc
with the IR; behavior is still checked on the IR.

## What in a design doc is spec

The test is the one every outcome already passes: **can the user observe it on the screen?**
([usecase-ir.md](usecase-ir.md#two-authoring-principles)). ESDD's scope is the UI behavior of web
and mobile apps ([pipeline.md](pipeline.md#scope)), so an API error matters by what the screen does
with it. Only where an IR declares an API surface (`surface: API` in an outcome) is a client of the
API an observer too.

| Spec: goes into the IR as its observable consequence | Implementation detail: stays out of the IR |
| --- | --- |
| limits a user can hit: lengths, counts, sizes, rates | table and column names, types, indexes |
| constraints with a visible effect: uniqueness, required fields, allowed values | which service calls which, queues, jobs |
| the meaning of a request: an empty list clears, a missing field keeps the old value | caching, retries, batching (unless the user can see stale or duplicated data) |
| order: the order items are shown in, and who can change it | migrations, backfills (except what existing items look like after them) |
| errors the API returns, as far as the screen shows them | internal error codes no screen distinguishes |
| who may do what (permissions) | where the permission is checked |
| values managed outside the feature (by an admin, by hand in the database) and what users see when they change | how they are managed |

The constraint itself never goes into an outcome. "The tag id is unique per note (DB unique
index)" is not an outcome; "a tag already on the note is not offered again" is. The constraint
is the **basis** of that statement: cite it in the assumption's `basis` or in the answer ledger's
`source`, where a reader can trace the behavior back to the design doc.

A design-doc statement that has no visible effect is not a question either; leave it out. When it is
unclear whether it has one (a cache with a five-minute lifetime: can the user see an old value
after saving?), ask.

## From constraints to IR places

| In the design doc | In the IR |
| --- | --- |
| a required field, `min_len` / `max_len`, a size or count limit | a form-mode `inputs` field; its `empty` and `boundary` cells are covered by rule cases whose `expected` is what the user sees at the limit |
| an enum or a fixed set of allowed values | an `option` input, or a rule with one case per value that shows differently |
| a unique constraint | a rule for the same thing twice (the same operation twice is a rule, not a race — [usecase-ir.md](usecase-ir.md#states-mode)): one case per way it can arrive, e.g. the choice is not offered again, or the second save is refused with a message |
| the meaning of a request (replace-all, an empty array, an omitted field) | the outcome or `then` of the scenario that sends it: "saving with no tag selected is allowed, and the note shows no tags" |
| an order (`sorted by created_at`, "in the order received") | a rule or an outcome that says what the user sees first; whether and how the user changes the order is a question if the doc does not say |
| an error response | the failure event of the actor whose action failed, with an outcome that names what is shown (text referenced to its source — [pipeline.md](pipeline.md#running-a-review-round)) |
| a status column | a candidate for `states` only as far as a screen distinguishes it; a status no screen shows is not a state, and a state a screen shows that no status backs is a question |
| a cascade or a foreign key | a candidate event in the usecase that sees the effect: what a note shows when its tag is deleted |
| a permission check | a candidate "no permission" event or rule case |
| values managed outside the feature | a candidate event: the value is disabled, renamed or removed while items use it, and what those items show |
| who and when, as stored (one `created_by` column, the time a row was last written) | what the screen can show: a stored creator cannot back a "last edited by" display, and a time that only some edits update cannot back "sorted by last change" for the others |
| one user action split across separate calls (save the note, then upload its attachment) | a candidate event for the second call failing after the first succeeded, and what the user sees then (a note without its attachment, an empty note) |
| a limit stated only in a diagram note or enforced only by the client | a question to the implementation team: which layer enforces it, and what happens when two tabs or two users get past the client at once |
| a limit only the database has (`VARCHAR(20)`, no `max_len` in the API) | the same layers question: a long value fails as a database error instead of a message; and what the screen shows at the limit |
| an update that uses only the fields it is sent, with no field mask (an empty string or an unset id means "not sent") | a rule case: can the user clear a field they filled? With this design they cannot, so a wrong entry stays |
| an operation the design leaves out (no delete) | a candidate event: what the user does about an item added by mistake |
| a part not built in the first release (reads go straight to the database instead of the API) | for each check the doc places in that part (an organization filter on reads), where the first release makes it instead; a check placed only in the unbuilt part is a layers question |

Each row yields candidates, not answers. A constraint gives the IR its effect only as far as the
doc states that effect; the rest becomes a question with a proposal, under the rules for questions
and the accept-by-default tiers ([pipeline.md](pipeline.md#questions-and-severity)).

## Gaps: constraints that say less than they seem to

A constraint often fixes what is stored and says nothing about how the user gets there. Each such
gap is a question, or an assumption where a basis exists:

- "Attachments are stored in the order they are received" says what order is shown, not whether a
  user can reorder them. Ask, with a proposal (the order cannot be changed; to change it, remove
  and add again), or assume it when a similar feature in the product behaves that way
- "Tags are managed directly in the database" says who adds tags, not what a note shows when its
  tag is disabled. Ask what the note shows, and whether the disabled tag is still offered when
  editing; propose the behavior of the nearest existing screen after checking it
  ([pipeline.md](pipeline.md#running-a-review-round))
- A limit with no message ("max 10 attachments") gives the boundary, not what the user sees at
  it. The cell is covered by a rule case with the text referenced or `TBD`

## Comments and open threads

Design docs carry their review in comments. Read them; they are part of the doc as it stands.

Judge a thread by what it says, not by its resolved flag. Authors often answer a thread, change the
body and leave the thread open, so the flag alone overstates what is open. A thread is settled when
its last comment says the change was made and the body shows that change. A thread about naming or
internal design is not a question for the IR, whatever its flag; sort it like any other statement
([above](#what-in-a-design-doc-is-spec)).

- **A thread whose change landed in some layers only** (the database was made to allow an empty
  body, the API still requires one) is a disagreement within the doc (below), not a settled thread
- **An open thread about behavior** is an open question of the doc. Raise it as a question that references
  the thread, tagged with who decides it (the spec owner for behavior, the implementation team for
  how). If it touches behavior already in the IR, the affected cell's outcome carries the `TBD`
- **A settled thread whose decision is in the doc body** needs nothing more; the body is the source
- **A settled thread whose decision is not in the body** is a decision outside the spec. Record it
  in the ledger under `decisions:` with the thread as its `source`, and ask the owner to write it
  into the doc. Until then it counts only if the run declares the ledger an addendum
  ([pipeline.md](pipeline.md#running-a-review-round))
- **A comment that wants behavior the body or the product does not have** ("users want to post a
  note with only an image") is a disagreement (below), not a suggestion to drop

## Disagreements

A disagreement is a contradiction: must-ask, critical, and never settled by the converter
([pipeline.md](pipeline.md#accept-by-default)). Each question quotes both sides with their locations
and carries one proposal.

| Between | Example | How it is raised |
| --- | --- | --- |
| design doc and PRD | the PRD says a note keeps up to 20 tags, the design doc caps it at 10 | must-ask to the spec owner. A design doc that only **adds** a limit the PRD is silent on is not a disagreement: take it, with the design doc as its source, and ask only if the limit changes what the PRD promises |
| design doc and itself | the database allows an empty note body, the API requires `min_len = 1` | must-ask: "can a note be saved without text?" The proposal is what the user meets today (the stricter layer at the boundary they reach), but the answer decides which layer is wrong |
| design doc and another design doc of the same PRD | the API's design doc caps the list at 50 items, the web client's lays out pages of 60; or the API's returns an empty list on failure while the mobile client's shows an error for it | must-ask, quoting both docs. The proposal is what the user meets where the two parts meet (the stricter part at the boundary). Who decides is the owners of both docs, or the spec owner when either side changes what the PRD promises |
| design doc and a comment on it | a thread asks for image-only notes, the body requires text | must-ask, referencing the thread |
| design doc and the existing implementation (mode B) | the shipped screen accepts text only, the design doc allows image-only notes | the mode B rule: a recorded delta and a reverse question; the code's behavior never enters the IR silently |
| design doc and a design file | the design doc returns tags sorted by name, the screen design lists them in the order added | must-ask, or a question about which source owns the order |
| design doc and an assumption's basis | an assumption shows "last edited by" the way an existing screen does, and the design doc stores only the note's creator | must-ask: the assumption leaves the list, because the design cannot back it. Re-check every assumption whose basis is an existing screen against the design docs once they are read |

**A stale source is not a disagreement about behavior.** When one source records a later, dated
decision (a field table noting "v2 adds *unspecified*, removes *moderate*") and the other still shows
the old one, take the later decision as an assumption with that note as its basis, and ask that the
stale doc be updated. Without such a record, which side is later is itself the question: must-ask.

The design doc does not outrank the PRD, nor the other way around. Who decides is the owner of the
behavior, and each answer is written back where it belongs (the PRD or the design doc) or recorded in
the ledger.

## Versions and approval freshness

An IR converted from a PRD and design docs has several sources, and each one can change after
approval. `source.spec` and `source.version` hold the PRD (or the PRD frame) and its edit time.
Every other source goes in `source.sources` with its own link, version and label
([usecase-ir.md](usecase-ir.md#common-header)): each design doc with its edit time, a design file,
and in mode B the implementation with its commit. Keep the input mode in `source.version`:

```yaml
source:
  spec: "https://example.com/specs/notes-tags"
  version: "2026-10-20T09:00Z (mode B)"
  sources:
    - { spec: "https://example.com/design/notes-tags", version: "2026-10-22T14:10Z", label: design doc }
    - { spec: "https://example.com/repo", version: "commit 4f2c1a9", label: implementation }
```

The checker validates the list, `--approved` requires a version for every entry, and the digest
shows each source with its version, so the approver sees what the approval covers.

The approval conditions in [approval.md](approval.md#binding-the-approval-to-one-exact-ir) apply to
every source: before counting an approval, re-read the edit time of `source.spec` and of each entry
in `source.sources`, and treat an edit to a
design doc exactly like an edit to the PRD. If any source changed after the version the IR was
converted from, the approval is void and review starts again from that change. Many doc tools do
not change a doc's edit time when a comment is added, so also look for threads opened since the
conversion; a new thread on behavior is a new question before approval.

## Finding the design docs

A review starts from the PRD, and the design docs that belong to it are linked from it, link to it,
or both. A feature often has several, one per part an implementation team owns (each API, each
client), so finding one does not end the search. Look before converting, because a round that
misses a design doc misses the constraints only that doc states:

- **The PRD frame's `design_docs`**, when the PRD is written from a frame ([prd.md](prd.md#the-prd-frame)):
  the check keeps it in step with the IRs, so it is the first place to look
- **Every link in the PRD body**, not only the ones under a "design" heading: child pages, links
  and mentions. Judge each by the page it points to (its title or document type), not by the link
  text, which is often just "design"
- **Pages that link to the PRD.** A design doc often names its PRD in its header while the PRD never
  links back, most of all when several teams each write one. Search the doc tool for pages that
  contain the PRD's link or id, and judge each by its title or document type: a page that only
  discusses the PRD (minutes, a ticket, a survey) is not a design doc
- **The project's design area.** A project template often creates a placeholder design page per
  part (one per API, one per client) under the same parent as the PRD, and a team often keeps its
  own design pages in a tree of its own there; neither may link to the PRD. List the pages under
  the PRD's parent and read the filled ones as design docs. A placeholder still in its template
  form is not read; the report names it as unfilled, so everyone sees which parts have no design
  yet. In one trial, eight placeholders and a team's design tree were all missed by the backlink
  search, which found nothing
- **Fields that relate documents**, when the doc tool keeps PRDs and design docs in one database
  with a parent/child relation. Find the field by what it relates, not by an exact name: names drift
  between the template and the live database
- **Links the operator gives**

Count the same doc found twice once. Skip a page that is still linked but deleted or merged into
another doc (its title or status says so, or its body is empty), and say in the report which pages
were skipped and why.

**No design doc found: a PRD-only round.** Nothing in this document applies, and the round runs as
[pipeline.md](pipeline.md#running-a-review-round) describes. **One or more found: one round for
the PRD and all of them.** The design docs are read with the steps below inside that round, so the
spec has one question list, one answer ledger and one report. A design doc with no PRD runs the
same round with the design doc as `source.spec`; the PRD row of [Disagreements](#disagreements)
does not apply.

## Reviewing a design doc

The steps a reviewer (or an agent working for one) follows for each design doc
[found](#finding-the-design-docs). The input mode, the review rounds and the approval are
unchanged; these steps add what is specific to a design doc.

1. **Collect the sources.** The PRD, every design doc, their comment threads, and each source's
   edit time. Declare the input mode. Record the PRD in `source.spec` / `source.version` and every
   other source in `source.sources` from the first draft
2. **Sort each statement** into spec or implementation detail with the table above. Keep a list of
   the statements taken, each with its location in the doc, as the basis for the questions
3. **Map** each spec statement to its IR place (constraints table). Where the IR already exists,
   add rule cases, input cells and candidate events to it, keeping its order
   ([approval.md](approval.md#updating-an-approved-ir)); otherwise draft the IRs from the PRD and
   the design doc together. With several design docs, compare each statement with what the docs
   read before it already put in the same IR place: a different constraint on the same item is a
   [disagreement between design docs](#disagreements), not a second answer
4. **Raise questions** for gaps, open threads and disagreements, each with a proposal, a tier and
   who decides. Ids continue the PRD's question list, so one list covers the spec. A question that
   has an IR place carries its `TBD` there, so the checker tracks it. A question with no IR place
   yet (a candidate event nobody declared, a cache the user may see, a thread about another actor)
   produces no finding, so it is easy to lose. One for the spec owner goes in the PRD frame's
   `questions` when there is a frame, so it stays on the rendered open questions
   ([prd.md](prd.md#the-prd-frame)), or else in the report under a note-tier id; one for the
   implementation team goes in the report and the design doc's open points, not in the frame. A decision found in a resolved thread goes in the ledger
   under `decisions:` as well as on the list
5. **Hand back to the round.** The checks, the report, the answers and the re-reviews are the
   PRD's round ([pipeline.md](pipeline.md#running-a-review-round)), not a second one: the design
   doc's questions go on the same list, its ids continue it, and its answers go in the same ledger.
   The report adds, per design doc, its version and the time of its newest comment, the statements
   taken with their locations, how each thread was read, and the [concerns table](#writing-a-design-doc)
   filled from the doc under review (`npm run check -- --concerns <report.md>` checks that every
   concern has a row and an answer, and that every id an answer cites is on the report's question list). A row the doc gives no answer for is a question. With several design docs, it also
   lists the IR items that no design doc backs or names as left to another part: a gap between the
   parts that no single doc shows
6. **Before approval,** re-read every source's edit time and look for threads newer than the newest
   comment recorded at conversion ([Versions](#versions-and-approval-freshness))

[examples/order-cancel.design.md](../examples/order-cancel.design.md) is a design doc for the
order-cancel example, and [examples/order-cancel.design-review.md](../examples/order-cancel.design-review.md)
is its review: the statements sorted, the question list, and the IR it produced
([examples/order-cancel.design-review.usecase.yaml](../examples/order-cancel.design-review.usecase.yaml)).

## Writing a design doc

The PRD procedure ([prd.md](prd.md#authoring-loop)) writes the PRD from the IRs so the checker's
questions are answered while it is written, and by default goes on to draft the design doc and link
it from the PRD (its step 6). The design doc stays the implementation team's: a draft started from
the PRD loop is handed to that team, and the design choices in it are proposals until the team takes
them. A design doc written against the IRs does the same for
the questions above: **every constraint is written together with its observable consequence**, so
the IR takes the consequence and no reviewer has to infer it.

**One design doc, or one per part.** A feature that changes several parts (an API, a mobile client,
a web client) can have one design doc with a section per part, or one design doc per part. Follow
how the parts are owned and reviewed: one team that owns and reviews them all writes one doc;
separate teams each write their own, in their own template. A part the feature does not change
needs neither a doc nor a section. Either way, each part's rows are written against the IR items it
changes or enforces, the IR items it leaves to another part are named (step 1), and every design
doc is linked from the PRD. With a doc per part, **each IR item gets its rows in one doc**: the doc of
the part that decides the outcome (the service that refuses, not the client that shows the refusal).
The other docs name that doc for it instead of writing a row. Two docs with rows for one item count
it twice in coverage, and when their constraints differ, nothing shows it as a disagreement. This is
for parts stacked on each other (a service and the client in front of it). Parts that build the same
behavior side by side (two mobile clients, a mobile and a web client) each keep their own rows, and
coverage is counted per part: in one trial, sending a mobile client's items to the other left that
client's doc with no row for what its own build has to hold. An item can also carry two results
that different parts decide (which addresses can be chosen, decided by a service, and whether the
choice opens on the same screen, decided by the client): each part writes a row for its own result
against the same item. Results are separate when different parts decide them; the decision itself
(whether an order can ship) and the behavior that follows from it (the screen that shows the refusal)
are separate rows when different parts own them, so one item may be split over three parts.

**A design written before the PRD.** A team often has a design of its own already, written before
the PRD or before its last revision. The PRD owns behavior, so sort each difference by whether the
PRD decides it, not by which document is newer. Sort only differences confirmed in the design's text;
one inferred from it (what the design probably does) is an open point for the implementation team,
proposing to check and align. Read whether the PRD decides from the IR item, per topic rather than
per cell (one cell can hold an open question on one topic and a stated behavior on another), not from
the PRD's text:
the IR is the PRD as converted, and a sentence that only points elsewhere ("same as section 2") or a
place where two pages disagree is already an assumption or a question there. Take the first that
applies:

1. the IR item is an assumption: its basis is gone, so ask it again under a new question id, the way
   an answer round does when an answer contradicts an accepted assumption. The marker becomes the new
   question's, the assumption's declaration leaves the IR (left there, it reads as settled), and the
   assumption keeps its id in the question list and closes with the new question's answer. The new
   question names both options, and proposes the one with the stronger basis: what the PRD names,
   then a dated decision, then an undated or older one
2. the IR item is an open question: add the design's choice to that question's proposal and basis
   instead of raising a second question. The owner still decides. When the design goes the other way
   from the proposal, keep the proposal and record the contradiction in the basis
3. the IR item states the behavior: the design changes. It is an open point for the implementation
   team, proposing to follow the PRD, and goes back to the owner only when it cannot
4. no IR item covers it: it is new behavior (step 2), its severity set like any other question's

Treat the team's design as the source per owner: a part whose owner has no design of their own gets a
full doc even when another team's design mentions it, and a design that cannot be read (no access)
cannot be the source, so that part is written in full and the doc says why.

When the team's own pages disagree with each other, take the newer statement and note the
disagreement as an open point for the team. Newer means the date of the decision when the page dates
it, and the page's edit time only when it does not: a page edited last can still carry the older
decision.

In one trial, a team's design was two months older than the PRD and differed from it in eight places:
five the PRD had decided, two it already asked about, and one an assumption.

**A sister feature's design.** When the PRD names a sister feature that shares a mechanism with
this one, or says the two take data in the same way, read that feature's design doc before writing.
Start from the parts it already decided (how an organization is resolved, where files are placed,
the names of settings, processing only the records not yet handled) and reuse them. A part this
design builds differently says why, among the alternatives. In one trial, the PRD said the fetch
mechanism was shared with a sister integration; the draft did not read that integration's design
and invented its own file location and organization lookup, where the team's design reused both.

The design doc stays a document in the team's own template; nothing renders it. What the method
adds is one section and a few rules:

**The behavior section.** One table, one row per constraint that the user can observe:

| Constraint | Enforced at | What the user sees | IR |
| --- | --- | --- | --- |
| a tag appears once per note | DB unique, API 409 | a tag already on the note is not offered again | RULE-002 |
| an empty tag list removes all tags | API | saving with no tag selected is allowed; the note shows no tags | SC-004 |
| note text is 1 to 2000 characters | API, client | the save button stays disabled while the text is empty | `body×empty` |
| a note keeps at most 10 attachments | API | proposed: the attach button is hidden at 10 (O2) | none yet: `attachments×boundary`, `TBD(O2)` |

A row whose consequence is not in any IR carries the proposal, marked `proposed:` with its open
point, and "none yet" in the IR column with the place the answer will go. When the answer's place
can be added now (a rule case with the open question's marker), add it and name it in the IR column
as an added case; "none yet" is for what has no place yet (another screen, a new state). Mark
`proposed:` only on the author's own choices, not on rows copied from an existing design. The IR
column lists the items exactly (no "…"): cells as `STATE×event` or `input×condition`, rule cases by
their input, not their index. Coverage counts input cells, rule cases no scenario covers, and
state × event cells, `impossible` ones by cell; cells that cannot occur only because the screen is
not open are listed as a set below the table rather than as rows. Below the table, list the
constraints that got no row and why ("the API refuses a caller who does not own the note; the
screen lists only the user's own notes, so it cannot reach that"), so a reviewer does not ask again.

**The concerns section.** Some risks get past a design because nobody asked about them, and a rule
written about each one did not stop the next draft from missing it: in a run of nine fixed cases
([runs.md](runs.md#a-regression-set)), drafts and reviews that had read those rules still missed one
or more of them in five cases (the race on a counter, the identity of an anonymous call, the
leftovers of a lost response, the errors a provider does not document, which environments allow a
test value, the glossary). A later draft drew a map overlay once and missed that the map is rebuilt
under it, which a review of the same feature caught. Another draft and its review both gave a job run
by a one-minute schedule a 58-second run, and the scheduler skipped every other run. A review of a migration took the doc's "only the calling component
may call this" at its word, while that component passed the signed-in user through, so the check refused
every call; the concern once asked only about calls with no signed-in user. So the doc answers each one in a table,
one row per concern, and the check refuses a missing row:

| Concern | Answer |
| --- | --- |
| Concurrent requests | two requests at once against a count, a limit or a unique value: what serializes them |
| Downstream identity | each call one component makes to another inside a request: whose identity the callee sees (the signed-in user passed through, the calling component, or none when nobody is signed in), and whether the callee's permission check accepts it |
| Lost responses | the other side did the work but the response never came: what is left, and how it is repaired |
| Undocumented errors | an external service returns an error its documentation does not list |
| Tightening switches | a switch that tightens access: what was issued before it, the side it falls to when it cannot be read, the environments that allow test values (listed as allowed, not only production refused), and every caller that sends the credential (screens, scripts, tests, other services), found by searching the clients for where they read it rather than taken from the design doc; and when a step of this or any migration waits for old clients to leave or for a trial stage to pass, whether the mechanism (a forced update, a stage gate) really enforces it: how it compares versions, whether users can skip it, and what happens when it fails; when a step removes the compatibility code, what the server does with old-format input that still arrives and how it is counted; and every sender of a message or API whose format changes, found by searching the code (test stand-ins, command-line tools and scripts included) rather than taken from the design doc |
| Done once | an action done once (draw, subscribe, register, fetch and keep): what rebuilds or clears the thing it acts on (a screen, a map, a connection, a cache), and what does it again |
| Periodic jobs | a job that runs on a schedule: how long a run lasts against the interval (a scheduler skips or overlaps the next run), and what a failed run leaves until the next one |
| Terms | the names and wording, checked against the project's glossary |

An answer is the decision, the rows and open points that settle it, or `n/a:` and why. A team adds or
renames concerns in the configuration (`designDoc.concerns`); an empty list turns the section off.

**The check.** The behavior table and the open points have a fixed shape, so `--design` checks them
against the IRs the doc folds into, instead of a reader:

```bash
npm run check -- --design <design-doc.md> <ir.yaml> [<ir.yaml> ...]
```

- the behavior section exists, its table has the four columns, and no cell is empty
- every reference in the IR column (`STATE × event`, `input×condition`, race `STATE`, a rule or
  scenario id) is in the IRs and written in full, not with "…". A row whose IR column starts with
  "none yet" names a place that does not exist yet, so it is not resolved
- a `proposed:` row and a "none yet" row name the open point that decides them, and every open point a
  row names (`(O2)`, `TBD(O2)`) is in the list
- each open point has a unique id, a proposal and who decides
- the concerns section has a row for every concern, each with an answer, and an `n/a:` answer gives
  its reason; an open point an answer names is in the list
- (warn) an IR item with no row that the doc does not name elsewhere, as left to another part or as
  getting no row

The doc stays in the team's template: the check reads only the two sections. A team that names them in
its own words (the headings, the open points table's columns, the `proposed:` and "none yet" markers,
the shape of an open point id) sets them in the configuration (`designDoc`, [src/config.ts](../src/config.ts)).
A project whose IRs carry ids the core model does not (its own item ids) passes them to `checkDesign`
as extra references. Unique ids across several design docs of one PRD, and whether a row's
consequence is right, stay with the reviewer.

1. **Start from the IRs.** Compare the PRD pages' versions with those the IRs were converted from.
   When the PRD is newer, update the IRs first (a review round). If that cannot happen now, write
   against the IRs' version, say so in the doc, list the differences noticed in the newer PRD as
   notes rather than questions, and mark the rows they will change. Read the IRs (approved or in review) and the PRD. List each rule, input
   cell, outcome, race and impossible cell that this design changes or enforces; each needs at
   least one row. Races and impossible cells are often what a lock or a refusal in the design is
   for. Name the IR items this design leaves to others (another service, another team's screen),
   so the list is visibly complete. An item nothing in the design backs (the list shows a status
   the list response does not carry) is a gap in the design: the author fills it before review; it
   is not a question for the owner. When the fill reuses an existing type or API, check how the
   client reads it (one item or a list): a field added to a type the client can only read as a list
   sends every row when one is needed. A precedent is a basis only if it is read the same way.
   When an item relies on an existing path, check that the path keeps the value. A path that only
   overwrites one column (a timestamp per kind) cannot back a history list, a count or a breakdown:
   each new send replaces the last. Every kind the items need history or a count for is written to
   the same record, including kinds that keep arriving through an older path. In one trial, a draft
   counted the fixed messages sent through an existing call toward the send history and the
   fixed-versus-free breakdown, but that call only overwrote a timestamp; the team's design wrote
   the fixed messages into the new table as well.
   A design that finds a record by a value (a person by a license number, a transaction by an
   external id) lists every place that already stores the value and checks which of them can be
   searched (an indexed column, or encrypted data that cannot be) before choosing. The same value
   often lives in more than one component. In one trial, a draft chose an encrypted, unsearchable
   copy and missed an indexed table elsewhere that the team's design used.
   A design that promises the same value as an existing calculation (a screen that shows the
   figure a payslip uses) reads every implementation of that calculation, not a sample: when the
   rule is implemented per tenant, find every place that builds the output and read each one. Write
   a table from each implementation to the new value, and make a comparison on real, closed data the
   condition for release, once for each implementation whose rule differs; tests on fixtures only
   check the implementations the author read. In one trial, a draft read some of eight per-tenant
   implementations, wrote that one rule held for every tenant, and missed the one tenant that kept
   part of the value out of the total; the team's design had the per-tenant table and gated the
   release on a comparison with the real output.
   A design that calls another service from inside a request the user has not signed in to yet (a
   sign-in step that sends an email) checks each permission downstream against that request's
   identity: the caller's identity travels with the call, so what the calling service may read does
   not decide it. When the anonymous identity is refused, the design says which identity it calls
   as. In one trial, a draft sent the sign-in email through a service that could not read the
   recipient's address for an anonymous request, so every send would have been refused; the team's
   design had covered this from its first version.
   A behavior that rests on an external API whose documentation is thin (what registering, updating
   or deleting returns, the length and format a value may take, what sending the same thing twice
   does, the type of a returned id, which errors exist) is not settled until it has been tried on the
   provider's test environment with realistic values. Until then it is an open point for the
   provider, with how to check it (the values to send and the response to look at). An external
   error message can echo back the values that were sent, so the design masks them before they reach
   logs and traces. In one trial, both the drafted design doc and the review of the team's earlier
   version missed a length limit, a phone number format, an undocumented error code, a repeated
   registration that returns the existing id, and error messages that carry phone and license
   numbers; the team found all of them on the provider's test environment and changed the design.
   Check also that a decision this part makes has its own event in the IR. When the IR folds the
   answer into the user's event (`tap_checkout_ok`, `tap_checkout_refused`, both by the customer),
   no row can name the cells this part backs. The split ([usecase-ir.md](usecase-ir.md), "A decision
   another part makes is its own step") changes the IR's shape, so the design doc proposes it as a
   question for the owner and does not make it; write the rows against the split IR
2. **Write the consequence with each constraint.** For every limit, uniqueness, request meaning,
   order, error and permission in the design, add its row. When the design is read from the existing
   implementation, a consequence it supplies is still a proposal until the owner states it: a
   question, or an assumption with the code as its basis, never an outcome written as decided. A constraint with no visible effect gets
   no row. A row whose consequence is not in any IR is new behavior: it goes back to the PRD owner
   as a question, and the design doc does not decide it alone. The other way round, when the
   design cannot back what an IR item says (one stored creator, an IR that shows "last edited
   by"), change the design so it does; that is the author's call. Ask the owner only when backing
   it would cost more than the behavior is worth, and then propose the behavior the design can back
3. **Agree the layers.** Each row names every layer that enforces it (database, API, client). Where
   the layers differ (the database allows what the API refuses), the row says which one the user
   meets and why the other differs, or the difference is an open point
4. **Cover what changes outside the feature.** Values managed by hand or by an admin, migrations of
   existing items, deletions that cascade: a row each for what users see when they happen. A switch
   that tightens access (a second factor made mandatory, a permission narrowed) gets a row or an open
   point for each of three things: what happens to sessions, tokens and credentials issued before it
   (and when and how they stop working, if they keep working); which way it falls when its value
   cannot be read (and how that window is watched, if it falls open); and what happens to existing
   tests, scripts and test accounts that use the old path. The callers are found by searching the
   clients for every place that reads and sends the credential (screens, scripts, tests, other
   services), not taken from the design doc's list: in one review, the design doc named the main
   requests but missed the login screen's own request and a separate set of routes. In one trial, both the drafted design doc
   and the review of the team's earlier version missed the first two; the team added them during
   implementation
5. **Keep open points in one list.** One per unit of work rather than per row, each with a proposal and who decides, in the doc rather than
   only in comment threads, and each resolved thread's decision written into the body. Ids are
   unique across the design docs of one PRD: the owner's points continue the PRD's question ids, and
   the implementation team's continue from the last id the other design docs use, so one id names one
   point when there is a doc per part. `--prd` checks the ids across the PRD's design docs that are local
   files, and that an implementation team's point is not in the frame's `questions`
6. **Fold into the IRs and check.** Add the rows' consequences to the IRs, list the design doc in
   the `source.sources` of every IR it backs or adds to, with its edit time, and run the checker. An
   open point with an IR place goes there as a `TBD`; one with no IR place goes in the PRD frame's
   `questions` when the owner decides it, and stays in this doc's open points when the
   implementation team does ([Reviewing](#reviewing-a-design-doc), step 4). The new rule cases and cells bring their own
   questions; answer them in the doc and the IRs, then ask for approval. A design doc drafted from
   the PRD's loop ([prd.md](prd.md#authoring-loop), step 6) hands these back to that loop instead,
   so the PRD and the design doc are checked and approved together. Folding into an approved
   IR changes it, so it needs approval again ([approval.md](approval.md#updating-an-approved-ir))

**What the checks do not see.** The checker and a design-doc review stop at behavior the user can
observe. The shape of an API, how much data it returns, its performance and its running cost are
outside the IRs, so a poor choice there passes every check. The open points the implementation team
decides therefore carry candidates, not decisions: write them as proposals, and have the
implementation team read them before approval. In one trial, a drafted design doc proposed adding a
field to a type the client can only read as a list, which returns every item's data when one is
needed; the human-written design doc had rejected exactly that option, and the review passed it on
unchanged.

[examples/order-cancel.design-authored.md](../examples/order-cancel.design-authored.md) is a design
doc written this way from the same decisions as the reviewed one, and
[examples/order-cancel.design-authored.usecase.yaml](../examples/order-cancel.design-authored.usecase.yaml)
the IR it folds into. Its open points land in the same IR places the review's questions did
