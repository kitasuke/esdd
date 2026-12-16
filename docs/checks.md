# Check register

Every check the checker reports has a row here, with the reason it exists. A check costs code,
tests and documentation, and nothing removes it on its own, so a new check needs one of these
reasons ([runs.md](runs.md#changing-the-method)):

| reason | meaning |
| --- | --- |
| method | the check is the method itself: it finds a gap in the spec or a behavior no test confirms |
| input | a file the checker reads is malformed or contradicts itself |
| must-not-slip | it guards something that must not reach a release unnoticed (an approval, a version, a hand edit) |
| recurred | a miss came back after its rule was written; the source column names where |
| unproven | kept for now without a reason above; the next pass retires it or gives it one |

`docs.test.ts` keeps this table and the code in step: a check the code reports without a row here,
or a row for a check the code no longer reports, fails the tests, and a `recurred` row needs a source.
Review the `method` and `unproven` rows when retiring checks: a `method` row is the method, but not
every one of them has found something.

## Register

| check | reason | guards | source |
| --- | --- | --- | --- |
| structure | input | the IR's shape, ids and required fields; text split by a comma in a flow sequence |  |
| exhaustiveness | method | every state × event cell has a stance, so no combination is left undefined |  |
| determinism | method | one declaration per cell, so the IR says one thing |  |
| terminals | method | nothing leaves a terminal state, and one exists |  |
| reachability | method | every state is reachable from the initial state |  |
| escapability | method | every state can reach a terminal (no dead end) |  |
| races | method | two actors' events possible in one state have a declared winner |  |
| paths | input | every scenario path is executable |  |
| coverage | method | every transition is exercised by a scenario |  |
| inputs | method | every input field × condition cell has covers or na |  |
| rules | method | every rule has cases with different expected results, ordering rules both directions |  |
| rule-kinds | method | a rule's kind comes with its property; a never-rule is asked for when races exist |  |
| region | method | an existing screen region the change touches lists its states as an input axis |  |
| server | method | each server check names a declared inputs cell |  |
| outcomes | method | an expected result is a literal a test can check, and a transition that changes nothing is declared ignored |  |
| vocabulary | input | observations exist in the registry the project gives |  |
| pending | method | unanswered question markers are listed, one per question |  |
| assumptions | method | every applied assumption is declared once, with question, proposal and basis |  |
| approval | must-not-slip | an approved IR carries who approved which spec version, and has no open question |  |
| approval-binding | must-not-slip | the committed approved IR is the frozen draft that was approved |  |
| unapproved-tests | must-not-slip | tests read for an IR (results, tags, a tag map) come from an approved one |  |
| bindings-schema | input | the bindings file's shape |  |
| bindings-unique | input | two elements are not addressed the same way |  |
| bindings-events | input | bindings name only events the IR declares |  |
| bindings-usecase | input | the bindings file names the IR it binds |  |
| literal-coverage | method | every outcome literal in the IR is bound to a screen element |  |
| steps-schema | input | the step definitions' shape |  |
| steps-usecase | input | the step definitions name the IR they map |  |
| steps-coverage | method | every IR phrase resolves to a call |  |
| steps-unresolved | method | a phrase nothing can observe yet is listed, not dropped |  |
| steps-given-state | method | a given's state matches the scenario's state at that step |  |
| plan-stale | must-not-slip | a plan decided against an older IR version goes back to review |  |
| plan-schema | input | the plan's shape |  |
| plan-usecase | input | the plan names the IR it plans |  |
| plan-node | input | the plan names only nodes the IR has |  |
| plan-duplicate | input | one decision per node |  |
| plan-layer | input | a layer is one the method knows |  |
| plan-coverage | method | every node left without a layer gets a case or an untested reason |  |
| plan-untested | method | an untested node says why |  |
| plan-impact | method | each impact the change has outside the IR is checked by a case |  |
| plan-manual | method | a manual case says why it cannot be automated |  |
| plan-redundant | method | a case that repeats what another layer covers is flagged |  |
| plan-pending | method | a case waiting on something says what |  |
| trace-uncovered | method | every node is confirmed by a test that ran |  |
| trace-tag | input | a tag names a node the IR has |  |
| tag-coverage | method | every node is tagged in some test before anything runs |  |
| tag-map | input | a tag-map row names a declared test in a file without tags |  |
| trace-owned-by | input | owned_by names nodes the IR has |  |
| trace-untested | method | an untested node in the trace file says why |  |
| trace-usecase | input | the trace file names the IR it traces |  |
| trace-schema | input | the trace file's shape |  |
| trace-failing | method | a node whose only tests failed is reported |  |
| trace-critical | method | a critical scenario is confirmed end to end |  |
| trace-plan | must-not-slip | the results are read against the plan that was decided, not a guess |  |
| trace-nc | method | a test that cannot fail (no negative control) does not count |  |
| trace-race | method | a declared race is confirmed by a test |  |
| trace-rule-kind | method | a rule's kind is confirmed by a test of that kind |  |
| trace-pairs | method | two transitions in a row are walked by a passing scenario, so a bug that needs both is not missed |  |
| prd-structure | input | the PRD frame's fields; every goal has a metric |  |
| prd-pending | method | open markers left in the frame |  |
| prd-actors | method | every actor in the IRs is a user of the PRD, and every user acts |  |
| prd-usecases | input | no usecase is linked twice |  |
| prd-questions | method | an open question has a proposal |  |
| prd-assumptions | method | one assumption id is one decision across IRs |  |
| prd-design-docs | must-not-slip | every design doc an IR rests on is listed, so its edits void the approval |  |
| prd-sections | input | the sections the profile requires are there |  |
| prd-approval | must-not-slip | a frame checked as approved is approved |  |
| prd-rendered | must-not-slip | a committed rendered PRD is a fresh render, never hand-edited |  |
| design-refs | input | the design doc's behavior table names IR items that exist |  |
| design-coverage | method | every constraint in the design doc maps to an IR item |  |
| design-behavior | method | each constraint states what the user observes |  |
| design-open-points | method | open points are listed with who decides |  |
| design-concerns | method | the review report covers every concern row |  |
| routing-shape | input | the routing file's sections are there |  |
| routing-enum | input | values are in the vocabulary |  |
| routing-ids | input | ids are unique |  |
| routing-refs | input | references name existing items |  |
| routing-cycle | input | depends_on has no cycle |  |
| routing-status | must-not-slip | done, in-progress and deferred say which commit, change or decision |  |
| routing-recommended | method | a question carries a recommendation |  |
| routing-verdict | must-not-slip | the verdict agrees with what client work waits for |  |
| routing-split | recurred | the part of a requirement that exists today does not wait for the server | runs put whole requirements behind server work (#118) |
| routing-verification | must-not-slip | an end-to-end run waits for every server and client item |  |
