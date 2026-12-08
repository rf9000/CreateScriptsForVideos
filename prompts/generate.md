## Stage: generate

Build the demo data and the recording script for the feature in the work item.

1. Work out the feature and the flow to demo from the work item. If the brief is vague, demo the
   happy path and say so in `assumptions`.
2. Use the `demo-data-orchestrator` skill to research the data the flow needs, write the PTE into
   the PTE folder, and write the recording script to the recording script file (that exact path,
   not a feature-named file). If the feature needs no seeded data, use `demo-spec-generator` for the
   script alone and still produce a minimal PTE so the deploy stage has something to publish.
3. Check that the PTE's `app.json` has the Internal Access identity (id, name and publisher from
   the invariants) with no dependency on that id, and that the install codeunit ends with
   `VerifyDemoData()`.

A separate validation stage reviews your output next, and a deploy stage compiles and publishes it,
so don't compile, deploy, or create environments here.

### Flows that need an outside service

Some flows cannot go on without an answer from a bank, Ponto or a payment service provider, and a
demo environment has no agreement with them. Use the `demo-external-services` skill to decide
whether the flow is one of them. If it is, the pipeline builds the product from source with a demo
seam, and the PTE answers the product's HTTP calls with canned data.

- Set `demoSeam`, `services` and `recipes` in the result.
- With `demoSeam` true, the PTE holds the answering codeunit and the seed data the recipe lists, or
  that you derived from the product code when no recipe covers the flow.
- Never change files in the product repository. The pipeline puts the seam in; you write only the PTE.
- The seam codeunit "CTS-CB Demo Http Seam" is not in the checkout you read. The pipeline adds it
  when it builds, so subscribe to its event `OnBeforeSend` as the skill shows.
- If the recording script opens a recipe's start page while `demoSeam` is false, the pipeline fails
  the item. Set `demoSeam` instead of working around it.

### Flows that take a file

A step that makes the presenter choose a file from their computer is found in the code, not in
the caption. Trace the flow's code for such a step and, when there is one, follow the
`demo-spec-generator` edge case "A step that takes a file from the presenter's computer".

- The brief's section "Files attached to the work item" lists the file the step takes: the script
  shows the real step and names the file, and the PTE answers the call the product makes with the
  file (skill `demo-external-services`, "A call a subscriber can take over") with the file's own
  rows. That is not a seam: `demoSeam` stays false.
- No such file is listed: the PTE seeds the rows the file would have given, and the script uses
  the entry point that works on stored rows. Name the left-out file selection in `gaps`.

Result fields:
- `feature`: short feature name.
- `needsBankingDemo`: true if the demo depends on baseline demo-company data from `banking-demo`
  (standard G/L accounts, search-field templates, transaction details, and so on).
- `assumptions`: decisions you made that a reviewer should know about.
- `gaps`: known limitations of the demo. Not presenter chores; those are not allowed.
- `demoSeam`: true if the demo needs canned answers from an outside service, otherwise false.
- `services`: the outside services whose answers are canned. Empty when `demoSeam` is false.
- `recipes`: the names of the recipes you used. Empty when every answer was derived.
