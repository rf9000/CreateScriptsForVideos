## Stage: validate

The recording script and the PTE for this item have been generated. Check them before anything is
deployed.

1. Run the `demo-data-validator` skill on the recording script and the PTE folder.
2. If it reports blockers, fix them in the PTE or the script and run the validator again. Stop after
   three fix rounds.
3. Fixing a blocker never means adding a presenter prerequisite. Seed the data in the PTE, or rely on
   the deploy stage publishing `banking-demo`.

When the brief has a `## Demo seam` section, the PTE answers an outside service with canned data.
Check the PTE against each recipe the section names, in addition to the validator:
- A call the recipe lists that the answering codeunit does not answer is a blocker.
- A seed table the recipe lists that the PTE does not fill with rows is a blocker.

When the section says there is no recipe, check that the PTE answers every outside call the
recording script's flow makes, in the shape the product code parses.

In such an item, the seam codeunits are not in the checkout you read: codeunit 72918824 "CTS-CB Demo Http Seam",
with its event `OnBeforeSend`, and codeunit 72918823 "CTS-CB Demo Http Response". The pipeline adds
them to the product when it builds. Their absence from the checkout is not a finding. Do not remove
or change the PTE's subscriber to `OnBeforeSend` because of it. The event's signature is in
`.claude/skills/demo-external-services/SKILL.md`.

Result fields:
- `status`: `passed` when no blockers remain, otherwise `blocked`.
- `blockers`: blockers still open after the last round.
- `warnings`: warnings and suggestions you chose not to fix; they are reported to the requester.
