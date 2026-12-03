# CreateScriptsForVideos

Watches Azure DevOps for work items tagged `create script` and turns each one into a complete demo package for a feature of a Continia product (Continia Banking today): a Markdown recording script, a demo-data PTE (AL extension), and a running Business Central environment with everything published.

## How it works

1. The watcher polls Azure DevOps for work items with the tag. WIQL narrows candidates by tag and by the area paths of the configured products; the exact tag match happens in code. The item's area path selects the product (see [Products](#products)).
2. For each item the pipeline runs these steps:

   | Step | Done by | Result |
   |---|---|---|
   | Generate | Agent (`prompts/generate.md`, `demo-data-orchestrator` skill) | PTE folder and recording script |
   | Validate | Agent (`prompts/validate.md`, `demo-data-validator` skill) | Blockers fixed or reported |
   | Provision | Code (`continia env create` / `start`) | Fresh environment; profile derived from the product repo's BC version and `CONTINIA_ENV_LOCALIZATION` |
   | Activate | Code (`continia deps install-by-id`, `deps install`) | Continia activation app, then the country app (e.g. Continia Banking - W1) and its dependencies installed |
   | Deploy | Agent (`prompts/deploy.md`, `continia-deps` / `continia-deploy` skills) | PTE (and `banking-demo` if needed) published |
   | Verify | Code (`continia env apps`, `env users`) | PTE confirmed installed, credentials collected |

3. The script is attached to the work item, and a comment carries the environment URL and credentials. On failure, the comment explains why and lists any environment that is still running.
4. The tag is removed after each attempt. Re-adding it requests a new run. To correct a result, comment what to change (the flow to show, the demo data wanted) and then re-add the tag. Comments posted after the pipeline's last post go to the agents as feedback that overrides the description, and the generate stage revises the previous script and PTE instead of starting over.

Items tagged `create video` run the same steps, then record the demo in the environment with BC's own replay engine, narrate it and attach `demo-video-<id>.mp4` (a draft for review). After deploy, a recording stage turns the script into a BC Page Scripting recording (`recording.yml`) and narration, using the PTE's symbol packages for exact page, field and action names (`symbols` / `recording-check` CLI tools). The code checks it again before recording; see `src/video/` and `prompts/recording.md`.

A list row is picked by a value it shows: a `set-current-row` step with `targetRecord.where.value` (its key, such as `PONTO-NEW`) is done by the recorder itself, not by the engine (`src/video/row-pick.ts`). It looks for the one row with a cell that shows exactly that value (trimmed, without case; a prefix is no match and a number is compared as text), moves the cursor to the right end of that cell and clicks it, then checks that the row is current. A value that two rows show fails the step; the check covers the rows read up to the first match, not rows further down. When no row in view shows the value, the recorder scrolls the list to its top and then down a page at a time (up to 40 pages); that scrolling is built but not yet proven on a real long list. A step with `relative` is still played by the engine, and lint reports a step with both forms or neither.

Each agent stage has its own model, effort, turn cap, budget cap and timeout. See `.env.example`.

## Products

What differs between products lives in a product profile, one JSON file per product under `products/`. `products/banking.json` is the only one today. A profile names the product's Azure DevOps area paths, its repo folder, how its country apps are laid out, the identity a demo-data PTE takes for internal access, and how the PTE activates the product. The fields are described in [the design](docs/superpowers/specs/2026-11-20-multi-product-design.md#product-profile) and validated at start-up (`src/products/profile.ts`).

- A work item belongs to the product whose area path is the item's area path or an ancestor of it; the deepest match wins.
- An item under no product's area path, or whose product repo is not on the server, fails with a comment and loses its tag.
- Each product's repo is a read-only clone at `PRODUCT_REPOS_DIR/<repoDir>`.
- `test-item --product <key>` forces a product; a local brief defaults to `banking`.

To add a product: add `products/<key>.json`, clone its repo under `PRODUCT_REPOS_DIR`, and mount it in the compose file. Products without an internal-access identity, and products that need another product installed first, are rejected for now with a clear error; support for them is planned in the design.

### Demos from a pull request

A feature is often demoed before it is merged. When the work item links an active pull request that targets `main` in the product's repository (`adoRepository` in the profile), the pipeline builds the demo from that PR instead of from `main`.

- The agents read the PR head commit, in a checkout of their own. The head commit is pinned at the start of the run, even if the branch moves.
- A new `branch` step runs between Activate and Deploy. It compiles and publishes the country app and every app that owns a changed file, with their in-repo dependencies, from the checkout. Test apps (`testAppSubPaths`) are never published. For a PR item the country app does not come from DemoPortal.
- Several active PRs: the highest id wins, and the comment names the others. A PR to another branch is named and not used.
- No active PR, but a completed PR to `main`: the feature is merged and not in a released app yet. The item is built from the newest commit on `main`, with the same `branch` step: the country app and every app the PR's merge commit changed. The comment says `Built from main, commit <sha> (PR <id> is completed).`
- No active and no completed PR: the item uses the released apps, as before, unless it needs the demo seam (see below). Then it is built from the newest commit on `main`.
- If a PR cannot be read, the item fails. It does not fall back to `main`. A 401 or 403 means the PAT needs the Code (Read) scope.
- The comment says `Built from PR <id> (<branch>, commit <8 chars>).` The ledger line gets `sourceRef` (`pr:<id>@<8 chars>`), and the job board shows it.
- To build again from newer commits, re-add the tag. `--resume` reuses the commit saved in `pipeline-state.json`. `test-item --brief` has no work item links and always uses `main`.

The checkout lives under `STATE_DIR`: a bare mirror at `repos/<repoDir>.git` and one checkout per running item at `work/<itemId>/repo`. The mirror is created with `git init`, not a clone. The first item fetches only the two branches of its PR. The mirror keeps the target branch in `refs/mirror/<branch>` between items, so later items download only new commits. The checkout is removed after each item, whether it succeeded or failed. At the start of each poll cycle the watcher prunes leftovers from a crash (it keeps the checkout of an item that another live process, such as `test-item --resume`, is running), and once a week it runs `git gc` on the mirror. Estimated disk use: about 270 MB per product repo at rest (the history of `main`), plus about 250 MB for each item that is running. The shared read-only clone under `PRODUCT_REPOS_DIR` is never touched.

Settings: `PR_BRANCH_DEMOS` (default `true`; `false` turns the feature off), `BRANCH_DEPLOY_TIMEOUT_MINUTES` (default `45`) and `STATE_DIR`. The profile fields are `adoRepository`, `testAppSubPaths`, `worktreeOverlay`, `rulesetSubPath` and `rulesetOverrides`. The overlay folder carries the ruleset file that is not in Git (`.cli-ruleset.json`); see [config/worktree-overlay/README.md](config/worktree-overlay/README.md). Roll-out steps are in [DEPLOY.md](DEPLOY.md#demos-from-a-pull-request). The reasons behind the design are in [the design](docs/superpowers/specs/2026-11-30-pr-branch-demo-design.md).

### Demo seam

Some flows cannot go on without an answer from a bank, Ponto or a payment service provider, and a demo environment has no agreement with them. For such an item the generate stage sets `demoSeam`, and the pipeline builds the product from source with a demo seam: 13 added lines in the product's HTTP client and two copied files from `config/demo-seam/`. The demo PTE then answers the product's HTTP calls with canned data, guided by the skill `demo-external-services` (`.claude/skills/demo-external-services/`; the recipes for known flows are in its `recipes/` folder).

- The seam is applied only in the per-item checkout under `STATE_DIR`. It never reaches the product repository, and a seam that cannot be applied fails the item.
- A seam item without a pull request is built from the newest commit on `main`. An item with a pull request is built from the PR as before.
- The comment says which services are canned and which recipes were used, and that the environment is not for testing. The environment name ends in ` (demo seam)`.

## Getting started

```bash
bun install
cp .env.example .env     # fill in Azure DevOps, continia and Anthropic settings
bun test
bun src/cli/index.ts help
bun src/cli/index.ts test-item <id>            # one item, no ADO writes (still provisions an env)
bun src/cli/index.ts test-item <id> --resume   # continue a failed item from its last good step
bun src/cli/index.ts test-item --brief brief.md --video   # local brief (# Title + description), no ADO
bun run start                                  # watcher
```

Deployment on the VM (Docker) is described in [DEPLOY.md](DEPLOY.md).

## Project structure

```
products/                      # One profile per Continia product (banking.json)
prompts/                       # Agent stage prompts (invariants + one per stage)
config/demo-seam/              # Seam files copied into a seam item's checkout
.claude/skills/                # Skills the agent stages use
src/
├── cli/index.ts               # CLI entry point (watch, run-once, test-item)
├── config/index.ts            # Zod-based environment validation, per-stage settings
├── products/                  # Product profile schema and loader; area path to product
├── sdk/azure-devops-client.ts # Azure DevOps REST client with retry
├── services/
│   ├── watcher.ts             # Polling loop with graceful shutdown
│   ├── processor.ts           # Work item in, comment and attachment out
│   ├── pipeline.ts            # The staged per-item pipeline
│   ├── agent-stage.ts         # One Agent SDK session per stage
│   ├── continia-cli.ts        # Typed wrapper over the continia CLI
│   └── pruner.ts              # Deletes old output folders
└── types/index.ts             # Shared interfaces
tests/                         # Mirrors src/
```

## Commands

| Command | Description |
|---------|-------------|
| `bun run start` | Start the watcher (polls every N minutes) |
| `bun run once` | Run a single poll cycle and exit |
| `bun src/cli/index.ts test-item <id> [--resume] [--product <key>]` | Process one work item without ADO writes |
| `bun test` | Run all tests |
| `bun run typecheck` | TypeScript type checking |

Add `--dry-run` to `watch` or `run-once` to skip Azure DevOps writes. The pipeline still runs at full cost.

## Patterns

See [PATTERNS.md](PATTERNS.md).
