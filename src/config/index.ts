import { join, resolve } from "node:path";
import { z } from "zod";
import type { AppConfig, StageConfig, StageName } from "../types/index.ts";
import { loadProfiles } from "../products/profile.ts";

const optionalNumber = z.coerce.number().positive().optional();

const effortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);

const envSchema = z.object({
  // Required unless running a local brief (checked in loadConfig).
  AZURE_DEVOPS_PAT: z.string().default(""),
  AZURE_DEVOPS_ORG: z.string().default(""),
  AZURE_DEVOPS_PROJECT: z.string().default(""),
  AZURE_DEVOPS_AREA_PATH: z.string().default(""),
  CREATE_SCRIPT_TAG: z.string().default("create script"),
  CREATE_VIDEO_TAG: z.string().default("create video"),
  VIDEO_LANGUAGE_TAG_PREFIX: z.string().min(1).default("video "),
  OPENAI_API_KEY: z.string().default(""),
  VIDEO_LOCALE: z.string().default("en-US"),
  VIDEO_HEADED: z.enum(["true", "false"]).default("false"),
  // One JSON profile per product; each product's repo is PRODUCT_REPOS_DIR/<repoDir>.
  PRODUCTS_DIR: z.string().default("./products"),
  PRODUCT_REPOS_DIR: z.string().default("."),
  // Optional: where the Banking clone is, when it is not under PRODUCT_REPOS_DIR.
  CONTINIA_BANKING_PATH: z.string().optional(),
  CONTINIA_API_TOKEN: z.string().default(""),
  // api-token uses CONTINIA_API_TOKEN; azure-ad uses the session from `continia auth login`.
  // Unset: api-token when a token is configured, else azure-ad.
  CONTINIA_AUTH_METHOD: z.enum(["api-token", "azure-ad"]).optional(),
  CONTINIA_CLI_PATH: z.string().default("continia"),
  // Port of the internal control API (the dashboard's DemoPortal sign-in). Unset or blank: no server.
  CONTROL_PORT: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.coerce.number().int().min(1).max(65535).optional(),
  ),
  CONTINIA_ENV_PROFILE_ID: z.string().default(""),
  CONTINIA_ENV_LOCALIZATION: z.string().default("base"),
  ENV_READY_TIMEOUT_MINUTES: z.coerce.number().positive().default(15),
  ANTHROPIC_API_KEY: z.string().default(""),
  WORKSPACE_OUTPUT_DIR: z.string().default("./output"),
  PTE_OUTPUT_DIR: z.string().optional(),
  LSP_PLUGIN_PATH: z.string().default(""),
  POLL_INTERVAL_MINUTES: z.coerce.number().positive().default(5),
  OUTPUT_RETENTION_DAYS: z.coerce.number().int().min(0).default(14),
  STATE_DIR: z.string().default(".state"),
  COST_LOG_PATH: z.string().optional(),
  PR_BRANCH_DEMOS: z.enum(["true", "false"]).default("true"),
  BRANCH_DEPLOY_TIMEOUT_MINUTES: z.coerce.number().positive().default(45),
  WATCH_CONCURRENCY: z.coerce.number().int().min(1).default(1),
  CLAUDE_MODEL: z.string().default("claude-sonnet-4-6"),
  CLAUDE_EFFORT: effortSchema.optional(),
});

/**
 * The continia CLI as it can be started from any folder. A path with a folder in it
 * (`.tools/continia.exe`) is made absolute: some commands run with the product repo as their
 * working folder, where a relative path points at nothing. A bare command name is left for PATH.
 */
export function cliPath(value: string): string {
  return /[\\/]/.test(value) ? resolve(value) : value;
}

/** Per-stage defaults; every value can be overridden with STAGE_<NAME>_<SETTING>. */
const STAGE_DEFAULTS: Record<StageName, { maxTurns: number; timeoutMinutes: number }> = {
  generate: { maxTurns: 150, timeoutMinutes: 60 },
  validate: { maxTurns: 60, timeoutMinutes: 30 },
  deploy: { maxTurns: 80, timeoutMinutes: 45 },
  recording: { maxTurns: 60, timeoutMinutes: 30 },
  localize: { maxTurns: 40, timeoutMinutes: 20 },
};

function loadStageConfig(
  name: StageName,
  env: Record<string, string | undefined>,
  model: string,
  effort: StageConfig["effort"],
): StageConfig {
  const prefix = `STAGE_${name.toUpperCase()}_`;
  const schema = z.object({
    MODEL: z.string().min(1).optional(),
    EFFORT: effortSchema.optional(),
    MAX_TURNS: z.coerce.number().int().positive().optional(),
    MAX_BUDGET_USD: optionalNumber,
    TIMEOUT_MINUTES: optionalNumber,
  });
  const raw = Object.fromEntries(
    Object.entries(env)
      .filter(([key, value]) => key.startsWith(prefix) && value !== "")
      .map(([key, value]) => [key.slice(prefix.length), value]),
  );
  const result = schema.safeParse(raw);
  if (!result.success) {
    const messages = result.error.issues
      .map((issue) => `  - ${prefix}${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid configuration:\n${messages}`);
  }
  const parsed = result.data;
  return {
    model: parsed.MODEL ?? model,
    effort: parsed.EFFORT ?? effort,
    maxTurns: parsed.MAX_TURNS ?? STAGE_DEFAULTS[name].maxTurns,
    maxBudgetUsd: parsed.MAX_BUDGET_USD,
    timeoutMinutes: parsed.TIMEOUT_MINUTES ?? STAGE_DEFAULTS[name].timeoutMinutes,
  };
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  options: { requireAdo?: boolean } = {},
): AppConfig {
  // Treat empty strings as unset so `KEY=` in .env falls back to the default.
  const nonEmpty = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== ""),
  );
  const result = envSchema.safeParse(nonEmpty);

  if (!result.success) {
    const messages = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid configuration:\n${messages}`);
  }

  const parsed = result.data;
  if (options.requireAdo ?? true) {
    const missing = (["AZURE_DEVOPS_PAT", "AZURE_DEVOPS_ORG", "AZURE_DEVOPS_PROJECT"] as const)
      .filter((key) => !parsed[key])
      .map((key) => `  - ${key}: ${key} is required`);
    if (missing.length) throw new Error(`Invalid configuration:\n${missing.join("\n")}`);
  }
  const workspaceOutputDir = parsed.WORKSPACE_OUTPUT_DIR;
  const stage = (name: StageName) =>
    loadStageConfig(name, env, parsed.CLAUDE_MODEL, parsed.CLAUDE_EFFORT);

  return {
    org: parsed.AZURE_DEVOPS_ORG,
    orgUrl: `https://dev.azure.com/${parsed.AZURE_DEVOPS_ORG}`,
    project: parsed.AZURE_DEVOPS_PROJECT,
    pat: parsed.AZURE_DEVOPS_PAT,
    pollIntervalMinutes: parsed.POLL_INTERVAL_MINUTES,
    dryRun: false,
    areaPath: parsed.AZURE_DEVOPS_AREA_PATH,
    createScriptTag: parsed.CREATE_SCRIPT_TAG,
    createVideoTag: parsed.CREATE_VIDEO_TAG,
    videoLanguageTagPrefix: parsed.VIDEO_LANGUAGE_TAG_PREFIX,
    openaiApiKey: parsed.OPENAI_API_KEY,
    videoLocale: parsed.VIDEO_LOCALE,
    videoHeaded: parsed.VIDEO_HEADED === "true",
    products: loadProfiles(
      parsed.PRODUCTS_DIR,
      parsed.PRODUCT_REPOS_DIR,
      parsed.CONTINIA_BANKING_PATH ? { banking: parsed.CONTINIA_BANKING_PATH } : {},
    ),
    continiaApiToken: parsed.CONTINIA_API_TOKEN,
    continiaAuthMethod: parsed.CONTINIA_AUTH_METHOD ?? (parsed.CONTINIA_API_TOKEN ? "api-token" : "azure-ad"),
    continiaCliPath: cliPath(parsed.CONTINIA_CLI_PATH),
    ...(parsed.CONTROL_PORT !== undefined ? { controlPort: parsed.CONTROL_PORT } : {}),
    envProfileId: parsed.CONTINIA_ENV_PROFILE_ID,
    envLocalization: parsed.CONTINIA_ENV_LOCALIZATION,
    envReadyTimeoutMinutes: parsed.ENV_READY_TIMEOUT_MINUTES,
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
    workspaceOutputDir,
    pteOutputDir: parsed.PTE_OUTPUT_DIR ?? workspaceOutputDir,
    lspPluginPath: parsed.LSP_PLUGIN_PATH,
    outputRetentionDays: parsed.OUTPUT_RETENTION_DAYS,
    costLogPath: parsed.COST_LOG_PATH ?? join(parsed.STATE_DIR, "cost-ledger.jsonl"),
    jobsPath: join(parsed.STATE_DIR, "jobs.json"),
    stateDir: parsed.STATE_DIR,
    prBranchDemos: parsed.PR_BRANCH_DEMOS === "true",
    branchDeployTimeoutMinutes: parsed.BRANCH_DEPLOY_TIMEOUT_MINUTES,
    watchConcurrency: parsed.WATCH_CONCURRENCY,
    stages: {
      generate: stage("generate"),
      validate: stage("validate"),
      deploy: stage("deploy"),
      recording: stage("recording"),
      localize: stage("localize"),
    },
  };
}
