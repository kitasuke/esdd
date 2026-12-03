---
name: pdd-author
description: Write a design doc (technical or product design doc) against the UseCase IRs of its feature with ESDD, so that each constraint (limit, uniqueness, request meaning, order, error, permission) is written with its observable consequence and an IR reference, layers agree, and open points are one list with proposals. Use when asked to write or draft a design doc for a feature that has a PRD or IRs; prd-author also calls it, by default, after the PRD's IRs are checked.
---

# Writing a design doc with ESDD

The method is [docs/pdd.md](../../docs/pdd.md#writing-a-design-doc). This skill only runs it. The
design doc keeps the team's own template. The method adds one behavior section and a few rules.

The design doc belongs to the implementation team (engineering); the PRD belongs to the spec owner.
When [prd-author](../prd-author/SKILL.md) calls this skill, the result is a draft for that team: its
design choices are proposals for them, and only behavior questions go back to the spec owner, through
the PRD's loop. Link the finished doc from the PRD (prd-author's step 5).

## Inputs

- a design the team already wrote, if any: sort each difference confirmed in its text by what the IR
  item is (an assumption, an open question, a stated behavior, or nothing), per topic; an inferred
  difference is an open point to check
  ([docs/pdd.md](../../docs/pdd.md#writing-a-design-doc), "A design written before the PRD")

- a sister feature's design doc, when the PRD names one that shares a mechanism: start from the
  parts it decided and reuse them, or say among the alternatives why not
  ([docs/pdd.md](../../docs/pdd.md#writing-a-design-doc), "A sister feature's design")
- the PRD (or PRD frame) and the feature's IRs, approved or in review
- the design decisions the author has made so far: schema, API, limits, management of values
- the team's design-doc template, if one exists
- the parts this doc covers: all of them with a section each, or one part when separate teams own the
  parts and each writes its own doc (one API, one client); then also the IR items the other docs cover

## Steps

1. Compare the PRD's versions with the IRs'; when the PRD is newer, update the IRs first, or write
   against the IRs' version, say so, and mark the rows the newer PRD will change. Read the IRs and list each rule, input cell, outcome, race and impossible cell this design changes
   or enforces. Name the IR items it leaves to others. An item nothing in the design backs is a
   design gap: fill it before review, do not ask the owner. A fill that reuses an existing type or
   API: check whether the client reads it as one item or a list. An item that relies on an existing
   path: check that the path keeps the value; one that only overwrites a column, or a file at the same path, cannot back history,
   counts or breakdowns, so write every kind that needs them to the same record. A lookup by a value:
   list every place that stores the value and check which can be searched before choosing. A value
   that must equal an existing calculation: read every implementation of it (per tenant too), map
   each to the new value, and gate the release on a comparison with real data for each distinct rule. A call
   to another service from inside a request the user has not signed in to: check each downstream
   permission against that request's identity, not the caller's. A behavior that rests on a thinly
   documented external API: settle it only after trying it on the provider's test environment with
   realistic values, keep it an open point for the provider until then, and mask the values an
   external error message echoes back before logging it. A decision this part makes that the
   IR folds into the user's event: propose the split as a question for the owner; do not reshape the
   IR here ([docs/pdd.md](../../docs/pdd.md#writing-a-design-doc), step 1)
2. With a doc per part, write an IR item's rows only in the doc of the part that decides its outcome;
   the other docs name that doc. Parts that build the same behavior side by side (two clients) each
   keep their own rows. For each constraint, write a row in the behavior section: the constraint, where it is enforced,
   what the user sees, and the IR reference. A constraint with no visible effect gets no row; list
   those below the table with the reason. When the design is read from the existing implementation,
   a consequence it supplies is a proposal until the owner states it: a question, or an assumption
   with the code as its basis ([docs/pdd.md](../../docs/pdd.md#writing-a-design-doc), step 2).
   That includes text copied from the existing screen (a toast, a label): an assumption with the file
   as its basis, never a literal in an outcome without one
3. A row whose consequence is in no IR is new behavior. Ask the PRD owner, with a proposal. Do not
   decide it in the design doc: the row says `proposed:` with the open point, and "none yet" in the
   IR column. When the design cannot back an IR item, change the design; ask the owner only if
   backing it is not worth the cost, with the behavior the design can back as the proposal.
   When the design does one of these, check the item before proposing:
   - **Copies an existing operation**: read the sibling operations that change the same thing (the
     same table or screen). An audit log, a permission check or a lock they have goes into a row or
     an open point even when the copied one lacks it. What the copied operation's response shows on
     screen (a warning, a summary, a refetch) is copied too, or the design says why not
   - **Adds a section or a table to a screen**: read the project's UI guide for that screen area
     first and follow its placement rules, also when copying another design doc's layout
   - **Depends on an external service**:
     - Before a behavior becomes "confirm with the provider", read what the repository already
       has: a vendored copy of the provider's schema or SDK (its descriptions often say that the
       same value updates the existing record, or which id format is accepted), and every
       component that already integrates with the service, both the code that calls it and the
       code that receives its webhooks
     - Look outside the repository too: search the team's design docs and tickets by the
       provider's name, and read other teams' designs for the same provider, including ones not
       built yet (a shared client and token store, a table mapping external ids to internal ones,
       a local fake)
     - Reading records already in the external system: read a few real ones through an available
       connector before fixing their format, starting with the PRD's examples
     - Re-fetching external records and upserting them: name the unique key and the field that
       decides a row's kind, and ask the provider whether that field can change for the same
       external record; if it can, dedupe by the external id across kinds
4. Where layers differ (the database allows what the API refuses), say which one the user meets,
   or list it as an open point
5. Add rows for what changes outside the feature: values managed by hand or by an admin,
   migrations of existing items, cascading deletes. When the design does one of these, add each
   item as a row or an open point. "Every" means found by searching the code, not taken from the
   PRD or the design doc:
   - **Tightens access**: the sessions and credentials issued before the switch, which way it falls
     when its value cannot be read, the tests and scripts on the old path, and every caller that
     sends the credential (search the clients for where they read it)
   - **Changes a message or API format**: every sender (test stand-ins, command-line tools and
     scripts included), and what the server does with old-format input once the compatibility code
     is gone (drops, refuses or takes it with defaults) and how that is counted
   - **Has a step that waits for old clients to leave or for a trial stage to pass**: read the
     mechanism that should enforce it (a forced update, a stage gate): how it compares versions (equal, or at least),
     whether users can skip it, and what happens when it fails. When nothing enforces the step,
     propose a design that keeps working while old clients remain
   - **Removes rows, marks them deleted or adds a state**: every place that inserts rows into that
     table, and every reader that gives a missing row a meaning (a set built from existing rows, an
     inner join, a create-if-missing branch, a write that fails on not found). A new state or kind
     value also needs every list that mirrors the allowed values (analytics model tests, GraphQL
     and protobuf enums, fakes, display maps)
   - **Makes an element clickable, or adds one that looks the same**: every existing test and test
     helper that reads state from that element's presence, count, test id or role; fix them or give
     the new element its own marker
6. Keep open points in one list, each with a proposal and who decides. Ids are unique across the
   design docs of one PRD (continue the PRD's question ids for the owner's points, and the other docs'
   ids for the implementation team's)
7. Fold the rows into the IRs, list the design doc and its edit time in the `source.sources` of every
   IR it backs or adds to, and check:

   ```bash
   npm run check -- <ir.yaml> ... --questions
   npm run check -- --design <design-doc.md> <ir.yaml> ...
   ```

   `--design` checks the doc itself: the behavior table's shape, that its IR column resolves in the IRs,
   that proposed and "none yet" rows name an open point in the list, the open points' ids,
   proposals and deciders, and the concerns table (one answered row per concern). Fix every error. A coverage warning is an IR item with no row that the doc
   does not name as left to another part or as getting no row

   An open point with an IR place goes there as a `TBD`. One without stays in this doc's open-point
   list when the implementation team decides it, and goes in the PRD frame's `questions` (with its id
   and severity) when the spec owner does. Answer what the new cells bring, in the doc and the IRs,
   then ask for approval ([docs/approval.md](../../docs/approval.md)). Folding into an approved IR
   needs approval again. When prd-author called this skill, skip the checks and the approval here:
   hand the IR changes and the open points back, and the PRD's loop checks them with the PRD and
   approves once

## Do not

- invent a consequence the author did not state. Leave it as an open point
- put the constraint itself (a column, an index, a status code) into an IR outcome
- present a proposal for a point the implementation team decides as a decision. The checks stop at
  observable behavior, so API shape, data size and performance are left for that team to review
  ([docs/pdd.md](../../docs/pdd.md#writing-a-design-doc), "What the checks do not see")
