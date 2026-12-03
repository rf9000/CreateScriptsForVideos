# Demo seam and external-service recipes: design

Date: 2026-12-03
Status: draft, waiting for approval

## Intent

Onboarding flows in Continia Banking (assisted setup for a bank, Ponto first) talk to services
outside Business Central: the bank, Ponto, Continia Online. In a demo environment those services
are not there, so the video agent records only the parts of a user story that need no answer from
outside. Item #88846 (Ponto payment activation) showed it: 2 of 16 scenarios were recorded, because
the Ponto connection was a stand-in.

We want the video agent to record the whole flow, on the real product pages, with answers that look
like the real service gave them.

Why now: onboarding videos are the videos customers need most, and they are the ones the pipeline
cannot make today.

## What the spike proved (2026-12-03)

A throwaway build on environment `24d6b398-…`, walked by hand:

- Banking was built from PR 63271 with 13 lines added to codeunit 71553692 "CTS-CB Http Client" and
  two new codeunits next to it. 8 apps compiled and published.
- A demo extension answered every Ponto call of the wizard with canned JSON.
- The real page "CTS-CB Ponto Assisted Setup" ran from "Set up Bank Account" to Finish, including
  step 2 "Activate payments in Ponto". No link was clicked.
- The risks listed before the spike did not block: the `icanhazip.com` call, the "Direct" module
  licence check, the background sessions on "CTS-CB Request ID Entry".

Two things the spike taught that shape this design:

1. **Answers are half of a recipe.** The first walk-through ended on "The bank is not supported".
   The wizard decides that from table "CTS-CB Bank System Mapping2", which the demo data did not
   seed. A recipe must list the seed data that makes the wizard find the bank, next to the HTTP
   answers.
2. **The seam files must pass the product's ruleset.** The first build failed on AA0072 (variable
   naming), which the Banking ruleset raises as an error.

## Goals

- A flow that calls an outside service can be recorded end to end, on the real pages, without that
  service.
- What the video shows is the product's own code handling the answer. Only the answer is canned.
- The change to the product is small, fixed, the same for every item, and is never pushed anywhere.
- Knowledge about a flow (calls, answer shapes, seed data, what the recorder must not do) is written
  down once and reused, so the second video of a flow costs no research.
- A reader of the work item can see that the demo was built with canned answers.

## Non-goals

- No change to the Continia Banking repository. The Azure DevOps token stays `Code (Read)`.
- No stand-in HTTP server, no change of URL to a fake host that answers. Answers are given in
  process.
- No recipes for flows other than the Ponto assisted setup in this project. The mechanism must take
  more recipes; writing them is later work.
- No copy of the Continia Online repositories on the VM in this project (see "Left for later").
- No recording of the outside party's own pages (the Ponto consent page). The recorder skips links
  that leave Business Central.

## Anti-goals

- A patched Banking app that ends up anywhere but the one throwaway environment of the item.
- A video that passes as a test of the real integration. It is a demo of the pages.
- An agent that edits product code freely. The product change is done by pipeline code, from fixed
  files, and nothing else in the checkout may differ from the commit.
- A silent fallback: if the seam cannot be applied, the item fails. It does not fall back to a
  build without the seam and a video of 2 scenarios.

## Constraints

- `continia-banking` is read-only for this pipeline. The seam lives only in the per-item detached
  checkout under `STATE_DIR/work/<itemId>`, which `release` removes.
- The demo extension (PTE) already takes the "Continia Banking Internal Access" identity, so it can
  use internal objects and internal events of Banking.
- The existing rule stays: an unreadable source fails the item.
- Per-item environments are throwaway. A seam environment is never reused for an item without seam.
- The seam files must compile under the product's ruleset from `config/worktree-overlay/`.

## Approaches

Three ways were on the table.

**A. Fake host.** Point the rows of table "CTS-CB Url" at a server the pipeline runs, which answers
like the service. No product change. Rejected: the environment is a cloud environment and needs a
public HTTPS endpoint for the fake; the bearer token of the environment would be sent to it; and
several calls (setup storage, the parent wizard) do not read "CTS-CB Url".

**B. Seam in the real product (a pull request to Banking).** An event in "CTS-CB Http Client" that
ships. Rejected by the user: it puts a way to replace bank answers into the real product.

**C. Deterministic seam patch in the throwaway checkout. Chosen.** The pipeline adds the same small
seam to the checkout of every item that needs it, builds the apps from that checkout, and the demo
extension answers through the seam. The checkout is deleted after the run. The user's reasoning:
the change must not exist in the product, but a fixed patch that only ever lives in a worktree that
is thrown away carries no such risk, and it is not an agent writing product code.

## Design

### 1. The seam

Fixed files in this repository, `config/demo-seam/banking/`:

- `DemoHttpSeam.Codeunit.al`: codeunit 72918824 "CTS-CB Demo Http Seam", `Access = Internal`.
  `TryAnswer(Method: Text; HttpRequestMessage: HttpRequestMessage; var IHttpFactory: Interface "CTS-CB IHttpFactory"): Boolean`
  raises `[InternalEvent(false)] OnBeforeSend(Method; Uri; RequestBody; var Handled; var StatusCode; var ResponseBody; var ETag)`.
  When a subscriber sets `Handled`, it puts a canned response on the factory and returns true.
- `DemoHttpResponse.Codeunit.al`: codeunit 72918823 "CTS-CB Demo Http Response", implements
  "CTS-CB IHttpResponseMessage" from a stored status code, body and ETag.

Both are the spike's files as they compiled (after the two naming fixes). Their header comment says
they are not part of the product.

The patch to `base-application/Communication/Decoupled HTTP/HttpClient.Codeunit.al`:

- As the first statement of each of the five sending procedures (`Get`, `Post`, `Head`,
  `PostUtility`, `GetUtility`):
  `if DemoHttpSeam.TryAnswer('<METHOD>', HttpRequestMessageType, IHttpFactory) then exit(true);`
- One global variable `DemoHttpSeam: Codeunit "CTS-CB Demo Http Seam"`.

That is 13 added lines. Nothing is removed or changed.

### 2. Applying it (pipeline code, not an agent)

New service `src/services/demo-seam.ts`, with the file system injected like the other services:

- `applyDemoSeam(product, worktree)`: finds each of the five procedures by name and signature start,
  inserts the line after the procedure's first `begin`, adds the global variable, copies the seam
  files next to the patched file. Keeps the file's line endings.
- It throws, and the item fails with `demo seam could not be applied: <reason>`, when: the target
  file is missing; any of the five procedures is not found; the file already contains
  `DemoHttpSeam`; an object id of a seam file is already used in the checkout.
- What differs per product (target file, procedure names and methods, folder of the seam files)
  comes from the product profile, a new optional block `demoSeam` in `products/banking.json`. A
  product without the block cannot have seam items.

Where it runs: in the `branch` stage, after `productSource.restore` and before the apps are
published. `restore` makes the checkout exactly the commit again, so the seam is applied to a clean
tree on every attempt, also on `--resume`. The patched file is added to the list of changed files,
which puts `base-application` into the set `branchDeploySet` publishes. No walk over dependent apps
is added: a source item has no catalogue builds of the product's apps, and this is the path the
spike's 8 apps took.

### 3. Which items get the seam

The generate stage decides, the same way it decides `needsBankingDemo` today. Its output gets:

- `demoSeam: boolean`: the flow needs canned answers.
- `services: string[]`: the outside services whose answers are canned (for the comment).
- `recipes: string[]`: names of the recipes it used. Empty when every answer was derived.

The rule for `demoSeam`, written into the skill:

- True when the flow the script shows cannot go on without an answer from a party the customer has
  their own agreement with: a bank, Ponto, a payment service provider. These are the consent,
  authentication, account-list and activation calls of an onboarding or connection flow.
- False for services that already answer in a demo environment and need no customer agreement: the
  bank information lookup, exchange rates, the setup data import. Those calls stay real, also in a
  seam item.
- False when the outside call is not on the path the script shows.

A backstop in code, so a wrong `false` does not give a short video without a word: every recipe
names its start page. If the recording script opens a recipe's start page and `demoSeam` is false,
the item fails after generate with `the script opens <page>, which needs the demo seam (recipe <name>)`.

An item with `demoSeam` must be built from source. Three cases:

- Active PR to `main`: built from the PR head, as today, plus seam.
- Completed PR to `main`: built from the newest `main`, as today, plus seam.
- No PR: **new.** Built from the newest commit on `main`, plus seam. Today such an item uses the
  released apps, which cannot carry the seam. The checkout is made after generate, when the need is
  known. With `PR_BRANCH_DEMOS=false` or no `adoRepository`, a seam item fails with a message that
  says so.

### 4. The demo extension

For a seam item the generate stage writes, besides the usual demo data:

- one codeunit that subscribes to `OnBeforeSend` and answers the calls of the flow, as the recipe
  says;
- the seed data the recipe lists.

The validate stage checks a seam PTE against the recipe: every call the recipe lists has an answer,
every seed table the recipe lists is filled.

Rules for the answering codeunit, part of the skill:

- Match a call by the URL the product itself builds (for Ponto: `StrSubstNo(Urls.GetUrl(<Name>), 'ponto')`),
  not by a URL written into the extension.
- Answer only what the recipe lists. Every other call goes to the real service as before.
- Hosts in canned links use the reserved name `demo.invalid`.

### 5. The knowledge base

A project skill in this repository, `.claude/skills/demo-external-services/`:

- `SKILL.md`: when a flow needs the seam; how the answering codeunit is built (with the spike's
  codeunit as the worked example); the rules above; how to read a flow out of the product code when
  no recipe exists (find the calls to "CTS-CB Http Client", read how each response is parsed, find
  what the page checks in tables before and between calls).
- `recipes/<flow>.md`: one file per flow. Fixed sections:
  1. Where the flow starts (page, action) and how the recorder gets there.
  2. Calls, in order: method, how the URL is built, what tells two calls to the same URL apart,
     answer body, what a wrong shape does.
  3. Seed data: tables and rows, and which check in the product each row satisfies.
  4. Recorder rules: what not to click, what to wait for.
  5. Variants: the answers that show the other states of the flow (for Ponto: activation state
     `NotRequested`, `Requested`, `Activated`).
  6. Status: `proven` with date and item, or `derived`.
- First recipe: `recipes/ponto-assisted-setup.md`, written from the spike, status `proven`.

Status rule: a recipe is `proven` only after a real run reached the end of the flow. The generate
agent may write answers for a flow that has no recipe, from the product code; the item then counts
as `derived`. The agent does not write recipe files. A person turns a derived run that worked into
a recipe file and commits it.

The generate and recording prompts get one short pointer each to the skill. The recording prompt
gets the recorder rules of the used recipes in its brief.

### 6. What the work item says

For a seam item the comment gets one line:
`Built with the demo seam: answers from <services> are canned (recipe <names>, <proven|derived>). Not for testing.`

The pipeline reads the status from each named recipe file. An item is `proven` only when every
canned answer comes from a proven recipe; one answer outside a recipe makes the item `derived`.
With no recipe the line reads `(no recipe, derived)`.

The environment name gets the suffix ` (demo seam)`.

### 7. Failure behaviour

| What goes wrong | Result |
|---|---|
| Seam cannot be applied | Item fails, `demo seam could not be applied: <reason>` |
| Patched app does not compile | Item fails in `branch`, as a failed PR publish does today |
| Seam item, no source possible | Item fails with the reason |
| Script opens a recipe's start page, `demoSeam` is false | Item fails after generate (backstop, section 3) |
| Wizard stops on a missing answer or seed row | As today: the replay fails, the item succeeds with `No video was attached: <replay error>`. For a seam item the comment adds `Check the canned answers and seed data (recipe <names>)`. Naming the missing call is not built now. |
| Recipe is `derived` | Run goes on; the comment says `derived` |

## Decided by the user

- Approach C: a deterministic patch file for the HTTP client, applied by the pipeline in the
  per-item checkout, thrown away with it. Not a product change, not an agent with write access.
- Spike before design.
- Ponto is the first flow.

## My calls (correct them if wrong)

- The seam is inserted by procedure name by pipeline code, not kept as a diff file. A diff breaks
  when lines above it move; a named insert breaks only when a procedure is renamed, and then the
  item fails.
- All five sending procedures get the seam, although Ponto needs only `Post` and `Head`. Other
  flows will need the others, and one fixed patch is simpler to reason about than a patch per flow.
- A seam item without a PR is built from the newest `main`.
- The generate stage decides the need; no tag or field on the work item.
- The agent may derive answers for a flow without a recipe, marked `derived`. Only people commit
  recipes.
- Knowledge base is a project skill in this repository (not a distributed `continia-*` skill).
- `demo.invalid` for canned hosts, although it shows in a link on the page.
- The comment line and environment suffix as in section 6.

- The rule for `demoSeam` in section 3: only parties the customer has their own agreement with;
  services that answer today stay real.
- The backstop on a recipe's start page.
- A wizard that stops mid-replay is reported as today, plus one hint line. The answering codeunit
  does not log unanswered calls in this project.

## Source material from the spike

Not in this repository yet. The first build task copies it in, before anything else:

- Seam files, as they compiled:
  `C:\Users\rf\AppData\Local\Temp\claude\441eeb7a626c87bb\703f491f-e472-4cfc-a551-97cb32a53b7d\scratchpad\spike\seam\`
- The insert logic that worked on the real checkout: `...\scratchpad\spike\apply-seam.js`
- Demo extension that ran the wizard to Finish (answers, seed rows, the "setup is up to date"
  answer on `HEAD`): `...\scratchpad\spike\pte\`
- Product file at the PR commit, the shape the unit tests of `applyDemoSeam` are written against:
  `...\scratchpad\banking-pr\base-application\Communication\Decoupled HTTP\HttpClient.Codeunit.al`.
  The test fixture is a cut-down file with the five procedure headers, not a copy of the product
  file.

The scratchpad is temporary. If it is gone, the same files are in the agent container on the VM
under `/app/.state/spike` until the spike is cleaned up; cleanup waits until the copy is committed.

The recording prompt allows no `wait` step today, although the replay knows one
(`src/video/recorder.ts`). A recipe's "what to wait for" needs the prompt to allow it.

## Left to the builder

- The exact shape of the `demoSeam` block in the product profile.
- How `applyDemoSeam` finds the first `begin` of a procedure, as long as the five named procedures
  of the current file are found and a missing one fails.
- How the late checkout for an item without PR fits `processor.ts`/`pipeline.ts`, and how its
  source is named in the comment and in `pipeline-state.json`.
- The wording of the prompt pointers and of the skill text beyond the fixed recipe sections.
- Tests: unit tests for `applyDemoSeam` against a copy of the current `HttpClient.Codeunit.al`
  shape, for the generate schema, the source choice for seam items, the comment line.

## Left for later

- Recipes for more flows (other banks, Continia Online onboarding).
- Read access to the Continia Online repositories for the agent, to read answer shapes from the
  service side. The repositories are 101 MB in total, the VM has 26 GB free; a shallow read-only
  copy of the Banking-related ones would fit. Not needed for Ponto: every answer shape came from
  how Banking parses it.
- Recording the variants of a flow (activation `Requested`, `Activated`) as separate scenes of one
  video.
- Docker image cleanup on the VM (separate, needs its own go).

## Cleanup of the spike

Not part of the build: delete environment `24d6b398-9020-4bc1-99b5-126b0f03e237`, remove
`/app/.state/spike` in the agent container and its worktree registration in the mirror. The spike's
files are the source for `config/demo-seam/banking/` and for the first recipe, so they are copied
out first.
