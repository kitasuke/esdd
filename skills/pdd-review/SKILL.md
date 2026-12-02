---
name: pdd-review
description: Read a design doc (technical or product design doc - APIs, data model, limits, review threads) into the UseCase IRs of its feature with ESDD. Takes the observable consequences of its constraints into the IRs, and raises gaps, open threads and disagreements (with the PRD, within the doc, with another design doc of the same PRD, with the implementation, with an assumption) as questions. Runs inside prd-review's round, which owns the checks, the report and the answers. Use when asked to review a design doc, read a design doc into the IRs, or check a design doc against the PRD.
---

# Reading a design doc with ESDD

The method is [docs/pdd.md](../../docs/pdd.md#reviewing-a-design-doc). This skill only runs it. It
reads one design doc into the IRs and hands back; the round (checks, question list, report, answers,
approval) belongs to [prd-review](../prd-review/SKILL.md).

## Started directly

When the operator gives only a design doc, find its PRD: the doc's link or relation to its parent
document, or the operator. Start prd-review on that PRD, passing the design doc's link as one the
operator gave, and stop: prd-review calls this skill back once for the doc, inside its round. A
design doc with no PRD runs through prd-review with the design doc as `source.spec`.

When prd-review calls this skill, skip this section and run the steps below.

## Inputs

prd-review passes these. Ask for any that are missing:

- the design doc, its edit time, and its comment threads, open and resolved
- the PRD (or PRD frame), the IRs of the round so far, and the question ids used so far
- the input mode of the round

## Steps

1. Record the design doc in `source.sources` with its edit time, in each IR that takes something from
   it, and note the time of its newest comment
   ([Versions](../../docs/pdd.md#versions-and-approval-freshness))
2. Sort each statement into spec or implementation detail
   ([What in a design doc is spec](../../docs/pdd.md#what-in-a-design-doc-is-spec)). Keep the
   statements you take, with their locations
3. Map each one to its IR place
   ([From constraints to IR places](../../docs/pdd.md#from-constraints-to-ir-places)). Write the
   observable consequence. The constraint is only the basis, never the outcome text. Keep the
   existing IR order
4. Read each thread by its content, not its resolved flag: a thread whose last comment says the
   change was made, and the body shows it, is settled; a thread about naming or internals is not a
   question; a change that landed in some layers only is a disagreement
   ([Comments](../../docs/pdd.md#comments-and-open-threads))
5. Raise questions for [gaps](../../docs/pdd.md#gaps-constraints-that-say-less-than-they-seem-to),
   [threads](../../docs/pdd.md#comments-and-open-threads) and
   [disagreements](../../docs/pdd.md#disagreements), including an assumption whose basis the design
   doc contradicts and a different constraint another design doc of the round already put on the
   same IR item. Each question gets one proposal, a tier and who decides. Disagreements are always
   must-ask. Ids continue the round's list. A question with an IR place carries its `TBD` there. A
   question with no IR place goes in the report so it is not lost; the spec owner's also go in the
   PRD frame's `questions` when there is a frame, with their id and severity, and the implementation
   team's do not. A design doc with a switch that tightens access is asked about the sessions issued
   before it, which way it falls when its value cannot be read, and the tests and scripts on the old
   path, when it does not say, and every caller that sends the credential is found by searching the
   clients for where they read it, not taken from the design doc; a step that waits for old clients to leave or for a trial stage to pass is asked about when the mechanism that should enforce it (a forced update, a stage gate) does not, read in the code for how it compares versions, whether it can be skipped, and what happens when it fails; a step that removes compatibility code is asked what the server does with old-format input that still arrives, and every sender of a message or API whose format changes is found by searching the code (test stand-ins, command-line tools and scripts included), not taken from the design doc; one that calls another service from inside a request the user has not
   signed in to is checked for each downstream permission under that request's identity
   ([docs/pdd.md](../../docs/pdd.md#writing-a-design-doc), steps 1 and 4). Behavior that rests on a
   thinly documented external API is asked about when the design doc does not say it was tried on the
   provider's test environment; who decides it can be the provider. What the design doc says about
   existing data (a column is empty, a value is never set) is checked against the code that writes it
6. Fill the concerns table ([docs/pdd.md](../../docs/pdd.md#reviewing-a-design-doc)): one row per
   concern, each saying what the design doc does about it, the question that asks it, or `n/a:` and why.
   A design doc's own concerns table is a claim to check, not the answer. A row you cannot fill is a
   question
7. Hand back to prd-review: the questions, the statements taken with their locations, how each
   thread was read, the concerns table, the design doc's version and the time of its newest comment

## Do not

- run the checks, write a report or collect answers yourself; the round does that once for the spec
- copy table layouts, column names or internal calls into the IR
- settle a disagreement yourself, or let code behavior into the IR without a delta and a reverse question
- write into the design doc (a comment or an edit) without the operator confirming the content
