# CLAUDE.md

## Project Overview

CreateScriptsForVideos watches Azure DevOps for work items tagged `create script` and turns each one into a complete demo package for a Continia product feature (Banking today; see `products/`): a Markdown recording script, a demo-data PTE (AL extension), and a running Business Central environment with everything published. `src/services/pipeline.ts` runs each item through generate, validate, provision, activate, deploy and verify; an item with a pull request gets a `branch` step before deploy. Generate, validate and deploy are separate agent sessions (prompts in `prompts/`, skills in `.claude/skills/`), each with its own model and limits. The environment steps are plain code against the continia CLI.

## Architecture

- **Runtime:** Bun (TypeScript)
- **Validation:** Zod for environment config
- **AI:** @anthropic-ai/claude-agent-sdk for Claude integration
- **Testing:** Bun's built-in test framework

## Key Patterns

- **Dependency injection** via interfaces on all services for testability
- **Exponential backoff retry** on Azure DevOps API calls — 429 always retried honoring Retry-After; 5xx/network only on idempotent requests
- **Tag-driven queue** — the work-item tag is the queue, removed after each attempt; the only saved state is per-item `pipeline-state.json` for `--resume`
- **Polling watcher** with graceful SIGINT/SIGTERM shutdown
- **Staged pipeline** — per-stage model, effort and limits; structured output via JSON schema; resumable via `pipeline-state.json`
- **Tag-driven discovery** — WIQL narrows to candidates by tag substring + the products' area paths; exact tag match in code
- **Videos in other languages** — a video item with a language tag (`video da-DK`; the prefix is `VIDEO_LANGUAGE_TAG_PREFIX`) gets its English video first, then the same steps recorded again per language on an environment of that language's localization (the product profile's `languages` maps one to the other). The recording is written once, in English, and targets AL names; the recorder turns its values into what that client shows (`src/video/localize.ts`: option captions from the translation files in the packages, numbers and dates in the region's form) and the `localize` stage writes `narration.<tag>.yml`. Each language has its own folder `<item>/<tag>/` with its own PTE copy, state file and video; a language that fails costs its video, never the item. What a language needs besides the product's translations is in `config/video-locales/<tag>.json`
- **Product profiles** — `products/<key>.json` holds what differs per product (area paths, repo, identity, activation, country apps); the item's area path selects one, and pipeline code reads the profile, never a product constant
- **PR branch demos** — an item that links an active PR to `main` is built from the PR head commit, and an item whose PR to `main` is completed is built from the newest commit on `main`: `src/services/product-source.ts` keeps a bare mirror and a detached checkout per item under `STATE_DIR`, and the `branch` stage publishes the changed apps. `PR_BRANCH_DEMOS=false` turns it off; an unreadable PR fails the item, never falls back to `main`
- **Flows that take a file** — the files attached to a work item are downloaded into `<item>/files/` (`src/services/item-files.ts`) and named in the brief. When the flow asks for a file from the computer and the item carries it, the recording gives it with an upload step (`type: invoke`, target `- upload: <file name>`; `src/video/upload.ts` answers the web client's upload dialog), and the PTE answers the conversion call the file leads to with the file's own rows (skill `demo-external-services`, "A call a subscriber can take over"). Without the file the PTE seeds the rows and the script uses the entry point that works on stored rows
- **Demo seam** — a flow that needs an answer from a bank, Ponto or a payment service provider is built from source with 13 added lines and two copied files from `config/demo-seam/`, and the demo PTE answers the HTTP calls with canned data (skill `demo-external-services`, recipes in its `recipes/` folder). The seam exists only in the per-item checkout, never in the product repository. A seam item without a pull request is built from the newest commit on `main`; a seam that cannot be applied fails the item

## Fixing a failed run

A fix for a failed run must let the agent stages and the recorder work out similar cases by themselves next time. Never make a fix that only serves the work item that failed.

- Prefer a general mechanism: a tool that finds the fact (the `symbols` search by word), a check that rejects the whole class of mistake (a lint rule), a recorder behavior that holds for any page or list.
- A rule in a prompt or skill states the general method first. A concrete case (a page name, an item number) may follow only as an example of the method.
- Don't put the failing item's names, values or steps into code, prompts or recipes as the solution.
- Test for every fix: would it have helped a different feature with the same kind of problem? If not, widen it.

## Commands

- `bun test` — run all tests
- `bun run typecheck` — TypeScript type checking
- `bun run start` — start the watcher
- `bun run once` — single poll cycle

## File Layout

- `products/` — one product profile per JSON file
- `src/products/` — profile schema and loader, area path to product
- `src/config/` — Zod env validation
- `src/sdk/` — Azure DevOps REST client (WIQL queries, work item CRUD)
- `src/server/` — internal control API for the monitor dashboard (DemoPortal sign-in)
- `src/services/` — processor, watcher, pipeline, agent stages, continia CLI wrapper, pruner
- `config/worktree-overlay/` — per-product files copied into a PR checkout (a ruleset not in Git; see config/worktree-overlay/README.md)
- `config/video-locales/` — per video language: voice, speed and spoken abbreviations (see config/video-locales/README.md)
- `config/demo-seam/` — per-product seam files copied into a seam item's checkout (see config/demo-seam/README.md)
- `src/types/` — shared interfaces
- `src/cli/` — entrypoint (`watch`, `run-once`, `test-item [--resume]`)
- `src/video/` — demo video: recording lint, BC replay session, cosmetic staging, narration, composition
- `prompts/` — agent stage prompts (`invariants.md` plus one per stage), appended to the Claude Code system prompt
- `.claude/skills/` — demo-data-orchestrator, demo-data-validator, demo-spec-generator, demo-external-services, continia-* CLI skills
- `tests/` — mirrors src/ structure
