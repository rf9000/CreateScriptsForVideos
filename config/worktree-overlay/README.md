# Worktree overlays

When a work item has an open pull request, the pipeline checks out the PR head commit and builds the product from it. A product's overlay folder holds files that the checkout needs and the product repo does not track. The pipeline copies everything in the folder into the checkout at the same relative path, and never overwrites a file the checkout already has.

A product profile points at its folder with `worktreeOverlay`. Because every file is copied, this README sits outside every overlay folder, and no file may sit directly in an overlay folder (a test checks this). Put files in subfolders that mirror the repo.

## Banking (`banking/`)

`products/banking.json` names the folder (`worktreeOverlay`) and the rulesets (`rulesetSubPath`, `rulesetOverrides`).

| File | Where it comes from | Used for |
|---|---|---|
| `Banking Rulesets/continia.appsource.ruleset.json` | In this repo, and also in agent-tester's folder | AppSource rules |
| `Banking Rulesets/.cli-ruleset.json` | Server only: agent-tester's folder | Default ruleset for every app (`rulesetSubPath`) |

`Banking Rulesets/Compiler.ruleset.json` (the ruleset for `banking-demo`) is tracked in the Continia Banking repo, so the checkout already has it. It is not an overlay file and needs no copying.

`.cli-ruleset.json` is not in Git, so it cannot be baked into the image. Do not invent it. On the VM, agent-tester keeps it at `~/teams/continia-banking/agent-tester/config/worktree-overlay/banking/Banking Rulesets/` (confirmed on 2026-12-01; the folder holds `.cli-ruleset.json` and `continia.appsource.ruleset.json`).

The container reads that folder through a read-only bind mount (see `docker-compose.yml` and `DEPLOY.md`), so nothing is copied by hand. The mount covers `Banking Rulesets/` only. If you cannot use it, copy the file into this repo's overlay folder on the server before you build the image:

```bash
cd ~/teams/continia-banking
cp "agent-tester/config/worktree-overlay/banking/Banking Rulesets/.cli-ruleset.json" \
   "CreateScriptsForVideos/config/worktree-overlay/banking/Banking Rulesets/"
```

Without `.cli-ruleset.json`, an item with a pull request fails when it compiles the first app.
