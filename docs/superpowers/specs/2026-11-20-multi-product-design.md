# Multi-product support: design

Date: 2026-11-20
Status: approved 2026-11-20

Open assumption: the work items of all five products live in the one Azure DevOps project the
watcher already polls (`AZURE_DEVOPS_PROJECT`), each product under its own area path. This was
asked and not answered. The area paths of DC, EM, DO and DN are profile data, filled in when each
profile is written. If a product lives in another project, polling several projects is extra work
in phase 2.

## Intent

CreateScriptsForVideos turns an Azure DevOps work item tagged `create script` (or `create video`)
into a demo package: a recording script, a demo-data PTE and a running Business Central
environment. Today it only works for Continia Banking, because the repo path, the PTE identity,
the activation code, the country-app lookup, the prompts and the skills all name Banking directly.

The goal is to serve the other Continia products from the same watcher: Document Capture (DC),
Expense Management (EM), Document Output (DO) and Delivery Network (DN).

## Goals

- One watcher, one deployment, several products. The work item decides which product it is.
- Everything that differs between products lives in one place, a product profile, and the pipeline
  code reads the profile instead of constants.
- Banking behaves exactly as it does today after the refactor.
- A product without an internal-access identity still gets a demo package, limited to what a PTE
  on its own identity can reach.
- Adding a sixth product later is a profile plus knowledge files, with no pipeline code change.

## Non-goals

- Adding `internalsVisibleTo` entries to the DC, EM, DO and DN repos. Those are pull requests in
  the product repos. This design lists them as a dependency and works without them.
- Writing full knowledge catalogues (management codeunits, AL templates) for the four new
  products. Each product starts with what the agent can research from the repo; catalogues are
  added per product when the first demos show what is missing.
- Demos that span several products in one work item.
- More than one localization per run. `CONTINIA_ENV_LOCALIZATION` stays global.

## Anti-goals

- A Banking regression. The Banking path must stay byte-for-byte equivalent in what it writes
  into the PTE and what it installs on the environment.
- Using another app's identity as a stand-in (the "Utility" app ids for DC, EM and DN). Two apps
  cannot share an id, so the demo environment could never take the real app.
- Scripts that ask the presenter to install apps or prepare data. That rule holds for every
  product.
- The agent discovering product facts on each run. Facts that are fixed per product are
  configuration.

## Constraints

- Product repos are read-only for the pipeline.
- The continia-* skills come from skill-distributor and are not edited here. The demo-* skills are
  local and can be changed.
- The watcher runs in Docker on the team VM. Each product repo is a read-only bind mount.
- Facts about DC, EM, DO and DN in this document come from the onboarding notes supplied on
  2026-11-20. The items under "Unproven" have not been run.

## Approaches considered

**A. Product profiles (chosen).** One profile per product holds what differs. The work item's
area path selects the profile. The pipeline, the prompts and the skills take the profile as input.
One watcher serves all products. Medium cost: config, pipeline, three services, prompts and skill
references change.

**B. One deployment per product.** Turn the constants into environment variables and run one
container per product. Cheapest in code, but it means five containers, it has no clean answer for
DN (which needs a second product's repo and activation), and the skills stay Banking-only.

**C. Runtime discovery.** No profiles; the agent works out identity, activation and layout from
the repo on each run. Rejected: it costs tokens on every run, it gives different answers on
different runs, and an identity that does not exist cannot be discovered.

A was picked because it is the only one that handles DN and keeps product facts deterministic.

## Design

### Product profile

Profiles are data, validated with Zod at start-up, stored in the repo as `products/<key>.json`.
Field names follow the agent-tester onboarding notes where the same concept exists.

| Field | Meaning | Banking value |
|---|---|---|
| `key` | Short id used in state, logs and folder names | `banking` |
| `name` | Product name used in prompts | `Continia Banking` |
| `productCode` | Continia Core product code | `CBA` |
| `areaPaths` | ADO area paths that belong to the product | `Continia Software\Continia Banking` |
| `repoDir` | Folder name of the clone under the repos root | `continia-banking` |
| `mainAppDir` | Repo-relative folder of the main app | `base-application` |
| `mainAppId` | App id of the main app | `83461f48-dd16-49ea-b00c-e656830c640f` |
| `localizationAppPattern` | Folder pattern of a country app, `{cc}` or `{CC}` | `banking-{cc}` |
| `fallbackLocalization` | Country code used when the localization is `base` or has no country app. Unset: the main app is installed instead | `w1` |
| `dataAppIdentity` | Optional id, name and publisher the PTE takes for internal access | the Internal Access identity |
| `demoAppSubPaths` | Repo-relative folders of the product's demo-data apps, in publish order | `banking-demo` |
| `requires` | List of requirements; each requirement is a list of alternative product keys, one of which must be installed and activated first | none |
| `activation` | Optional `{ variable, isActive, productCode }` AL fragments for the product's own activation check | `CoreMgt: Codeunit "CTS-CB Core Mgt."`, `CoreMgt.IsAppActive(false, false)`, `CoreMgt.ProductCode()` |

`mainAppDir`, the country pattern and `demoAppSubPaths` are all repo-relative paths from the repo
root, matched exactly and case-insensitively, as the country lookup does today. They are never
matched by basename at depth. `mainAppDir` for the four new products is filled in from each repo
when its profile is written (the onboarding notes suggest `Cloud`).

App discovery skips every folder whose name starts with a dot, which covers
`Cloud/.dependencies/**` in the DC and EM repos.

Values for the new products, from the onboarding notes:

| Key | Code | Main app id | Country pattern | Demo app | Identity | Requires |
|---|---|---|---|---|---|---|
| `dc` | CDC | 6da8dd2f-e698-461f-9147-8e404244dd85 | `{CC}` (CZ, DE, FR, PL, US) | `DemoApp` | unset | none |
| `em` | CEM | 8d4eab29-8c7f-4b6c-be9a-b7fdfb9da196 | `{CC}` (CA, PL, US) | `DemoApp` | unset | none |
| `do` | CDO | f4b69b55-c90d-4937-8f53-2742898fa948 | `{CC}` (DE, FR) | `DemoApp` | unset | none |
| `dn` | CDN | 0745e76d-0b72-4641-87c2-ee45db5d2c32 | `{CC}` (DE, FR, PL) | none | unset | `[["dc", "do"]]` |

The activation app id (`c3755ece-dab0-4d16-987d-040661f18522`) is shared by all products and stays
a single constant.

Country-folder matching is case-insensitive, as it is today.

### Selecting the product

- Discovery fetches `System.AreaPath` (it does not today) and the WIQL query matches items under
  any area path of any loaded profile. `AZURE_DEVOPS_AREA_PATH` stays as an optional extra
  narrowing filter; the VM's env file sets it to the Banking path today and must clear it.
- Selection happens in the processor, before the dashboard job is registered, so the job and the
  ledger line carry the product key. The profile with the longest matching area-path prefix wins.
  The key is passed to the pipeline in `WorkItemContext`.
- An item that matches no profile counts as an attempt: it gets a comment naming its area path and
  the configured ones, a zero-cost ledger line, and its tag is removed.
- `test-item` with a local brief takes `--product <key>`; without it, Banking is used so existing
  commands keep working.
- The product key, and the alternative chosen for each requirement, are saved in
  `pipeline-state.json`, so `--resume` uses what the first attempt used.
- A state file written before this change has no product key. It is read as Banking, with
  `activated` and `countryAppInstalled` mapped onto the Banking entry.

### Repos

- `CONTINIA_BANKING_PATH` is replaced by `PRODUCT_REPOS_DIR`, the folder that holds every clone.
  A profile's repo is `PRODUCT_REPOS_DIR/<repoDir>`. `CONTINIA_BANKING_PATH` is still read as an
  override for the Banking profile so the VM keeps running until its compose file is updated.
- Profiles whose repo folder is missing are skipped at start-up with a warning. The watcher runs
  with the products that are present, and exits only when none is. `entrypoint.sh` exits today
  when the Banking clone is missing; it changes to the same rule and keeps honouring the
  `CONTINIA_BANKING_PATH` override.
- The agent stage gets the selected product's repo, and the repos of its required products, as
  additional directories. It does not get the others.
- The clone folders of the four new repos have spaces in their names (for example
  `Document Capture - Extensions`). `repoDir` holds the real folder name; every use is
  path-joined, never string-concatenated into a shell command.

### Pipeline changes

- `banking-repo.ts` becomes `product-repo.ts`. App discovery and the required BC version are
  already generic. The country-app lookup takes the pattern and `fallbackLocalization` from the
  profile: the country app for the localization, else the fallback country app, else none. For
  Banking that is today's behaviour, W1 fallback included.
- **Required BC version.** The highest version declared by any app discovered in the product's
  repo, as today, and across the repos of its chosen required products.
- **Identity.** With `dataAppIdentity` set, behaviour is as today. With it unset, the pipeline
  leaves the agent's own name and publisher alone. If the PTE's id equals the id of any app in
  the product repo or a required product's repo, the pipeline replaces it with a new GUID and
  logs the change. The PTE depends on the product's main app, and on the country app only when
  the demo uses its objects.
- **Activation.** The activation codeunit is rendered from a template, with the product name in
  the header comment.
  - With `activation` fragments, the product's block is
    `if not <isActive> then ActivationMgt.ActivateCompany(<productCode>, true);` with the
    variable declared. The Banking profile's fragments make the rendered file equal today's
    `ACTIVATION_SOURCE`, character for character; a test asserts this.
  - Without fragments, the block is `ActivationMgt.ActivateCompany('<code>', true);` with the
    literal code and no guard.
  - Required products are activated first, always by literal code and without a guard, so the
    codeunit references no object of an app the PTE does not depend on.
- **Install on the environment.** After the activation app, the pipeline installs, for each
  chosen required product and then the product itself: the country app when the lookup finds
  one, otherwise the main app by `mainAppId`. Dependencies are installed first, as today. State
  tracks this per product key.
- **DN.** Its one requirement has the alternatives `dc` and `do`. The pipeline takes the first
  alternative whose repo is present, in the listed order.
- `needsBankingDemo` becomes `needsDemoApp`. When it is true the deploy stage publishes every
  folder in the product's `demoAppSubPaths`, in order. Demo apps of required products are not
  published. With no demo app the line is left out and the field is ignored.
- The cost ledger and the dashboard job record gain the product key.
- Banking names also sit in log and error text, help text and type comments
  (`profile-selection.ts`, `pipeline.ts`, `src/cli/index.ts`, `src/types/index.ts`), and in
  `.env.example` and `README.md`. All are reworded.

### Prompts

- `invariants.md` is split into the product-neutral rules and a product block the pipeline
  renders from the profile: product name, repo path, and one of two access rules.
  - Identity set: the current "PTE takes the Internal Access identity" rule with the profile's
    values.
  - Identity unset: "the PTE keeps its own identity and can use only public objects; when the
    demo needs data that only internal objects can create, seed what is possible, and record the
    rest as a gap."
- `generate.md`, `validate.md` and `deploy.md` drop the Banking names and refer to "the product
  repo" and "the demo app".
- `deploy.md` today says the country app and its dependencies ("Continia Finance included") are
  installed and must never be compiled or published. The neutral rule: the pipeline has installed
  the product's apps, listed in the prompt; never compile or publish any app from a product repo
  except the listed demo apps.
- `recording.md` keeps its Banking page names, labelled as examples.

### Skills

- The three demo-* skills are reworded to be product-neutral. Their descriptions say "a Continia
  product feature".
- Banking-specific knowledge moves to `references/products/banking/` inside each skill: the AL
  template, the management-codeunit catalogue, the data-research notes, and the Banking rules now
  inline in `SKILL.md` (dependency on the Banking app id, the `banking-demo` codeunit pointers).
- The skill reads `references/products/<key>/` when it exists. For a product without that folder
  the skill tells the agent to research the product repo's demo app and test apps for how data is
  created.

### Deployment

- The compose service mounts each product repo read-only under `/repos/` and sets
  `PRODUCT_REPOS_DIR=/repos`.
- The VM needs clones of the four product repos and a way to keep them current, the same as the
  Banking clone today.

## Phases

1. **Extract.** Introduce profiles and the Banking profile. Move every Banking constant behind
   it. No behaviour change; existing tests pass, and new tests assert that the rendered activation
   source and the enforced identity equal today's.
2. **Select.** Area-path selection, `PRODUCT_REPOS_DIR`, product key in state, ledger and
   dashboard, `--product`.
3. **Public-only mode and DC.** The unset-identity path, product-neutral prompts and skills, the
   DC profile. First live DC run.
4. **EM and DO.** Profiles and live runs.
5. **DN.** The `requires` mechanism and the DN profile.

Each phase is shippable on its own. Phases 1 and 2 change nothing for Banking users.

## Dependencies outside this repo

- A pull request in each of the DC, EM, DO and DN repos adding a "<Product> Internal Access"
  identity to `internalsVisibleTo` of the main app and its country apps. When one lands, the
  product's profile gets `dataAppIdentity` and nothing else changes.
- Clones of the four repos on the VM.

## Unproven, to check on the first live run of each product

- That `"CSC Library - Activation Mgt.".ActivateCompany('<code>', true)` activates DC, EM and DO
  from a PTE the way it does for Banking, and what each product's "is active" check is.
- That a PTE with a fresh identity can seed a useful demo for each product through public objects.
- That the DemoPortal catalogue can install each product's main and country apps by id.
- That the profile-selection step finds a DemoPortal profile for the BC version each product repo
  requires.
- For DN: that installing and activating DC (or DO) first is enough for DN onboarding to pass.
- That calling `ActivateCompany` without a guard is safe when the PTE is redeployed during the
  deploy fix loop.
- That app discovery (depth 3, stops at the first `app.json`) finds the main, country and demo
  apps in each new repo's layout.
- Video: other products may show first-run dialogs that are not in `STARTUP_DIALOGS`, and the
  activation wizard walker throws when a wizard page needs input (`src/video/bc-session.ts`).

## To settle before a second profile ships (found in the phase 1-2 review)

- Discovery puts the area paths of every profile into one WIQL query. Azure DevOps is believed to
  reject the whole query when one `UNDER` path does not exist in the project (TF51011), which
  would stop discovery for every product, Banking included. Not tested against Azure DevOps.
  Phase 3 must either check each area path once at start-up and drop bad ones with a warning, or
  query per product and tolerate one failing.
- The loader's area-path conflict check only lowercases. It should compare by segment like
  `selectProduct` (so `A\B` and `A\B\` conflict) and name the files in its error.
- Set `PRODUCT_REPOS_DIR=/repos` in the Dockerfile so the entrypoint and the app share a default.

## Left to the builder

- The exact Zod schema and TypeScript types for a profile.
- How the invariants product block is rendered (template file or code).
- Test layout under `tests/`, mirroring `src/`.
- `src/video/` needs no behaviour change: its start-up dialogs and activation wizard handling are
  Continia-wide, and the Banking mentions are comments. Reword the comments or leave them.
