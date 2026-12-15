---
name: test-plan
description: Plan the tests of an approved UseCase IR with ESDD. Takes the method's layer routing as derived and records only the decisions it leaves open (priority, environment, manual cases with their reason, layers left out, what to check where the change also shows), then by default calls the checklist skill to render the checklist and, after the runs, trace it. Use when asked for a test plan, which tests a feature needs, or which observations need a person.
---

# Planning and tracing tests with ESDD

The method is [docs/test-plan.md](../../docs/test-plan.md). This skill only runs its first half: the
plan, written after the IR is approved and before tests are generated. The checklist, the manual
runs and the trace are run by the [checklist skill](../checklist/SKILL.md), which this skill calls
once the plan is clean. Both use the same plan.

## Inputs

Collect these before planning. Ask for any that are missing:

- the approved IR (an IR still in review gets a plan only as a draft: its `ir_version` will change)
- the routing file of the same change, if one exists ([docs/routing.md](../../docs/routing.md)): its
  client work items are where the change also shows
- trace.yaml, if one exists: its `untested` declarations are the nodes that get no test
- the project's testing guideline: which layers it leaves out on which client, and which levels its
  mobile apps use ([docs/generation.md](../../docs/generation.md#every-platform-gets-unit-integration-and-e2e))
- the environments the E2E and manual runs use

## Steps

1. **Start from the method's routing.** Render it from the IR alone; nothing in it needs writing:

   ```bash
   npm run check -- <ir.yaml> --checklist
   ```

2. **Write the plan with only the open decisions**
   ([What a plan holds](../../docs/test-plan.md#what-a-plan-holds-and-what-it-must-not)):
   - `plan` and `ir_version`: the IR's usecase, and its `source.version` followed by each `source.sources`
     version, joined with ` + ` ([test-plan.md](../../docs/test-plan.md))
   - `routing`: the routing file's path, relative to the plan, when there is one
   - `omitted_layers`: the layers the testing guideline leaves out, each with its reason
   - a case only where it adds a decision: priority, the E2E environment, a mobile app's integration
     level, or a manual case with the observation no automated layer can make
     ([Manual cases](../../docs/test-plan.md#manual-cases))
   - `impact`: one entry per routing client work item that shows the change outside the usecase,
     naming it with `work` and saying what to check there, and a case for each. With no routing file,
     write the surface, the basis and the evidence instead
     ([Impact](../../docs/test-plan.md#impact--where-else-the-change-shows))
3. **Declare a node that gets no test in trace.yaml's `untested`**, with the reason, never in the
   plan ([A node that gets no test](../../docs/test-plan.md#a-node-that-gets-no-test))
4. **Check until clean**, including the warns:

   ```bash
   npm run check -- <ir.yaml> --plan <plan.yaml> --trace <trace.yaml>
   ```

   A `plan-redundant` warn means the case repeats the method's routing: delete it, or add the
   decision it was meant to carry. A `plan-coverage` error after leaving a layer out means a node
   lost its only layer: give it another layer it allows, or declare it untested
5. **Call the checklist skill** with the IRs, plans and trace.yaml files. It renders the checklist,
   and after the runs records the manual runs and traces the plan. Say how the checklist is handed
   over (with the plan's summary, or on its own)
6. **When the IR changes**, `plan-stale` fails. Read the IR's diff, review each case on a changed
   node, then set `ir_version`. Nodes the new IR adds need no case unless they need a decision
   ([Tied to one version of the IR](../../docs/test-plan.md#tied-to-one-version-of-the-ir)).
   Then call the checklist skill again to render the checklist from the reviewed plan

## Do not

- write the method's routing into the plan, or steps, expected results or any other behavior
- give "no time to automate" as a manual reason: that case is an automated test not written yet
- search the code for impacted screens again when a routing file exists: name its work item
- exclude a node in the plan, or declare a critical scenario untested
- change `ir_version` without reviewing the cases on the nodes that changed
