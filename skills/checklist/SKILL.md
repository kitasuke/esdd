---
name: checklist
description: Render the checklist of a clean ESDD test plan for the people who run the manual cases and impact checks, record their runs, and trace the plan against what ran. Takes the plan as test-plan left it and decides nothing the plan decides. Use when asked for the checklist, what to check by hand before a release, a sheet to run the manual checks from, to record the manual runs, or whether the planned tests ran. test-plan calls it by default once the plan is clean.
---

# Rendering the checklist and tracing the runs with ESDD

The method is [docs/test-plan.md](../../docs/test-plan.md). This skill runs its second half: the
checklist, the manual runs and the trace. The plan itself (priority, environments, manual cases,
layers left out, impact) is written by the [test-plan skill](../test-plan/SKILL.md), which calls this
one when the plan is clean, the way prd-author calls pdd-author.

The two are split because they change at different times. The plan changes when the IR changes. Who
runs the checklist, where, and how its runs are recorded change with each release.

## Inputs

Collect these before rendering. Ask for any that are missing:

- the IRs, and for each its plan and trace.yaml. With no plan, run test-plan first: this skill writes
  no plan
- how the checklist is handed over: one document with the plan's summary, or the checklist on its own
  next to the plan. Both are views of the same rows and tags; render both from the same files
- after the runs: the automated test results per layer, and the manual runs the people recorded

## Steps

1. **Check the plan is clean.** Pass each usecase's IR with its plan and trace.yaml. An error goes back
   to test-plan; do not render around it:

   ```bash
   npm run check -- <a.usecase.yaml> --plan <a.plan.yaml> --trace <a.trace.yaml> \
     <b.usecase.yaml> --plan <b.plan.yaml> --trace <b.trace.yaml>
   ```

2. **Render the checklist** ([The checklist](../../docs/test-plan.md#the-checklist---checklist)):

   ```bash
   npm run check -- <a.usecase.yaml> --plan <a.plan.yaml> --trace <a.trace.yaml> ... --checklist
   ```

   Hand it to whoever runs the manual cases and impact checks. When it goes out on its own, say where
   the plan's summary is: the tags are the same in both. The checklist is a view: when a step reads
   wrong, the IR is wrong, so put it on the question list and render again; never edit the rendered
   checklist
3. **After the runs, record the manual runs**, one row per run, with who ran it, when, the result and
   the evidence, named by the checklist's tag ([Manual runs](../../docs/test-plan.md#manual-runs)).
   A run the person did not record did not happen
4. **Trace the plan against what ran** ([Traceability](../../docs/test-plan.md#traceability)):

   ```bash
   npm run check -- <ir.yaml> --plan <plan.yaml> --trace <trace.yaml> \
     --results unit=<results> --results integration=<results> --results e2e=<results> \
     --results manual=<manual runs>
   ```

   Report the trace table. Each `trace-plan` error is a decision that was not carried out: name the
   node and the layer, and who owes the result
5. **When the IR changes**, the plan goes back to test-plan (`plan-stale`). Render again once it is clean

## Do not

- write or change the plan's decisions here: priority, manual cases and layers left out are test-plan's
- edit the rendered checklist, or keep two copies that are edited apart
- record a manual run for someone, or mark a run that has no evidence as passed
