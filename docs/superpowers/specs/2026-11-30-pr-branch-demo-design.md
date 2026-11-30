# Demos from a pull request branch: design

Status: approved 2026-11-30

## Intent

A demo script and video are often wanted before the feature is merged. Today the pipeline reads
`main` of the product repo and installs the product from DemoPortal, so a feature that lives only
on a pull request branch is invisible: the agent writes the script from the acceptance criteria,
the environment runs a build without the feature, and the recording fails. Work item #88913 showed
this on 2026-11-27 (feature only on PR 63104; recording failed at step 5 with `''` where the looked-up
SWIFT code was expected).

When the work item has an open pull request, the pipeline must read that PR's code and run that
PR's code in the demo environment.

## Goals

- A work item with an open PR is demoed from the PR head commit: the agents read it, and the
  environment runs the apps the PR changes.
- A work item without an open PR behaves exactly as today.
- No disk growth on the VM per item. Steady state is one bare mirror per product repo.
- The comment, the ledger and the dashboard say which PR and commit a demo was built from.

## Non-goals

- Branches linked to the work item without a pull request. No PR means `main`.
- Choosing a branch by comment or by tag.
- A `--pr` option for local briefs (`test-item --brief`). A brief has no work item links, so it
  stays on `main`.
- Publishing test apps from the PR.
- Rebuilding a demo automatically when the PR gets new commits. Re-adding the tag does that.

## Anti-goals

- Writing to the product repo's remote, or to the existing read-only clone the other agents share.
- Leaving worktrees, refs or environments behind after a failed or killed run.
- Silently falling back to `main` when the item has a PR that could not be read. That reproduces
  the #88913 result, which looks like a pipeline success and is not.
- The PAT appearing in a process listing, a log line, the state file or a comment.

## Constraints

- The pipeline's product repo mount is read-only and always on `main`. It stays that way; it is
  the source for items without a PR.
- The other agents share `~/repos/continia-banking` on the host and register locked worktrees
  there. This feature must not run `git worktree prune` or `git gc` on that clone. Hence its own
  mirror.
- The VM disk is 80% full (26 GB free on 2026-11-30). The product repo is 266 MB of history and
  253 MB per checkout.
- `AZURE_DEVOPS_PAT` on the VM cannot read Git today: `GET _apis/git/repositories` answers 401
  (checked 2026-11-30). The PAT needs the Code (Read) scope before this feature works. Until then
  an item with a PR fails with a message that says so.
- This design assumes product profiles (`products/<key>.json`, branch `feat/multi-product-profiles`)
  are merged first. It adds fields to the profile. If that branch is not merged, the same values
  become Banking constants; the rest of the design is unchanged.
- Banking compiles with a ruleset that is not tracked in the repo (`Banking Rulesets/.cli-ruleset.json`).
  agent-tester copies it into its worktree from an overlay folder. The same is needed here.

## Approaches considered

**A. Own mirror, code-driven deploy (chosen).** The pipeline keeps a bare mirror of the product
repo on the state volume, makes a detached worktree of the PR head per item, and plain code
publishes the changed apps with `continia deploy`. Deterministic and testable; no agent cost for
the build. Most code.

**B. Own mirror, the deploy agent publishes.** Same checkout, but the existing deploy agent stage
publishes the branch apps with the `continia-deploy` skill. Least code, but it costs agent turns on
every item, is less predictable, and a failed build is harder to report.

**C. Host-side checkout.** A host cron prepares branch folders that the container mounts
read-only. Needs no Git in the pipeline and no PAT scope, but adds request files, cron and
clean-up on the host for the core path.

Chosen: A, by René on 2026-11-30. agent-tester already runs this pattern in production
(`worktree.ts`, `al-app-graph.ts`, `publish.ts`, `continia-cli.ts` `deployApp`), and those modules
are the reference to port from.

## How it works

### 1. Selecting the source

New module, for example `src/services/source-ref.ts`.

- Input: the work item's `relations` (already fetched by `getWorkItem` with `$expand=all`) and
  the product profile.
- A pull request link is an `ArtifactLink` whose URL is
  `vstfs:///Git/PullRequestId/{projectId}%2F{repositoryId}%2F{pullRequestId}` (URL-encoded slashes;
  decode first).
- For each PR link, read the PR from Azure DevOps (`GET _apis/git/pullrequests/{id}`). Keep it when
  its status is `active` (drafts count), its repository is the product's repository (new profile
  field `adoRepository`, for Banking `Continia Banking`), and it targets `refs/heads/main`.
- An active PR in the product repository that targets another branch (a release, a hotfix, a
  stacked PR) is not used: its `app.json` versions and its diff do not fit an environment built for
  `main`. The comment names it: `PR 63200 targets release/28.1 and was not used.`
- One PR kept: that is the source. Several kept: the highest PR id wins, and the comment names
  the others. None kept (no link, or all completed or abandoned): the source is `main`, as today.
- The source records: PR id, source branch, target branch, and the head commit
  (`lastMergeSourceCommit.commitId`). The run is pinned to that commit even when the branch moves.
- The item has PR links but a PR cannot be read (401, 403, network): the item fails before any
  agent runs, with a message that names the PR and, on 401 or 403, says the PAT needs Code (Read).
- Discovery in the watcher uses a batch fetch without relations. The processor must have the
  relations before it selects the source; fetch them there when they are missing.
- Switch: `PR_BRANCH_DEMOS` (default `true`). `false` makes every item use `main` and skips the
  PR lookup.

### 2. Checkout

New module, for example `src/services/product-source.ts`, with Git behind an injected runner
(the `RunProcess` in `src/services/process-runner.ts`).

- Mirror: a bare clone at `<STATE_DIR>/repos/<repoDir>.git`, created on first use. The remote URL
  is built from org, project and `adoRepository`, each URL-encoded.
- Authentication: the PAT as an `Authorization: Basic` header given to Git through the environment
  (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_0=http.extraheader`, `GIT_CONFIG_VALUE_0`), never in argv
  and never in the stored remote URL.
- Per item: fetch the PR's source and target branches into item-scoped refs
  (`refs/demo/<itemId>/head`, `refs/demo/<itemId>/base`), then
  `git worktree add --detach <STATE_DIR>/work/<itemId>/repo <headCommit>`. No local branch is
  created.
- Overlay: copy the product's overlay folder (new profile field `worktreeOverlay`, a folder in
  this repo, for example `config/worktree-overlay/banking`) into the worktree without overwriting
  tracked files. It carries the ruleset files.
- Git operations on one mirror run one at a time (a mutex per mirror), so `WATCH_CONCURRENCY > 1`
  is safe.
- For the rest of the run, "the product repo path" is the worktree: app discovery, the required
  BC version, the country app, the paths block in the prompts, and the agents' read directories all
  use it. With product profiles this is one value (`product.repoPath`) overridden per run.
- The agents treat the repo as read-only by instruction, but the worktree is writable. Before
  publishing, the code runs `git reset --hard <headCommit>` and `git clean -fd` in the worktree, so
  what is published is exactly the PR head.

### 3. Publishing the PR's apps

New pipeline stage `branch`, between `activate` and `deploy`. It runs only for a PR source.

- Changed files: `git diff --name-only <merge-base of base and head> <head>`.
- A PR build cannot replace a single catalogue app in place. In Banking, `base-application` is a
  dependency of `import`, `export`, `csv-import`, `psp` and every `banking-<cc>`; BC refuses to
  replace it while those catalogue builds are installed, and unpublishing them leaves nothing to
  put them back. So for a PR source the product comes from the worktree, not from DemoPortal,
  the way agent-tester does it:
  - The `activate` step installs the activation app as today, but does **not** install the country
    app from DemoPortal. It installs only the country app's external dependencies.
  - Deploy set: the country app plus every app that owns a changed file, expanded to their in-repo
    dependencies, in dependency-first order (`resolveDeployOrder` in agent-tester). Apps in the
    profile's new `testAppSubPaths` are removed, and so are apps only reachable through them.
  - The set is therefore never empty, and a PR that changes only tests still gets the product
    built from its head commit.
- For Banking this is about eight apps on a fresh environment. Expect the stage to take clearly
  longer than today's catalogue install.
- For each app in order: install its catalogue dependencies (skipping apps this repo builds, as
  agent-tester's `publishPrApps` does), download symbols, then `continia deploy <env> <absolute app
  dir> --ruleset <file> --allow-downgrade --json`. The ruleset comes from new profile fields
  `rulesetSubPath` and `rulesetOverrides` (per app folder), same meaning as in agent-tester.
- Items without a PR are unchanged: activation app and country app from DemoPortal, no `branch`
  stage.
- A failed compile or publish fails the item. The comment carries the app and the first compiler
  errors (agent-tester's `compileErrors` format), and the usual failure handling applies (tag
  removed, environment details when one exists).
- Timeout for the stage: `BRANCH_DEPLOY_TIMEOUT_MINUTES` (default 45).
- The PTE is compiled after this stage, against symbols downloaded from the environment, so it
  sees the PR's objects.

### 4. Clean-up

- After each item, success or failure, in a `finally`: `git worktree remove --force` and delete
  the item's refs. The work folder `<STATE_DIR>/work/<itemId>` is removed.
- At watcher start and at the start of each poll cycle: `git worktree prune` on each mirror, and
  delete work folders that belong to no running item. This covers a crash or a killed container.
- Once a week (tracked by a timestamp file beside the mirror): `git gc --prune=now` on each mirror,
  so commits of deleted PR branches go away.
- Expected disk use: about 270 MB steady per product repo; about 700 MB while one item runs.

### 5. Resume

`pipeline-state.json` keeps the source (PR id, branches, head commit) and a flag for the finished
`branch` stage. `--resume` recreates the worktree at the saved commit with the same code as a first
run, and does not select the source again. A state file without a source resumes on `main`.

### 6. What the user sees

- Comment, success or failure: one line, for example `Built from PR 63104 (Userstory/RF/BankCodeLookup,
  commit 1a2b3c4d).` With several open PRs: `Other open PRs on this item were not used: 63200.`
- Generate prompt: a line that says the source is the PR branch, so the agent expects the feature
  in the code and reports it as a gap when it is not there.
- Ledger line: new optional field `sourceRef` (`pr:<id>@<short commit>`); absent for `main`.
- Jobs board: new phase `branch`. The dashboard's stage list for this agent lives in
  monitor-the-situation (`src/state/videoscripts.ts`); it needs a `Branch` chip, shown only for
  items that have a PR source. That is a small follow-up change in the other repo.

## Product profile additions

| Field | Meaning | Banking |
|---|---|---|
| `adoRepository` | Repository name in Azure DevOps | `Continia Banking` |
| `testAppSubPaths` | App folders never published from a PR | `base-application-test`, `import-test`, `export-test`, `csv-import-test`, `psp-test`, `fullflow-test`, `performance-test` |
| `worktreeOverlay` | Folder in this repo copied into the worktree | `config/worktree-overlay/banking` |
| `rulesetSubPath` | Default ruleset, relative to the worktree | `Banking Rulesets/.cli-ruleset.json` |
| `rulesetOverrides` | Ruleset per app folder | `banking-demo`: `Banking Rulesets/Compiler.ruleset.json` |

The Banking values are the ones agent-tester uses on the VM (`products.vm.example.json`), plus
`performance-test`, which depends on Banking and is not needed for a demo. All
five are optional; a profile without `adoRepository` never uses a PR.

## Roll-out

1. Give `AZURE_DEVOPS_PAT` in `.env.create-scripts` the Code (Read) scope.
2. Copy the Banking overlay files (the gitignored rulesets) into the new overlay folder. They come
   from agent-tester's `config/worktree-overlay/banking`.
3. Deploy. The first item with a PR clones the mirror (about 1 minute).
4. Check with #88913: re-add the tag while PR 63104 is open.

## Decided by René

- Source is picked automatically from the work item's links (2026-11-27).
- An open PR is the trigger, and its source branch is used.
- Checkouts must be cleaned up so the VM does not fill with branches.
- Approach A.

## My calls (correct them if wrong)

- Only open PRs that target `main` count; a linked branch without a PR uses `main`, and a PR to
  another branch is named in the comment and not used.
- Several open PRs: highest id wins, the others are named in the comment.
- A PR that cannot be read fails the item; no silent fallback.
- Test apps are never published from the PR.
- For a PR item the whole product (country app and what it depends on in the repo) is built from
  the worktree; only the activation app and external dependencies come from DemoPortal. The
  design reviewer showed that replacing one catalogue app in place does not work.
- The mirror and worktrees live on the state volume, not in the output folder.
- Kill switch `PR_BRANCH_DEMOS`, default on.

## Left to the builder

- Module and function names, and how much of agent-tester's code is copied versus adapted.
- Whether `continia deploy` needs `--unpublish-dependents` on a resumed run. On a first run
  nothing from the product is installed yet. On `--resume` after the PTE was published, the PTE
  depends on the product apps.
- How the weekly `git gc` is scheduled inside the watcher loop.
- Test doubles for Git and the CLI, following the existing `*Deps` pattern.
