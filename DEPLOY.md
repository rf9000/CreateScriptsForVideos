# VM Deployment (Docker)

Runs as a Docker container on the same Azure VM as `DevOpsInvestigateWorkItems`,
under `~/teams/continia-banking/`. The watcher polls Azure DevOps, and for each opted-in
work item the Claude agent generates a recording script + demo-data PTE and provisions a
fresh BC environment via the `continia` CLI.

This mirrors the investigate tool's deployment. The differences, all because this tool
*builds and publishes* rather than just reading code:

| | Investigate tool | This tool |
|---|---|---|
| External binaries | none | `continia` (linux) + a Linux `alc` + the AL language-server plugin |
| Output | comments only | **writable** `/app/output` volume (PTE + script) |
| Cloud side effects | none | creates BC environments per item (cost + cleanup) |
| Deploy = `git pull`? | yes | **no** — the binaries + token are provisioned out of band |

## Prerequisites

- SSH access to the VM; an Anthropic API key (the container runs on API billing via
  `ANTHROPIC_API_KEY` — no Claude Code OAuth needed)
- The `continia-linux` binary
- A Linux `alc` (AL compiler) — extracted from the AL extension `.vsix` (below)
- The AL language-server plugin, linux variant (below)

## Directory structure

```
~/repos/continia-banking/                         # cloned once, mounted :ro (shared with investigate)
~/tools/continia-linux                            # the linux CLI binary (chmod +x)
~/tools/al/al-ext-18.1/extension/bin/             # AL compiler 18.1: alc + analyzers (from the .vsix)
~/tools/dotnet10/                                 # .NET 10 runtime for alc (shared with devops-coder)
~/tools/claude-code-lsps/al-language-server-go-linux/   # AL language-server plugin (linux)
~/teams/continia-banking/
  docker-compose.yml                              # shared; add the create-scripts-for-videos service
  .env.create-scripts                             # secrets (PAT, CONTINIA_API_TOKEN, ANTHROPIC_API_KEY)
  output/                                         # generated PTEs + scripts, per work item (browsable)
  CreateScriptsForVideos/                         # this repo (cloned)
```

## Initial setup

1. SSH in and clone this repo next to the investigate one:
   ```bash
   cd ~/teams/continia-banking
   git clone <create-scripts-repo-url> CreateScriptsForVideos
   ```
2. continia-banking is already cloned under `~/repos/` for the investigate tool — reused as-is.
3. Provision the continia binary and make it executable:
   ```bash
   mkdir -p ~/tools
   cp /path/to/continia-linux ~/tools/continia-linux
   chmod +x ~/tools/continia-linux
   ~/tools/continia-linux --version
   ```
4. Provision the AL compiler (see [AL compiler](#al-compiler)) and the LSP plugin
   (see [AL language-server plugin](#al-language-server-plugin)).
5. `cp CreateScriptsForVideos/.env.create-scripts.example .env.create-scripts` and fill in
   `AZURE_DEVOPS_PAT`, `CONTINIA_API_TOKEN`, `ANTHROPIC_API_KEY`, and (for `create video` items)
   `OPENAI_API_KEY`. For DemoPortal you can instead use Azure AD: set
   `CONTINIA_AUTH_METHOD=azure-ad`, leave `CONTINIA_API_TOKEN` empty, start the container, and
   sign in once with `docker compose exec -u claude create-scripts-for-videos continia auth login`
   (device code). The session is saved on the `create-scripts-state` volume, survives rebuilds,
   and refreshes itself; `continia auth status` shows whether it is still valid. When the session
   is gone, tagged items wait (they keep their tag) and the monitor dashboard shows a "Sign in"
   button on the card, once the monitor's compose override gives this service `CONTROL_PORT=8080`
   and the `agent-control` network and the monitor has `VIDEOSCRIPTS_URL`. This file lives at the
   team root next to `docker-compose.yml` (where `env_file:` resolves it), NOT inside the repo.
   The agent authenticates with the API key (API billing) — unlike the investigate tool, no
   host `~/.claude` OAuth mount is used, so there is nothing to re-authenticate.
6. Merge the `create-scripts-for-videos` service from this repo's `docker-compose.yml` into the
   shared team `docker-compose.yml`, and add the two named volumes. Confirm the host volume
   paths match your layout.
7. Validate, build, and start:
   ```bash
   docker compose config                                  # validates the merged YAML
   docker compose build create-scripts-for-videos
   docker compose up -d create-scripts-for-videos
   docker compose logs -f create-scripts-for-videos
   ```

## AL compiler

`continia compile` / `continia deploy` need a Linux `alc`. Resolution order (from the
`continia-deploy` skill): `CONTINIA_ALC_PATH` → AL VS Code extension's bundled alc →
`altool`'s `al compile` (analyzers may not load in that fallback). We supply our own via
`CONTINIA_ALC_PATH`. Use the version the other agents on the VM use (`18.1.2842859` on
2026-12-01, in `~/tools/al/al-ext-18.1`): a demo from a pull request compiles the product
itself, and an older compiler fails on newer runtime features (`18.0.2293710` does not know
`Record.IsDirty`, which Banking uses). The commands below show the layout for `18.0.2293710`;
from 18.1 on `alc` sits directly in `bin/` and needs the .NET 10 runtime, which the VM keeps in
`~/tools/dotnet10`:

```bash
mkdir -p ~/tools/al && cd ~/tools/al
curl -L --compressed -o al.vsix \
  "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/ms-dynamics-smb/vsextensions/al/18.0.2293710/vspackage"
file al.vsix    # expect "Zip archive"; if "gzip": mv al.vsix a.gz && gunzip a.gz && mv a al.vsix
unzip -q al.vsix -d al-ext
chmod +x al-ext/extension/bin/linux/alc al-ext/extension/bin/linux/altool al-ext/extension/bin/linux/aldoc
al-ext/extension/bin/linux/alc --version   # sanity on the host
```

`alc` is a .NET app; its runtime dep `libicu` is installed in the Dockerfile so it also runs
inside the container. The whole `bin/` is mounted (`/opt/al/bin`) so the `Analyzers/` DLLs
resolve relative to `alc`. Mount + env are in `docker-compose.yml`:
`/home/azureuser/tools/al/al-ext-18.1/extension/bin:/opt/al/bin:ro`,
`/home/azureuser/tools/dotnet10:/usr/share/dotnet:ro`, `CONTINIA_ALC_PATH=/opt/al/bin/alc` and
`DOTNET_ROOT=/usr/share/dotnet`. Check it with
`docker compose exec create-scripts-for-videos sh -c '"$CONTINIA_ALC_PATH" | head -1'`.

## AL language-server plugin

The agent loads an AL language server as a local Claude Code plugin (improves data-dependency
tracing; without it the skills fall back to Grep/Read). Use the **linux** variant from the
`claude-code-lsps` marketplace — your local install is the Windows variant and won't run in the
container. The binaries are committed (no Git-LFS, no Go build needed):

```bash
git clone https://github.com/SShadowS/claude-code-lsps.git ~/tools/claude-code-lsps
chmod +x ~/tools/claude-code-lsps/al-language-server-go-linux/bin/*
```

The plugin root is the `al-language-server-go-linux` folder (it contains `plugin.json` and a
`.lsp.json` that launches `bin/al-lsp-wrapper`). Mount + env are in `docker-compose.yml`:
`/home/azureuser/tools/claude-code-lsps/al-language-server-go-linux:/opt/al-lsp-plugin:ro` and
`LSP_PLUGIN_PATH=/opt/al-lsp-plugin`. (Optional — leave both out to run with the Grep/Read fallback.)

## Deploying changes

Service code updates via git; **the binaries and token do not.**
```bash
cd ~/teams/continia-banking/CreateScriptsForVideos && git pull && cd ..
docker compose build --no-cache create-scripts-for-videos
docker compose up -d create-scripts-for-videos
```
To update the continia binary / alc / LSP plugin, replace the files under `~/tools/` and
`docker compose restart create-scripts-for-videos` (no rebuild — they're mounted).

## Demos from a pull request

An item whose work item links an active pull request to `main` is built from that PR (see the README, section "Demos from a pull request"). Do these steps once on the VM.

1. **PAT scope.** `AZURE_DEVOPS_PAT` in `.env.create-scripts` needs the Code (Read) scope. Without it Azure DevOps answers 401 on the Git API, and an item with a PR fails with a message that says so. Items without a PR are not affected.
2. **Overlay files.** Banking compiles with `Banking Rulesets/.cli-ruleset.json`. It is not in Git, so it cannot be baked into the image. It exists only in agent-tester's overlay folder. (`Compiler.ruleset.json`, the ruleset for `banking-demo`, is tracked in the Continia Banking repo and needs no copying.) The image already holds `config/` (the Dockerfile has `COPY . .`), so only `.cli-ruleset.json` needs a route into the container. `docker-compose.yml` has a read-only bind mount for it:
   ```
   /home/azureuser/teams/continia-banking/agent-tester/config/worktree-overlay/banking/Banking Rulesets
     -> /app/config/worktree-overlay/banking/Banking Rulesets  (ro)
   ```
   The host folder was checked on 2026-12-01. It holds exactly `.cli-ruleset.json` and `continia.appsource.ruleset.json`. If agent-tester moves, change the host side of the mount. Merge this line into the shared team compose file with the rest of the service block. The mount is a real line, not a comment. The alternative is to copy the file into this repo's overlay folder before the build; see `config/worktree-overlay/README.md`.

   After step 3, check the mount before the first pull request item runs:
   ```bash
   docker compose exec create-scripts-for-videos ls -a "/app/config/worktree-overlay/banking/Banking Rulesets"
   ```
   It must list `.cli-ruleset.json` and `continia.appsource.ruleset.json`. If the host folder is missing, Docker creates it empty, the listing shows nothing, and the first compile of a pull request item fails.
3. **Deploy.** Pull, rebuild and restart as in [Deploying changes](#deploying-changes). No new volume is needed: the mirror and the checkouts live on the existing `/app/.state` volume.
4. **First item.** The mirror is created with `git init --bare` and a configured remote, so there is no long first download. The first item with a PR fetches only its two branches; the target branch stays in the mirror for the next items.
5. **Check.** Re-add the tag on work item #88913 while PR 63104 is open. The comment should say `Built from PR 63104 (...)`, and the recording should get past the SWIFT code lookup.

Disk use (estimates). About 270 MB per product repo at rest: the mirror keeps the history of `main` in `refs/mirror/main` between items, so each later item downloads only new commits. Add about 250 MB for each item that is running (its checkout). The VM disk was 80% full on 2026-11-30 (26 GB free), so watch `docker system df` and the size of `/app/.state/repos`. The checkout of each item is removed when the item ends, even on failure. After a crash, the next poll cycle prunes what was left. Once a week the watcher runs `git gc` on the mirror.

Switch. Set `PR_BRANCH_DEMOS=false` in `.env.create-scripts` and run `docker compose up -d create-scripts-for-videos`. Every item then uses `main` and no PR is looked up. `BRANCH_DEPLOY_TIMEOUT_MINUTES` (default 45) limits the `branch` step. The step takes clearly longer than the catalogue install, because it builds about eight apps.

## After a VM restart / troubleshooting

Identical to the investigate tool — see its README sections
"Starting After VM Restart" and "Troubleshooting". (The "Re-authenticating Claude Code"
section does not apply here: this tool authenticates via `ANTHROPIC_API_KEY`, not OAuth.)
The non-root `claude` user, root-then-drop entrypoint, and `chown -R` on volumes work the
same way here.

## Operational notes

- **Cost/cleanup:** each processed item provisions a fresh BC environment and leaves it running.
  The profile is the lowest published one satisfying continia-banking's `app.json` BC version, in
  `CONTINIA_ENV_LOCALIZATION` (default `base`); set `CONTINIA_ENV_PROFILE_ID` only to pin one. Track environments and prune old ones (still
  manual). Each agent stage logs its cost, turns and duration; cap spend per stage with
  `STAGE_<S>_MAX_BUDGET_USD`. On-disk
  output is pruned automatically: the watcher deletes `output/<id>/` folders older than
  `OUTPUT_RETENTION_DAYS` (default 14; set `0` to disable) at the end of each poll cycle. The
  script content survives as the ADO work-item comment and the PTE is rebuildable, so this loses
  nothing irreplaceable.
- **Tag is the queue:** discovery is driven entirely by the work-item tag, which is removed after
  every attempt that reached the pipeline (success or failure). Failures do not auto-retry; re-add
  the tag to request a fresh run. A failure before the pipeline starts (e.g. Azure DevOps briefly
  unavailable) keeps the tag, so the next cycle retries it.
- **Run ledger:** every run that reached the pipeline appends one line to
  `/app/.state/cost-ledger.jsonl` (`STATE_DIR`, default `.state`; or `COST_LOG_PATH`): work item,
  title, outcome, mode, per-stage usage, `runCostUsd` and `costUsd` (the item's spend so far,
  across retags). A failed run also gets `reason` (first line) and `error` (full message, capped
  at 8000 characters). Dry runs (`test-item`) record nothing. The dashboard reads this file for
  the processed list and the full history. `/app/.state/jobs.json` holds the items in flight and
  the step each is on (profile, generate, validate, provision, activate, branch, deploy, verify, recording,
  video, deliver), for the dashboard's stage chips. The monitor reads both files from inside the
  container through docker-socket-proxy, so no volume needs mounting into it.
- **Resuming a failed item:** each item's output folder holds `pipeline-state.json` (no
  credentials). Run `docker compose exec -u claude -e HOME=/home/claude create-scripts-for-videos bun
  src/cli/index.ts test-item <id> --resume` to continue from the last good step (as `claude`, the
  watcher's user: a root run leaves files the watcher cannot sweep, and git refuses a repository
  owned by another user), e.g. reuse the generated PTE and the
  provisioned environment after a deploy failure. A resumed `create video` item stays a video item
  (the mode is saved in `pipeline-state.json`); add `--video` to turn a script-only item into a
  video item. A second recording reuses the same environment, so the comment warns that the demo
  data may no longer be in its starting state.
- **Demo videos (`create video` tag):** the image contains Chromium (Playwright, installed at
  `/ms-playwright`) and the recorder runs headless inside the container. Each video item writes
  `recording.yml`, `narration.yml`, `video/` (raw webm, per-step screenshots) and `demo.mp4` in
  `output/<id>/`; the mp4 is attached to the work item unless it exceeds 130 MB.
- **Never write into continia-banking:** `PTE_OUTPUT_DIR`/`WORKSPACE_OUTPUT_DIR` point at the
  writable `/app/output` volume, separate from the `:ro` banking mount. Keep it that way.
- **Output is browsable on the host:** `/app/output` is bind-mounted to
  `~/teams/continia-banking/output`, so each item's PTE + script land at
  `~/teams/continia-banking/output/<workItemId>/`. The container writes as the `claude`
  user (uid 1001), so files there are owned by uid 1001 — readable by azureuser; use `sudo` to
  delete. Create the folder before first start: `mkdir -p ~/teams/continia-banking/output`.
