# Multi-product support, phases 1 and 2: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move every Continia Banking constant behind a product profile and select the profile from the work item's area path, with no behaviour change for Banking.

**Architecture:** A product profile is a JSON file under `products/`, validated with Zod and loaded into `AppConfig.products`. The processor picks the profile from `System.AreaPath` and passes its key to the pipeline, which reads repo path, identity, activation fragments and country-app rules from the profile. Products that need public-only mode or required products are rejected with a clear error until phases 3 and 5.

**Tech Stack:** Bun, TypeScript, Zod, Bun's test runner.

**Spec:** `docs/superpowers/specs/2026-11-20-multi-product-design.md`

**Scope:** Phases 1 (Extract) and 2 (Select) of the spec. Phases 3 to 5 (public-only mode and DC, EM and DO, DN with `requires`) get their own plans, because they need facts from the product repos and a live run each. Per-product install state (`requires`) and the prompt/skill rewording are part of those phases, not this plan.

## Global Constraints

- Banking behaviour is unchanged: the rendered activation codeunit equals today's `ACTIVATION_SOURCE` character for character, the enforced identity is id `6e549e35-d1b2-4878-a37a-a736c22f35bf`, name `Continia Banking Internal Access`, publisher `Continia Software Partner`, and the W1 country-app fallback stays.
- The shared activation app id stays one constant: `c3755ece-dab0-4d16-987d-040661f18522`.
- Product repos are read-only. Repo paths are joined with `path.join`/`resolve`, never concatenated into shell strings (repo folder names may contain spaces).
- Folder patterns match the repo-relative directory from the repo root, exactly and case-insensitively. Never by basename at depth.
- The continia-* skills are not edited. Prompts and demo-* skills are not edited in this plan.
- Existing commands keep working: `test-item` without `--product` uses Banking; `CONTINIA_BANKING_PATH` still overrides the Banking repo path.
- Services take their collaborators through dependency interfaces, as the existing code does. Tests mirror `src/` under `tests/`.
- After every task: `bun test` and `bun run typecheck` pass.

## Review Focus

1. An area path that only shares a text prefix with a product's path (`Continia Software\Continia Banking2`) must not select Banking. Test in Task 7.
2. An item whose product's repo is not present on this machine must fail with a comment that says so and lose its tag, not crash the cycle. Test in Task 8.
3. A `pipeline-state.json` written before this change (no `productKey`) must resume as Banking. Test in Task 6.
4. A malformed profile file, a duplicate `key`, or two profiles claiming the same area path must stop start-up with an error naming the file. Test in Task 1.
5. An area path containing a single quote must be quoted correctly in the WIQL. Test in Task 7.

---

## File structure

| File | Responsibility |
|---|---|
| `products/banking.json` (new) | The Banking profile |
| `src/products/profile.ts` (new) | Profile schema, type, loader |
| `src/products/select.ts` (new) | Area path to profile |
| `src/utils/product-repo.ts` (renamed from `banking-repo.ts`) | App discovery, BC version, country-app lookup |
| `src/services/pte-activation.ts` | Renders and enforces the activation codeunit from a profile |
| `src/services/pte-identity.ts` | Enforces the identity a profile supplies |
| `src/config/index.ts`, `src/types/index.ts` | `products` in `AppConfig`, `PRODUCT_REPOS_DIR`, `PRODUCTS_DIR` |
| `src/services/pipeline.ts`, `src/services/agent-stage.ts` | Read the profile instead of constants |
| `src/sdk/azure-devops-client.ts` | Fetch `System.AreaPath`, query all product area paths |
| `src/services/processor.ts`, `src/services/jobs.ts`, `src/cli/index.ts` | Select the product, record its key, `--product` |
| `entrypoint.sh`, `docker-compose.yml`, `.env.example`, `README.md`, `CLAUDE.md` | Deployment and docs |

---

### Task 1: Product profile schema, loader and the Banking profile

**Files:**
- Create: `src/products/profile.ts`, `products/banking.json`
- Test: `tests/products/profile.test.ts`

**Interfaces:**
- Produces:

```ts
export interface AppIdentity { id: string; name: string; publisher: string }
export interface ActivationFragments { variable: string; isActive: string; productCode: string }
export interface ProductProfile {
  key: string;            // lowercase, [a-z0-9-]+
  name: string;           // "Continia Banking"
  shortName: string;      // "Banking"
  productCode: string;    // "CBA"
  areaPaths: string[];    // at least one
  repoDir: string;
  mainAppDir: string;
  mainAppId: string;
  localizationAppPattern: string;   // contains {cc} or {CC}
  fallbackLocalization?: string;
  dataAppIdentity?: AppIdentity;
  demoAppSubPaths: string[];        // default []
  requires: string[][];             // default []
  activation?: ActivationFragments;
  /** Absolute path of the clone; set by the loader, not in the JSON. */
  repoPath: string;
}
export function loadProfiles(
  productsDir: string,
  reposDir: string,
  repoOverrides?: Record<string, string>,          // key -> repo path
  io?: { list: (dir: string) => string[]; read: (path: string) => string },
): ProductProfile[];                               // sorted by key
```

- [ ] **Step 1: Write `products/banking.json`**

```json
{
  "key": "banking",
  "name": "Continia Banking",
  "shortName": "Banking",
  "productCode": "CBA",
  "areaPaths": ["Continia Software\\Continia Banking"],
  "repoDir": "continia-banking",
  "mainAppDir": "base-application",
  "mainAppId": "83461f48-dd16-49ea-b00c-e656830c640f",
  "localizationAppPattern": "banking-{cc}",
  "fallbackLocalization": "w1",
  "dataAppIdentity": {
    "id": "6e549e35-d1b2-4878-a37a-a736c22f35bf",
    "name": "Continia Banking Internal Access",
    "publisher": "Continia Software Partner"
  },
  "demoAppSubPaths": ["banking-demo"],
  "activation": {
    "variable": "CoreMgt: Codeunit \"CTS-CB Core Mgt.\"",
    "isActive": "CoreMgt.IsAppActive(false, false)",
    "productCode": "CoreMgt.ProductCode()"
  }
}
```

- [ ] **Step 2: Write the failing tests** in `tests/products/profile.test.ts`, using the injected `io`:

  - `loads the real Banking profile`: `loadProfiles('products', '/repos')` returns one profile with `key === 'banking'`, `repoPath === resolve('/repos', 'continia-banking')`, `requires` equal to `[]`.
  - `applies a repo override`: with `repoOverrides = { banking: '/elsewhere/cb' }`, `repoPath === resolve('/elsewhere/cb')`.
  - `rejects malformed JSON, naming the file`: `toThrow(/bad\.json/)`.
  - `rejects a profile missing productCode, naming the file and field`: `toThrow(/x\.json[\s\S]*productCode/)`.
  - `rejects a duplicate key`: two files with `"key": "dc"` → `toThrow(/duplicate product key "dc"/)`.
  - `rejects the same area path in two profiles, compared case-insensitively`: `toThrow(/area path .* is claimed by both/)`.
  - `rejects a localizationAppPattern without {cc}`.
  - `ignores files that are not .json`.

- [ ] **Step 3: Run** `bun test tests/products/profile.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 4: Implement `src/products/profile.ts`** with a Zod schema for the JSON shape (strict object; `demoAppSubPaths` and `requires` default to `[]`; ids are lowercase GUID strings; `{cc}` check is case-insensitive). Strip a UTF-8 BOM before `JSON.parse`. Default `io` uses `readdirSync`/`readFileSync`.

- [ ] **Step 5: Run** the test file. Expected: PASS.

- [ ] **Step 6: Commit** `feat(products): product profile schema and the Banking profile`.

---

### Task 2: Product-neutral repo facts

**Files:**
- Rename: `src/utils/banking-repo.ts` → `src/utils/product-repo.ts`, `tests/utils/banking-repo.test.ts` → `tests/utils/product-repo.test.ts`
- Modify: imports in `src/services/pipeline.ts:10-11`, `:103`, `:121`

**Interfaces:**
- Consumes: `ProductProfile` (Task 1).
- Produces:

```ts
export interface ProductApp { dir: string; name: string; id?: string; application?: string; platform?: string }
export function discoverApps(repoPath: string): ProductApp[];
export function requiredBcVersion(apps: ProductApp[]): string | undefined;   // unchanged
export function countryAppDir(
  apps: ProductApp[],
  profile: Pick<ProductProfile, 'localizationAppPattern' | 'fallbackLocalization'>,
  localization: string,
): string | undefined;
```

- [ ] **Step 1: Rename the files with `git mv`** and rename `BankingApp` → `ProductApp`, `discoverBankingApps` → `discoverApps` everywhere (including `PipelineDeps.discoverBankingApps` → `discoverApps`). Run `bun test` and `bun run typecheck`. Expected: PASS, no behaviour change yet.

- [ ] **Step 2: Write the failing tests** in `tests/utils/product-repo.test.ts`:

  - Existing `countryAppDir` cases, now passing `{ localizationAppPattern: 'banking-{cc}', fallbackLocalization: 'w1' }`: `'base'` → `banking-w1`; `''` → `banking-w1`; `'dk'` → `banking-dk`; `'se'` (no app) → `banking-w1`; `'DK'` → `banking-dk`.
  - `uppercase pattern matches uppercase folders`: apps `DE`, `Cloud`; pattern `{CC}`, no fallback; `'de'` → `DE`.
  - `no fallback and no country app gives undefined`: pattern `{CC}`, `'base'` → `undefined`; `'se'` → `undefined`.
  - `matches only a top-level folder`: apps `Cloud/DE` only; pattern `{CC}`; `'de'` → `undefined`.
  - `discovery skips dot folders`: a temp repo with `Cloud/app.json` and `Cloud/.dependencies/DC/app.json` plus `.hidden/app.json` → only `Cloud` is returned (the existing "an app contains no nested apps" rule covers the first; `.hidden` proves the dot rule).

- [ ] **Step 3: Run** the test file. Expected: the new cases FAIL.

- [ ] **Step 4: Implement.** `countryAppDir`: lowercase the localization; substitute it for `{cc}` case-insensitively in the pattern and compare with each app's lowercased `dir`. `''` and `'base'` go straight to the fallback. Discovery skips any entry whose name starts with `.` and `node_modules` (replaces `SKIP_DIRS`).

- [ ] **Step 5: Update the one caller** at `pipeline.ts:274` to pass a literal `{ localizationAppPattern: 'banking-{cc}', fallbackLocalization: 'w1' }` for now (Task 6 replaces it with the profile). Run `bun test` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Commit** `refactor(repo): product-neutral app discovery and country lookup`.

---

### Task 3: Activation codeunit rendered from a profile

**Files:**
- Modify: `src/services/pte-activation.ts`
- Test: `tests/services/pte-activation.test.ts`

**Interfaces:**
- Consumes: `ProductProfile`.
- Produces:

```ts
export function renderActivationSource(
  profile: Pick<ProductProfile, 'name' | 'shortName' | 'productCode' | 'activation'>,
): string;
export function enforcePteActivation(
  ptePath: string,
  profile: Pick<ProductProfile, 'name' | 'shortName' | 'productCode' | 'activation'>,
  io?: PteIo,
): string[];
```

`ACTIVATION_SOURCE` is removed from the module. `ACTIVATION_APP_DEPENDENCY`, `ACTIVATION_FILE`, `ACTIVATION_CALL` and `withActivationCall` are unchanged.

- [ ] **Step 1: Write the failing tests.**

  - `Banking renders today's file exactly`: copy the current `ACTIVATION_SOURCE` string literal from `src/services/pte-activation.ts:24-37` into the test as `EXPECTED_BANKING`; assert `renderActivationSource(bankingProfile) === EXPECTED_BANKING`, where `bankingProfile` is read through `loadProfiles('products', '.')`.
  - `a product without fragments activates by literal code, unguarded`: for `{ name: 'Continia Document Capture', shortName: 'Document Capture', productCode: 'CDC' }` the source contains `ActivationMgt.ActivateCompany('CDC', true);`, does not contain `if not`, declares only `ActivationMgt: Codeunit "CSC Library - Activation Mgt.";`, and its header says `activates Continia Document Capture in this company the way Document Capture's own`.
  - Existing `enforcePteActivation` tests pass the Banking profile as the new second argument. The change message becomes `` `the install trigger now activates ${shortName} first` ``.

- [ ] **Step 2: Run** the test file. Expected: FAIL.

- [ ] **Step 3: Implement.** The template is today's source with `Continia Banking` → `name`, `Banking's` → `shortName + "'s"`, and the `var`/body lines built from the fragments. Codeunit id `50099` and name `Demo Activate Continia` stay.

- [ ] **Step 4: Update the caller** in `pipeline.ts` (`defaultPipelineDeps.enforcePteActivation` and its `PipelineDeps` type) to take `(ptePath, profile)`. Until Task 6 supplies the selected profile, `runPipeline` passes a literal object with the Banking `name`, `shortName`, `productCode` and `activation` values. Run `bun test` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `refactor(pte): render the activation codeunit from the product profile`.

---

### Task 4: Identity supplied by the profile

**Files:**
- Modify: `src/services/pte-identity.ts`
- Test: `tests/services/pte-identity.test.ts`

**Interfaces:**
- Consumes: `AppIdentity`.
- Produces: `enforcePteIdentity(ptePath: string, identity: AppIdentity, io?): string[]`. `INTERNAL_ACCESS_IDENTITY` is removed; the values live in `products/banking.json`.

- [ ] **Step 1: Update the tests** to pass the Banking identity (from the loaded profile) as the second argument, and add `a different identity is enforced the same way`: with `{ id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'X Internal Access', publisher: 'P' }` the PTE's `app.json` takes those three values, a dependency on that id is removed, and the change text reads `removed the dependency on X Internal Access`.

- [ ] **Step 2: Run** the test file. Expected: FAIL.

- [ ] **Step 3: Implement**, and update `PipelineDeps.enforcePteIdentity` to `(ptePath, identity)`, with the same temporary-literal rule as Task 3 Step 4.

- [ ] **Step 4: Run** `bun test` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `refactor(pte): take the internal-access identity from the product profile`.

---

### Task 5: Products in the configuration

**Files:**
- Modify: `src/config/index.ts`, `src/types/index.ts:21-22`, `tests/helpers/config.ts`
- Test: `tests/config/config.test.ts`

**Interfaces:**
- Consumes: `loadProfiles`.
- Produces on `AppConfig`:

```ts
/** Every product profile under PRODUCTS_DIR, with its repo path resolved. */
products: ProductProfile[];
```

`continiaBankingPath` is removed from `AppConfig`. New env vars: `PRODUCTS_DIR` (default `./products`), `PRODUCT_REPOS_DIR` (default `.`). `CONTINIA_BANKING_PATH` has no default any more; when set it is the repo override for key `banking`.

Also produces, in `src/products/profile.ts`:

```ts
export function productByKey(config: Pick<AppConfig, 'products'>, key: string): ProductProfile;  // throws `unknown product "<key>"`
export function presentProducts(
  products: ProductProfile[],
  exists?: (path: string) => boolean,
): { present: ProductProfile[]; missing: ProductProfile[] };
```

- [ ] **Step 1: Write the failing tests.**

  - `default config has the Banking product at ./continia-banking`: `loadConfig(minimalEnv).products[0].repoPath === resolve('continia-banking')`.
  - `PRODUCT_REPOS_DIR moves every repo`: `/repos` → `resolve('/repos/continia-banking')`.
  - `CONTINIA_BANKING_PATH overrides the Banking repo only`.
  - `presentProducts splits by repo existence`.
  - `productByKey throws for an unknown key`.

- [ ] **Step 2: Run** the test file. Expected: FAIL.

- [ ] **Step 3: Implement.** Update `tests/helpers/config.ts` so the test config carries the Banking profile with the repo path the tests used for `continiaBankingPath`.

- [ ] **Step 4: Replace the remaining `config.continiaBankingPath` reads** (`pipeline.ts:199`, `:273`, `:284`, `:380`, `agent-stage.ts:80`) with `productByKey(config, 'banking').repoPath`. Task 6 replaces the literal `'banking'`. Run `bun test` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(config): load product profiles into the configuration`.

---

### Task 6: The pipeline reads the profile

**Files:**
- Modify: `src/services/pipeline.ts`, `src/services/agent-stage.ts:80`
- Test: `tests/services/pipeline.test.ts`, `tests/services/agent-stage.test.ts`

**Interfaces:**
- Consumes: `productByKey`, `countryAppDir`, `renderActivationSource`/`enforcePteActivation`, `enforcePteIdentity`.
- Produces:
  - `WorkItemContext.productKey?: string` (absent means `banking`).
  - `PipelineState.productKey?: string`.
  - `runAgentStage(config, stage, prompts, prompt, schema, deps, readDirs: string[])`: `additionalDirectories` becomes `[...readDirs, config.workspaceOutputDir, config.pteOutputDir]`.

- [ ] **Step 1: Write the failing tests** in `tests/services/pipeline.test.ts`:

  - `a fresh run saves the product key`: after a run with `context.productKey = 'banking'`, the saved state has `productKey === 'banking'`.
  - `resume keeps the saved product`: state `{ productKey: 'banking' }`, context without a key → runs as Banking.
  - `a state file without productKey resumes as Banking` (Review Focus 3): state `{ generate: …, envId: 'e1', activated: true }` with `resume: true` → the run continues, the identity and activation deps are called with the Banking profile's values, and the saved state gains `productKey: 'banking'`.
  - `resume with a different product than the saved one fails`: state `{ productKey: 'banking' }`, context `productKey: 'dc'` → `status: 'failed'`, `errorMessage` matches `/was started as banking/`.
  - `a product without dataAppIdentity is rejected before generate`: a config with a second profile `dc` (no identity) → `status: 'failed'`, `errorMessage` matches `/public-only mode/`, and the generate stage dep was not called.
  - `a product with requires is rejected before generate`: `errorMessage` matches `/required products/`.
  - `the agent stages get the product repo as a read directory`: the stage dep receives `readDirs` equal to `[profile.repoPath]`.
  - Existing tests keep passing with the Banking profile in the test config.

  In `tests/services/agent-stage.test.ts`: `additionalDirectories` equals `[...readDirs, workspaceOutputDir, pteOutputDir]`.

- [ ] **Step 2: Run** both test files. Expected: FAIL.

- [ ] **Step 3: Implement in `runPipeline`.** Resolve `key = state.productKey ?? context.productKey ?? 'banking'` at the top, apply the two rejections, set `state.productKey`, then use `profile` for: app discovery path, `countryAppDir(apps, profile, config.envLocalization)`, the identity and activation calls, `installDependencies` repo root, and `pathsBlock` (label `` `${profile.repoDir} repo (read-only)` ``, which is today's text for Banking). Log and error texts that say `continia-banking` use `profile.repoDir`. Remove every temporary literal left by Tasks 2 to 5.

- [ ] **Step 4: Run** `bun test` and `bun run typecheck`. Expected: PASS. Run `git grep -n -i "banking" -- src` and confirm what remains is only: the `'banking'` default key, `needsBankingDemo` and the `banking-demo` deploy line (phase 3), comments in `src/video/`, and `CONTINIA_BANKING_PATH` in config.

- [ ] **Step 5: Commit** `refactor(pipeline): read product facts from the profile`.

---

### Task 7: Product selection and discovery by area path

**Files:**
- Create: `src/products/select.ts`
- Modify: `src/sdk/azure-devops-client.ts:131-177`
- Test: `tests/products/select.test.ts`, `tests/sdk/azure-devops-client.test.ts`

**Interfaces:**
- Produces:

```ts
/** The profile whose area path is the item's path or an ancestor of it; the longest wins. */
export function selectProduct(products: ProductProfile[], areaPath: string): ProductProfile | undefined;
/** `([System.AreaPath] UNDER 'a' OR [System.AreaPath] UNDER 'b')`, or '' when there are no paths. */
export function areaPathClause(areaPaths: string[]): string;
```

- [ ] **Step 1: Write the failing tests.**

  `tests/products/select.test.ts`, with Banking at `Continia Software\Continia Banking` and a second profile at `Continia Software\Continia Banking\Payments`:
  - exact path → Banking; `…\Continia Banking\Reconciliation` → Banking; `…\Continia Banking\Payments\SEPA` → the second profile (longest wins).
  - `continia software\CONTINIA BANKING` → Banking (case-insensitive).
  - `Continia Software\Continia Banking2` → `undefined` (Review Focus 1).
  - `Continia Software` → `undefined`; `''` → `undefined`.
  - A trailing backslash on either side does not change the result.

  `tests/sdk/azure-devops-client.test.ts`:
  - `areaPathClause(["A\\B", "C"])` equals `([System.AreaPath] UNDER 'A\B' OR [System.AreaPath] UNDER 'C')`.
  - `areaPathClause(["O'Brien\\X"])` contains `'O''Brien\X'` (Review Focus 5).
  - `queryTaggedWorkItems` sends a WIQL that contains the clause for every area path of `config.products`, and still contains ` AND [System.AreaPath] UNDER '<config.areaPath>'` when that is set.
  - The batch fetch URL's `fields=` list includes `System.AreaPath`.

- [ ] **Step 2: Run** both files. Expected: FAIL.

- [ ] **Step 3: Implement.** Selection splits both paths on `\`, drops empty segments, and compares segment by segment in lowercase. `queryTaggedWorkItems` appends ` AND ${areaPathClause(config.products.flatMap(p => p.areaPaths))}` when the clause is not empty. Update the comment at `azure-devops-client.ts:171-173`.

- [ ] **Step 4: Run** `bun test` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(discovery): find items under every product's area path`.

---

### Task 8: The processor selects the product

**Files:**
- Modify: `src/services/processor.ts:200-300`, `src/services/jobs.ts`, `src/types/index.ts` (`LedgerRecord`), `src/cli/index.ts`
- Test: `tests/services/processor.test.ts`, `tests/services/jobs.test.ts`, `tests/services/cost-ledger.test.ts`

**Interfaces:**
- Consumes: `selectProduct`, `presentProducts`, `productByKey`, `WorkItemContext.productKey`.
- Produces:
  - `PipelineOptions.productKey?: string` (a forced product, from `--product`).
  - `LedgerRecord.product?: string`; the job record gains `product?: string`.
  - `ProcessorDeps.repoExists: (path: string) => boolean` (default `existsSync`).
  - CLI: `test-item … [--product <key>]`. With `--brief` and no `--product`, the product is `banking`.

- [ ] **Step 1: Write the failing tests** in `tests/services/processor.test.ts`:

  - `passes the selected product to the pipeline`: an item with `System.AreaPath` under Banking → `runPipeline` receives `context.productKey === 'banking'`; the ledger record and the tracked job have `product: 'banking'`.
  - `an item under no product's area path fails as an attempt`: `runPipeline` is not called; `addComment` is called once with text containing the item's area path and the configured area paths; the tag is removed; the ledger gets one record with `outcome: 'failed'`, `runCostUsd: 0` and no `product`.
  - `an item whose product repo is missing fails as an attempt` (Review Focus 2): `repoExists` returns false → no pipeline call; the comment says the product's repo `continia-banking` is not available on the server; tag removed.
  - `options.productKey overrides the area path`: an item with no area path and `options.productKey = 'banking'` → pipeline called with `banking`.
  - `an unknown options.productKey fails without removing the tag`: `processed: false`, error matches `/unknown product "nope"/`, `removeTag` not called (it is an operator error on the command line, not an attempt).
  - `dry run with no match posts nothing`: no comment, no tag removal, no ledger line.

- [ ] **Step 2: Run** the test file. Expected: FAIL.

- [ ] **Step 3: Implement.** In `processItem`, resolve the product before the job is built: forced key, else `selectProduct(config.products, String(item.fields['System.AreaPath'] ?? ''))`. In `runItem`, when there is no product or its repo is missing: set `track.attempted = true`, post `buildFailureComment({ status: 'failed', errorMessage })` unless dry-run, and return `{ itemId, processed: false, error }` from inside the existing `try`, so the existing `finally` removes the tag. Otherwise add `productKey` to the context.

- [ ] **Step 4: CLI.** Parse `--product <key>` in the `test-item` branch (`src/cli/index.ts:97-126`) into `options.productKey`; default it to `'banking'` when `--brief` is used. At start-up of `watch`, `run-once` and `test-item`, call `presentProducts(config.products)`: log one warning per missing repo (`product <key>: repo not found at <path>; its items will fail`), and exit with code 1 and a message when none is present. Update the help text (`:22`, `:32`, `:39-49`): add `--product`, `PRODUCTS_DIR`, `PRODUCT_REPOS_DIR`; describe `CONTINIA_BANKING_PATH` as an override; reword the two "continia-banking" descriptions to "the product repo".

- [ ] **Step 5: Run** `bun test` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Commit** `feat(processor): select the product from the work item's area path`.

---

### Task 9: Deployment and documentation

**Files:**
- Modify: `entrypoint.sh:17-23`, `docker-compose.yml`, `.env.example`, `README.md`, `CLAUDE.md`, `Dockerfile:5` (comment only)

- [ ] **Step 1: `entrypoint.sh`.** Replace the Banking check with: `REPOS="${PRODUCT_REPOS_DIR:-/repos}"`; pass when `$CONTINIA_BANKING_PATH/.git` exists or when any `"$REPOS"/*/.git` exists; otherwise print `ERROR: no product repo found under $REPOS` with the mount hint and exit 1. Quote every expansion (folder names may contain spaces). The per-product warning comes from the CLI (Task 8).

- [ ] **Step 2: `docker-compose.yml`.** Replace `CONTINIA_BANKING_PATH: /repos/continia-banking` with `PRODUCT_REPOS_DIR: /repos`. Keep the Banking mount; add a comment block showing one more read-only mount as the pattern for further products. Reword the header and volume comments that say continia-banking where they mean "product repos".

- [ ] **Step 3: `.env.example`.** Add `PRODUCTS_DIR` and `PRODUCT_REPOS_DIR` with their defaults; mark `CONTINIA_BANKING_PATH` as an optional override; change `AZURE_DEVOPS_AREA_PATH` to empty with the comment "optional extra filter; product area paths come from products/*.json. Leave empty to serve every product."

- [ ] **Step 4: `README.md` and `CLAUDE.md`.** Describe product profiles: where they live, the fields (link to the spec for the table), how a work item selects one, and how to add a product. In `CLAUDE.md` add `products/` and `src/products/` to the file layout and replace "for a Continia Banking feature" with "for a Continia product feature (Banking today; see products/)".

- [ ] **Step 5: Verify.** Run `bash -n entrypoint.sh` (expected: no output), `bun test`, `bun run typecheck`, and `bun run once -- --dry-run` against the real ADO project. Expected for the last: the same items are discovered as before the change, each logged with product `banking`.

- [ ] **Step 6: Commit** `chore(deploy): mount product repos under one directory`.

- [ ] **Step 7: Note for the VM roll-out** (in the PR description, not in the repo): set `PRODUCT_REPOS_DIR=/repos` in the team compose file, and clear `AZURE_DEVOPS_AREA_PATH` in `.env.create-scripts` only when the second product's profile ships; until then leaving it set to the Banking path is harmless.
