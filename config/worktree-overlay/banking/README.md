# Banking worktree overlay

When a work item has an open pull request, the pipeline checks out the PR head commit and builds the product from it. Banking compiles with rulesets that are not tracked in the `continia-banking` repo. This folder carries them. The pipeline copies everything in it into the checkout, and never overwrites a file the repo already has.

`products/banking.json` points at this folder (`worktreeOverlay`) and names the files (`rulesetSubPath`, `rulesetOverrides`).

## Files

| File | In Git | Used for |
|---|---|---|
| `Banking Rulesets/continia.appsource.ruleset.json` | yes | AppSource rules |
| `Banking Rulesets/.cli-ruleset.json` | no | Default ruleset for every app (`rulesetSubPath`) |
| `Banking Rulesets/Compiler.ruleset.json` | no | Ruleset for `banking-demo` (`rulesetOverrides`) |

The two files that are not in Git hold internal rules, so they are not committed here. Do not invent them. Copy them from agent-tester, which keeps the real ones.

## Copy the files on the server

Source: `~/teams/continia-banking/agent-tester/config/worktree-overlay/banking/Banking Rulesets/`. This is where agent-tester keeps them; check the path on the server.

The container reads that folder through a read-only bind mount (see `docker-compose.yml` and `DEPLOY.md`), so there is nothing to copy by hand when the mount is in place. The mount covers `Banking Rulesets/` only. This README and the file in Git come from the image.

If you cannot use the mount, copy the two files into this folder on the server before you build the image:

```bash
cd ~/teams/continia-banking
cp "agent-tester/config/worktree-overlay/banking/Banking Rulesets/.cli-ruleset.json" \
   "agent-tester/config/worktree-overlay/banking/Banking Rulesets/Compiler.ruleset.json" \
   "CreateScriptsForVideos/config/worktree-overlay/banking/Banking Rulesets/"
```

Without these files, an item with a pull request fails when it compiles the first app.
