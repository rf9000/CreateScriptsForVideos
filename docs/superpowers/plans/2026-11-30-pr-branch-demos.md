# Demos from a Pull Request Branch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a work item has an open pull request to `main`, the pipeline reads the PR head commit and runs the product built from it in the demo environment; items without one behave as today.

**Architecture:** The processor selects a source (PR or none) from the work item's links. The pipeline checks the PR head out as a detached worktree of its own bare mirror on the state volume, uses that folder as the product repo path for the whole run, publishes the product's apps from it in a new `branch` stage, and removes the worktree in a `finally`. Git and the continia CLI sit behind injected interfaces, as everywhere else in this repo.

**Tech Stack:** Bun, TypeScript, Zod, Bun test runner, git CLI, continia CLI.

**Spec:** `docs/superpowers/specs/2026-11-30-pr-branch-demo-design.md`

**Reference implementation (read-only, another repo):** `C:\GeneralDev\DevOpsPullers\agent-tester\src\services\` — `worktree.ts`, `worktree-overlay.ts`, `al-app-graph.ts`, `publish.ts`, `continia-cli.ts` (`previewDependencies`, `downloadSymbols`, `deployApp`). Port behaviour from there; adapt names and types to this repo.

## Global Constraints

- Branch: `feat/pr-branch-demos` (already holds product profiles and the dashboard sign-in). Do not push.
- An item without a PR source must take exactly today's path: same CLI calls in the same order, same prompts, same comment. Existing tests must pass unchanged, apart from fixtures that gain a new required dependency.
- Never run the project CLI (`bun src/cli/index.ts ...`, `bun run start`, `bun run once`): it starts a paid pipeline. Verify with `bun test` and `bun run typecheck` only.
- Never read `.env`. Never modify anything under `continia-banking/`. Never edit `.claude/skills/continia-*`.
- The PAT never appears in argv, in a stored git remote URL, in a log line, in `pipeline-state.json` or in a comment. Git gets it only through `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.extraheader`, `GIT_CONFIG_VALUE_0=Authorization: Basic <base64(":" + pat)>`.
- No `git worktree prune` or `git gc` on any repo except the pipeline's own mirror under `<stateDir>/repos`.
- Only PRs with status `active` that target `refs/heads/main` in the product's `adoRepository` count.
- Test apps (`testAppSubPaths`) are never published.
- Every new service takes its side effects through a `*Deps`/injected parameter; no test spawns git or the CLI, except the one integration test in Task 4 that uses a local temporary git repo.
- Commit after each task with a Conventional Commits message.

## Review Focus

- A PR that cannot be read (401, 403, network) while the item has PR links: the item must fail before any agent runs, name the PR, and on 401/403 say the PAT needs Code (Read). No fallback to `main`.
- A run that throws anywhere after checkout (agent stage, CLI, video): the worktree and the item's refs must be gone afterwards.
- `--resume` of a PR run: same commit as the first run, even when the PR got new commits or was merged since; a state file without a source resumes on `main`.
- A branch name with characters that are special to a shell or to git refs (`Userstory/RF/Bank Code#1`): passed as one argv element, never interpolated into a shell string.
- An agent that modified files in the worktree: the published apps must still be exactly the PR head (`git reset --hard`, `git clean -fd` before publishing).

---

### Task 1: Profile fields and settings

**Files:**
- Modify: `src/products/profile.ts`, `products/banking.json`, `src/config/index.ts`, `src/types/index.ts`, `tests/helpers/products.ts`, `tests/helpers/config.ts`
- Test: `tests/products/profile.test.ts`, `tests/config/config.test.ts`

**Interfaces:**
- Produces: `ProductProfile` gains optional `adoRepository: string`, `testAppSubPaths: string[]` (default `[]`), `worktreeOverlay?: string`, `rulesetSubPath?: string`, `rulesetOverrides: Record<string, string>` (default `{}`).
- Produces: `AppConfig` gains `prBranchDemos: boolean`, `branchDeployTimeoutMinutes: number`, `stateDir: string`.

- [ ] **Step 1: Write failing tests**

Profile: a profile with the five fields loads with the given values; one without them loads with `testAppSubPaths: []`, `rulesetOverrides: {}` and the others `undefined`; an unknown field is still rejected (the schema is strict). Banking profile from disk: `adoRepository === 'Continia Banking'`, `testAppSubPaths` equals `['base-application-test','import-test','export-test','csv-import-test','psp-test','fullflow-test','performance-test']`, `worktreeOverlay === 'config/worktree-overlay/banking'`, `rulesetSubPath === 'Banking Rulesets/.cli-ruleset.json'`, `rulesetOverrides` equals `{ 'banking-demo': 'Banking Rulesets/Compiler.ruleset.json' }`.

Config: `PR_BRANCH_DEMOS` unset → `true`, `"false"` → `false`; `BRANCH_DEPLOY_TIMEOUT_MINUTES` unset → `45`, `"10"` → `10`, `"0"` → throws `Invalid configuration`; `stateDir` equals `STATE_DIR` (default `.state`).

- [ ] **Step 2: Run** `bun test tests/products tests/config` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the schema fields, the Banking values, and the three settings (`PR_BRANCH_DEMOS: z.enum(["true","false"]).default("true")`, `BRANCH_DEPLOY_TIMEOUT_MINUTES: z.coerce.number().positive().default(45)`). Update the two test helpers.
- [ ] **Step 4: Run** `bun test && bun run typecheck` — Expected: all PASS, typecheck clean.
- [ ] **Step 5: Commit** `feat(products): profile fields and settings for PR branch demos`

### Task 2: Reading pull requests from Azure DevOps

**Files:**
- Modify: `src/sdk/azure-devops-client.ts`, `src/types/index.ts`
- Test: `tests/sdk/azure-devops-client.test.ts`

**Interfaces:**
- Produces: `interface PullRequest { id: number; status: string; sourceRefName: string; targetRefName: string; repositoryName: string; headCommit: string }`
- Produces: `getPullRequest(config: AppConfig, id: number): Promise<PullRequest>` — `GET {orgUrl}/_apis/git/pullrequests/{id}?api-version=7.0` (organisation level, no project segment), through the existing retrying fetch. `headCommit` is `lastMergeSourceCommit.commitId`; `repositoryName` is `repository.name`. A non-2xx answer throws the existing error type with the HTTP status readable by the caller (expose `status` on the error if it is not there yet).
- Produces: `pullRequestIds(relations: WorkItemRelation[] | undefined): number[]` — ids from relations with `rel === 'ArtifactLink'` whose decoded URL matches `vstfs:///Git/PullRequestId/<projectId>/<repositoryId>/<id>` (the stored form has `%2F` or `%2f` between the three parts); sorted ascending, no duplicates.

- [ ] **Step 1: Write failing tests**

`pullRequestIds`: `vstfs:///Git/PullRequestId/fe625cb4-1b5a-47d3-ac70-74d6ff992324%2Fa838fce3-3b9c-4c78-beec-cb4cf5983144%2F63104` → `[63104]`; lower-case `%2f` works; a `vstfs:///Git/Ref/...` branch link and a `System.LinkTypes.Hierarchy-Forward` relation are ignored; `undefined` → `[]`; the same PR linked twice → one id.

`getPullRequest`: maps the six fields from a recorded body; the URL has no project segment; a 401 rejects with an error whose `status` is `401`.

- [ ] **Step 2: Run** `bun test tests/sdk` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/sdk && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sdk): read pull requests linked to a work item`

### Task 3: Selecting the source

**Files:**
- Create: `src/services/source-ref.ts`
- Test: `tests/services/source-ref.test.ts`

**Interfaces:**
- Consumes: `pullRequestIds`, `getPullRequest`, `PullRequest` (Task 2); `ProductProfile.adoRepository` (Task 1).
- Produces:

```ts
export interface PrSource { prId: number; sourceBranch: string; targetBranch: string; headCommit: string }
export interface SourceSelection {
  /** Undefined = main, as today. */
  source?: PrSource;
  /** Lines for the comment about PRs that were not used. */
  notes: string[];
}
export class SourceError extends Error {}
export async function selectSource(
  config: AppConfig,
  product: ProductProfile,
  relations: WorkItemRelation[] | undefined,
  readPr: (config: AppConfig, id: number) => Promise<PullRequest> = getPullRequest,
): Promise<SourceSelection>
```

`sourceBranch` and `targetBranch` are stored without the `refs/heads/` prefix.

- [ ] **Step 1: Write failing tests** (exact strings):
  - no PR links → `{ notes: [] }`, `readPr` not called.
  - `config.prBranchDemos === false` → `{ notes: [] }`, `readPr` not called even with links.
  - product without `adoRepository` → `{ notes: [] }`, `readPr` not called.
  - one active PR to `refs/heads/main` in `Continia Banking` → that source, `sourceBranch` `Userstory/RF/BankCodeLookup`.
  - repository name compared case-insensitively.
  - status `completed` or `abandoned` → no source, no note.
  - active PR targeting `refs/heads/release/28.1` → no source, note `PR 63200 targets release/28.1 and was not used.`
  - active PR in another repository → no source, no note.
  - two usable PRs 63104 and 63200 → source 63200, note `Other open PRs on this item were not used: 63104.`
  - `readPr` rejects with status 401 → `SourceError` with message `could not read PR 63104 (HTTP 401): AZURE_DEVOPS_PAT needs the Code (Read) scope`; same for 403.
  - `readPr` rejects with another error `boom` → `SourceError` `could not read PR 63104: boom`.
- [ ] **Step 2: Run** `bun test tests/services/source-ref.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `selectSource`.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `feat: select a pull request as the source of a demo`

### Task 4: Mirror, worktree and clean-up

**Files:**
- Create: `src/services/product-source.ts`
- Test: `tests/services/product-source.test.ts`, `tests/services/product-source.integration.test.ts`

**Interfaces:**
- Consumes: `RunProcess` (`src/services/process-runner.ts`), `PrSource` (Task 3), `ProductProfile`, `AppConfig.stateDir`.
- Produces:

```ts
export interface ProductSource {
  /** Fetches the PR, makes the detached worktree with the overlay, returns its absolute path. */
  checkout(product: ProductProfile, itemId: number, source: PrSource): Promise<string>;
  /** Repo-relative paths that differ between the merge base with the target branch and the head commit. */
  changedFiles(product: ProductProfile, itemId: number, source: PrSource): Promise<string[]>;
  /** Makes the worktree exactly the head commit again; overlay files are put back. */
  restore(product: ProductProfile, itemId: number, source: PrSource): Promise<void>;
  /** Removes the worktree, the item's refs and its work folder. Never throws. */
  release(product: ProductProfile, itemId: number): Promise<void>;
  /** Prunes stale worktree registrations and deletes work folders of items not in `runningItemIds`; runs gc when the last one is over 7 days old. Never throws. */
  sweep(products: ProductProfile[], runningItemIds: number[]): Promise<void>;
}
export function createProductSource(config: AppConfig, run?: RunProcess, io?: SourceIo, now?: () => Date): ProductSource
export function mirrorPath(config: AppConfig, product: ProductProfile): string   // <stateDir>/repos/<repoDir>.git
export function workPath(config: AppConfig, itemId: number): string              // <stateDir>/work/<itemId>/repo
```

Decisions:
- Remote URL: `https://dev.azure.com/<org>/<project>/_git/<adoRepository>`, each segment `encodeURIComponent`-ed. First use: `git clone --bare --no-tags <url> <mirror>`.
- Fetch per item: `git fetch --no-tags origin +refs/heads/<source>:refs/demo/<itemId>/head +refs/heads/<target>:refs/demo/<itemId>/base`, cwd the mirror.
- If the head commit is not an ancestor of `refs/demo/<itemId>/head` after the fetch (the branch was force-pushed), fail with `PR <id> head <short sha> is no longer on <branch>; re-add the tag to use the new commit`.
- Worktree: remove an existing one at the path first (`git worktree remove --force --force`), then `git worktree add --detach <workPath> <headCommit>`.
- Overlay: when `product.worktreeOverlay` is set, copy the folder (resolved against the process directory) into the worktree, keeping relative paths, never overwriting an existing file. A missing overlay folder fails with `worktree overlay not found: <path>`.
- `changedFiles`: `git merge-base <headCommit> refs/demo/<itemId>/base`, then `git -c core.quotePath=false diff --name-only <base> <headCommit>`.
- `restore`: `git reset --hard <headCommit>`, `git clean -fd`, then the overlay again.
- `release`: `git worktree remove --force --force <path>`; delete the two refs with `git update-ref -d`; remove `<stateDir>/work/<itemId>`.
- `sweep`: per product with an existing mirror: `git worktree prune`; gc (`git gc --prune=now`) when `<mirror>/last-gc` is missing or older than 7 days, then write the file. Then delete every folder under `<stateDir>/work` whose name is not in `runningItemIds`.
- All git calls on one mirror are serialised with a promise chain keyed by mirror path.
- Every git call gets the auth through the environment (see Global Constraints) and a 10-minute timeout; a non-zero exit throws with the last stderr line, with any `Authorization` value removed.

- [ ] **Step 1: Write failing unit tests** with a fake `RunProcess` that records `cmd`, `cwd`, `env`:
  - first `checkout` clones with the encoded URL `https://dev.azure.com/my-org/my-project/_git/Continia%20Banking`; a second one does not clone.
  - the fetch and `worktree add --detach` argv are as above; a branch `Userstory/RF/Bank Code#1` is one argv element.
  - no argv element and no recorded log line contains the PAT or its base64 form; the env has the three `GIT_CONFIG_*` values.
  - a head commit that is not an ancestor fails with the message above.
  - `changedFiles` returns the lines of the diff output, without empty lines.
  - `restore` runs `reset --hard <sha>` then `clean -fd`.
  - `release` does not throw when every git call fails, and still removes the work folder.
  - `sweep` prunes, deletes work folder `77` when `runningItemIds` is `[88]`, keeps `88`; runs gc when `last-gc` is 8 days old and not when it is 6 days old.
  - two concurrent `checkout` calls on one mirror never have overlapping git calls.
- [ ] **Step 2: Write a failing integration test** (real git, local only): create a temporary upstream repo with `main` and a branch that adds `base-application/New.al`; point a `createProductSource` at it through an injected URL builder; `checkout` → the file exists in the worktree and `git branch --list` in the mirror shows no new local branch; `changedFiles` → `['base-application/New.al']`; write a stray file, `restore` → it is gone; `release` → the work folder is gone and `git for-each-ref refs/demo` is empty.
- [ ] **Step 3: Run** `bun test tests/services/product-source` — Expected: FAIL (module missing).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `bun test tests/services/product-source && bun run typecheck` — Expected: PASS.
- [ ] **Step 6: Commit** `feat: check out a pull request head from the pipeline's own mirror`

### Task 5: App graph and deploy set

**Files:**
- Modify: `src/utils/product-repo.ts`
- Test: `tests/utils/product-repo.test.ts`

**Interfaces:**
- Produces: `ProductApp` carries `name: string`, `dependencies: string[]` (dependency app names) and `dependencyIds: Record<string, string>` (name → id) in addition to what it has; add what is missing.
- Produces: `ownerAppOf(relPath: string, apps: ProductApp[]): ProductApp | undefined` (longest directory match), `repoBuiltAppNames(apps): Set<string>`, `resolveDeployOrder(apps, seedDirs): string[]` (dependency-first, in-repo dependencies only, vendored `external/` apps never followed) — same rules as agent-tester's `al-app-graph.ts`.
- Produces: `branchDeploySet(apps: ProductApp[], product: ProductProfile, localization: string, changedFiles: string[]): string[]` — seeds are the country app directory (`countryAppDir`) plus the owner of every changed file; test apps (`product.testAppSubPaths`) are dropped from the seeds; the result of `resolveDeployOrder` has test apps removed.

- [ ] **Step 1: Write failing tests** on a fixture graph `base-application` ← `import`, `export` ← `banking-w1`; `banking-demo` → `banking-w1`; `base-application-test` → `base-application`:
  - no changed files → `['base-application', 'import', 'export', 'banking-w1']` (dependency-first; siblings in directory order).
  - changed file `banking-demo/src/X.al` → the four above plus `banking-demo` last.
  - changed file only in `base-application-test/` → the four above, no test app.
  - a changed file outside every app (`README.md`) adds nothing.
  - no country app for the localization → only the owners of changed files and their dependencies.
  - `ownerAppOf('base-application-test/a.al')` is the test app, not `base-application`.
- [ ] **Step 2: Run** `bun test tests/utils` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: deploy order for the apps of a pull request`

### Task 6: CLI calls for building from source

**Files:**
- Modify: `src/services/continia-cli.ts`
- Test: `tests/services/continia-cli.test.ts`

**Interfaces:**
- Produces on `ContiniaCli`:

```ts
previewDependencies(envId: string, appDir: string, cwd: string): Promise<string[]>;   // deps install <env> <appDir> --dry-run
downloadSymbols(envId: string, appDir: string, cwd: string): Promise<void>;          // deps download <env> <appDir>
deployApp(envId: string, appDirAbs: string, opts: { cwd: string; ruleset?: string; unpublishDependents?: boolean; timeoutMs?: number }): Promise<DeployAppResult[]>;
export interface DeployAppResult { app: string; compiled: boolean; published: boolean; code?: string; error?: string }
```

Decisions: `deployApp` runs `deploy <env> <absolute app dir> [--ruleset <abs path>] [--unpublish-dependents] --allow-downgrade --json`, never `--workspace-root`, never `--with-deps`. A non-zero exit with parsable JSON on stdout is a result, not an error; a single error object instead of an array becomes one row with `compiled: false, published: false`. Only an exit without usable JSON throws `ContiniaCliError`. Field names are read as in agent-tester's `deployResultSchema`.

- [ ] **Step 1: Write failing tests** with the existing fake `Exec`: the three argv shapes (including `--auth-method` first, as every command in this wrapper); exit 1 with a JSON array → rows returned; exit 1 with a JSON object `{ code: 'symbol-fetch-failed', error: 'x' }` → one failed row; exit 1 with no JSON → throws; `previewDependencies` returns the app names of the dry run.
- [ ] **Step 2: Run** `bun test tests/services/continia-cli.test.ts` — Expected: new tests FAIL.
- [ ] **Step 3: Implement**, and add the three methods to every existing `ContiniaCli` test double.
- [ ] **Step 4: Run** `bun test && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): preview dependencies, download symbols and deploy an app from source`

### Task 7: Publishing the product from the worktree

**Files:**
- Create: `src/services/branch-publish.ts`
- Test: `tests/services/branch-publish.test.ts`

**Interfaces:**
- Consumes: Task 5 (`branchDeploySet`, `repoBuiltAppNames`), Task 6 (CLI methods), `ProductProfile.rulesetSubPath` / `rulesetOverrides`.
- Produces:

```ts
export type BranchPublishResult = { ok: true; apps: string[] } | { ok: false; reason: string; app?: string };
export async function publishBranchApps(
  deps: { cli: ContiniaCli; log: (m: string) => void; sleep?: (ms: number) => Promise<void> },
  args: { envId: string; repoPath: string; product: ProductProfile; apps: ProductApp[]; localization: string; changedFiles: string[]; timeoutMs: number; unpublishDependents?: boolean },
): Promise<BranchPublishResult>
export function compileErrors(output: string, max?: number): string
```

Behaviour, per app in `branchDeploySet` order: install its catalogue dependencies (when the dry run lists apps this repo builds, skip those and install the others one by one by id from `dependencyIds`; a dependency without an id is logged and skipped); download symbols; deploy with the ruleset for that app folder (`rulesetOverrides[dir] ?? rulesetSubPath`, joined to `repoPath`). Retry a deploy that reports a sibling published in this same run as "not published" after 30 s and again after 60 s (agent-tester's `isSiblingRace`). The first row that is not compiled and published ends the run: `reason` is `<code>: <compileErrors(error)>` for `compile-failed`, else `<code>: <error>`. An elapsed `timeoutMs` ends it with `timed out after <n> min`. An empty deploy set returns `{ ok: false, reason: 'no deployable apps' }`.

- [ ] **Step 1: Write failing tests:** order of CLI calls for the Task 5 fixture graph; ruleset override used for `banking-demo`; repo-built dependency skipped and the rest installed by id; a compile failure on `import` stops before `export` and reports `compile-failed: 3 error(s): ...; ... (+1 more)` with `app: 'import'`; sibling race retried twice then accepted; timeout message; empty set.
- [ ] **Step 2: Run** `bun test tests/services/branch-publish.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: publish the product's apps from a pull request worktree`

### Task 8: Pipeline integration

**Files:**
- Modify: `src/services/pipeline.ts`, `src/types/index.ts`, `prompts/` (only if the generate prompt needs the new line as a section; otherwise the pipeline adds it to the brief)
- Test: `tests/services/pipeline.test.ts`

**Interfaces:**
- Consumes: `PrSource` (Task 3), `ProductSource` (Task 4), `publishBranchApps` (Task 7).
- Produces: `WorkItemContext.source?: PrSource`; `PipelineState.source?: PrSource`, `PipelineState.branchPublished?: boolean`; `PipelineDeps.productSource: ProductSource`, `PipelineDeps.publishBranchApps: typeof publishBranchApps`; `PIPELINE_STAGES` gains `'branch'` between `'activate'` and `'deploy'`; `ScriptResult.source?: PrSource`.

Behaviour:
- Fresh run: `state.source = context.source`. Resume: `state.source` as saved (a file without one means `main`), `context.source` ignored.
- With a source: `repoPath = await deps.productSource.checkout(product, itemId, source)` before app discovery; every use of `product.repoPath` in the run (discovery, BC version, country app, paths block, `readDirs`, `installDependencies` cwd) uses `repoPath`. A failed checkout fails the item with `checkout of PR <id> failed: <message>`. `deps.productSource.release` runs in a `finally` around the rest of the run, also when a stage throws.
- The brief gets one line after the title block: `Source: pull request <id>, branch <branch>, commit <8 chars>. The feature is expected in this code; report it as a gap when it is not.`
- `activate` with a source: the activation app only. No `installDependencies` and no catalogue install of the country app (`countryAppInstalled` stays unset): plain `deps install` would install catalogue builds of the product's own apps, which Business Central then refuses to replace. The branch stage installs the external dependencies (filtered) and publishes the country app from the worktree.
- `branch` stage with a source, when `!state.branchPublished`: `enter('branch')`, `restore`, `changedFiles`, `publishBranchApps` with `timeoutMs = config.branchDeployTimeoutMinutes * 60_000` and `unpublishDependents: true` only when `options.resume && state.deployGaps !== undefined`. Failure → `failed('publishing PR <id> failed' + (app ? ' at ' + app : '') + ': ' + reason)`. Success sets `state.branchPublished = true` and saves.
- Without a source nothing above runs and the `branch` stage is never entered.
- Every `ScriptResult` (success and failure) carries `source` when there is one.

- [ ] **Step 1: Write failing tests:**
  - no source: the recorded CLI calls and `onStage` sequence equal today's (assert the existing sequence explicitly), `productSource.checkout` never called.
  - with a source: stage order `profile, generate, validate, provision, activate, branch, deploy, verify`; every agent stage gets `readDirs` equal to the worktree path; the paths block names the worktree path; the brief contains the `Source:` line; the country app is not installed by id; `restore` is called before `publishBranchApps`, which gets the changed files; result has `source`.
  - `publishBranchApps` fails → status `failed`, message `publishing PR 63104 failed at import: compile-failed: ...`, `release` called once.
  - an agent stage throws → `release` still called once.
  - checkout fails → `failed`, no agent stage ran.
  - resume with `state.source` and `branchPublished: true`: checkout at the saved commit, `publishBranchApps` not called.
  - resume where `context.source` differs from `state.source`: the saved one wins.
  - resume of a state file without `source` while `context.source` is set: runs on `main`.
- [ ] **Step 2: Run** `bun test tests/services/pipeline.test.ts` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Add `productSource` and `publishBranchApps` to `defaultPipelineDeps` and to the test deps helper.
- [ ] **Step 4: Run** `bun test && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(pipeline): build and publish the product from a pull request`

### Task 9: Processor, watcher, comment and ledger

**Files:**
- Modify: `src/services/processor.ts`, `src/services/watcher.ts`, `src/services/cost-ledger.ts` (or where `RunRecord`/`LedgerRecord` is built), `src/types/index.ts`
- Test: `tests/services/processor.test.ts`, `tests/services/watcher.test.ts`

**Interfaces:**
- Consumes: `selectSource`, `SourceError` (Task 3), `ScriptResult.source` (Task 8), `ProductSource.sweep` (Task 4).
- Produces: `ProcessorDeps.selectSource`, `ProcessorDeps.fetchItem: (config, id) => Promise<WorkItemResponse>`; `LedgerRecord.sourceRef?: string`; `Job.sourceRef?: string` in `src/services/jobs.ts` (the dashboard shows its Branch chip from it); `WatcherDeps.sweepSources: (config: AppConfig, runningItemIds: number[]) => Promise<void>`.

Behaviour:
- After the product is chosen and before the pipeline runs: when `item.relations` is `undefined`, fetch the item again with `deps.fetchItem` (the watcher's batch has no relations). Then `selectSource`. Local briefs have no relations and skip this.
- `SourceError` → same handling as `productProblem`: comment with the message (not in a dry run), tag removed, zero-cost ledger line, no pipeline run.
- `context.source` is passed to the pipeline. Its notes are kept for the comment.
- Success and failure comments get, right after the first line: `Built from PR <id> (<branch>, commit <8 chars>).` and then each note on its own line. Nothing is added for `main` with no notes; notes alone are added when there is no source.
- Ledger: `sourceRef: 'pr:<id>@<8 chars>'` when the result has a source. The job on the jobs board gets the same `sourceRef` as soon as the source is selected.
- Watcher: at the start of every poll cycle call `deps.sweepSources(config, [])` (no item runs between cycles); a rejection is logged and does not stop the cycle. Default implementation: `createProductSource(config).sweep(config.products, ids)`.

- [ ] **Step 1: Write failing tests:** item without relations → `fetchItem` called once and its relations used; item with relations → not called; `SourceError` → comment text, tag removed, zero-cost ledger line, `runPipeline` not called; dry run posts nothing; success comment contains `Built from PR 63104 (Userstory/RF/BankCodeLookup, commit 1a2b3c4d).` and the note line; comment for `main` is byte-identical to today's; ledger line has `sourceRef`; the tracked job has `sourceRef` for a PR item and none for `main`; watcher calls `sweepSources` once per cycle and survives its rejection.
- [ ] **Step 2: Run** `bun test tests/services/processor.test.ts tests/services/watcher.test.ts` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(processor): pick the pull request of a work item and report it`

### Task 10: Overlay, deployment files and docs

**Files:**
- Create: `config/worktree-overlay/banking/Banking Rulesets/continia.appsource.ruleset.json` (copy from `C:\GeneralDev\DevOpsPullers\agent-tester\config\worktree-overlay\banking\Banking Rulesets\`), `config/worktree-overlay/banking/README.md`
- Modify: `.gitignore`, `Dockerfile` (only if `config/` is not copied into the image), `.env.example`, `README.md`, `DEPLOY.md`, `CLAUDE.md`, `src/cli/index.ts` (help text)
- Test: `tests/products/profile.test.ts`

Decisions: `.gitignore` gets `config/worktree-overlay/**/.cli-ruleset*.json` and `config/worktree-overlay/**/Compiler.ruleset.json` only if agent-tester ignores them too (check its `.gitignore`; mirror it). The overlay README says which files must be copied on the VM and from where. `DEPLOY.md` gets a section "Demos from a pull request" with the roll-out steps of the spec (PAT scope Code (Read), overlay files, first-run mirror clone, disk use, `PR_BRANCH_DEMOS=false` as the switch). `README.md` gets a short section under "Products".

- [ ] **Step 1: Write a failing test:** every profile in `products/` whose `worktreeOverlay` is set points at a folder that exists in the repo.
- [ ] **Step 2: Run** `bun test tests/products` — Expected: FAIL (folder missing).
- [ ] **Step 3: Add the files and the doc changes.**
- [ ] **Step 4: Run** `bun test && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `docs: deployment and overlay for demos from a pull request`

### Task 11: Dashboard chip (other repo)

**Repo:** `C:\GeneralDev\DevOpsPullers\monitor-the-situation`, new branch `feat/videoscripts-branch-chip` from `main`. Do not push.

**Files:**
- Modify: `src/state/videoscripts.ts`
- Test: the test file that covers it (find with `grep -rl videoscripts tests/`)

Decisions: add `{ phase: 'branch', label: 'Branch', hint: "the product built and published from the item's pull request" }` between `activate` and `deploy`. The chip is shown only for a job whose `jobs.json` entry has `sourceRef`; (Task 9 writes it).

- [ ] **Step 1: Write failing tests:** a job with `sourceRef` and phase `branch` shows the chip as active; a job without `sourceRef` has no `Branch` chip and the same chips as today.
- [ ] **Step 2: Run** `bun test tests/` in that repo — Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests/ && bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: Branch chip for video items built from a pull request`
