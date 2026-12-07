import type { ProductProfile } from '../products/profile.ts';
import type { PrSource } from '../services/source-ref.ts';

/** Application configuration loaded from environment variables. */
export interface AppConfig {
  org: string;
  orgUrl: string;
  project: string;
  pat: string;
  pollIntervalMinutes: number;
  dryRun: boolean;
  /** Area path to scope discovery to (WIQL `UNDER`, includes descendants). Empty = no area filter. */
  areaPath: string;
  /** Work-item tag that opts an item into script generation. */
  createScriptTag: string;
  /** Work-item tag that opts an item into script generation plus a recorded video. */
  createVideoTag: string;
  /**
   * What a tag that asks for the video in a further language starts with; the language tag follows
   * (`video da-DK`). Such a tag only counts beside the video tag, and stays on the item.
   */
  videoLanguageTagPrefix: string;
  /** OpenAI key for narration (TTS). Required only when a video item runs. */
  openaiApiKey: string;
  /** Narration locale, e.g. en-US or da-DK (voice and speed per locale). */
  videoLocale: string;
  /** Show the browser while recording (debugging). */
  videoHeaded: boolean;
  /** Every product profile under PRODUCTS_DIR, with its repo path resolved. */
  products: ProductProfile[];
  /** API token for continia.exe (passed as the global --token option). */
  continiaApiToken: string;
  /** How continia authenticates: the API token, or the cached Azure AD session (`continia auth login`). */
  continiaAuthMethod: 'api-token' | 'azure-ad';
  /** Path or command name of the continia CLI (`continia` on PATH in Docker). */
  continiaCliPath: string;
  /** Port of the internal control API (dashboard sign-in); absent = no server. */
  controlPort?: number;
  /** Pins the DemoPortal profile. Empty = derive it from continia-banking's app.json versions. */
  envProfileId: string;
  /** Localization of the derived profile and the banking country app (base, dk, nl, ...). */
  envLocalization: string;
  /** How long to wait for a new environment to reach Running. */
  envReadyTimeoutMinutes: number;
  /** Anthropic API key for the agent. Empty = use Claude Code OAuth (~/.claude) instead. */
  anthropicApiKey: string;
  /** Writable root for the generated .md recording script. */
  workspaceOutputDir: string;
  /** Writable base path where the PTE AL project is created before publishing. */
  pteOutputDir: string;
  /** Local path to the marketplace LSP plugin loaded into the agent. */
  lspPluginPath: string;
  /** Days to keep generated output/<id>/ folders before the watcher prunes them. 0 = never prune. */
  outputRetentionDays: number;
  /** Run ledger (JSONL): one line per finished run, read by the dashboard for its history. */
  costLogPath: string;
  /** Items in flight and their current stage (JSON), read by the dashboard for its stage chips. */
  jobsPath: string;
  /** Root of the pipeline's saved state (mirrors, worktrees, ledger, jobs). */
  stateDir: string;
  /** Build the demo from a work item's pull request branch when it has one. */
  prBranchDemos: boolean;
  /** How long the branch deploy may take. */
  branchDeployTimeoutMinutes: number;
  /** Max work items processed in parallel per poll cycle. 1 = sequential (default). */
  watchConcurrency: number;
  /** Settings for each LLM stage of the pipeline. */
  stages: Record<StageName, StageConfig>;
}

/** The language the products' captions and every recording are written in. */
export const SOURCE_LANGUAGE = 'en-US';

/** The pipeline stages that run an agent. */
export type StageName = 'generate' | 'validate' | 'deploy' | 'recording' | 'localize';

/** Model and limits for one agent stage. */
export interface StageConfig {
  model: string;
  /** Reasoning effort. Undefined = the model's default. */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTurns: number;
  /** Hard USD cap for the stage. Undefined = no cap. */
  maxBudgetUsd?: number;
  timeoutMinutes: number;
}

/** Cost and size of one agent stage run, for logging and the cost totals. */
export interface StageUsage {
  stage: StageName;
  model: string;
  costUsd: number;
  turns: number;
  durationMs: number;
}

/** A relation (link) on a work item, e.g. an ArtifactLink to a Git branch/commit. */
export interface WorkItemRelation {
  rel: string;
  url: string;
  attributes?: Record<string, unknown>;
}

/** The parts of an Azure DevOps pull request the pipeline needs. */
export interface PullRequest {
  id: number;
  status: string;
  sourceRefName: string;
  targetRefName: string;
  repositoryName: string;
  headCommit: string;
  /** The commit a completed pull request left on its target branch. Absent while it is not completed. */
  mergeCommit?: string;
}

/** Response shape when fetching a single work item. */
export interface WorkItemResponse {
  id: number;
  fields: Record<string, unknown>;
  rev: number;
  url: string;
  relations?: WorkItemRelation[];
}

/** Response shape from a WIQL query. */
export interface WiqlQueryResult {
  workItems: Array<{ id: number; url: string }>;
}

/** Result summary after processing a single item. */
export interface ItemProcessResult {
  itemId: number;
  processed: boolean;
  error?: string;
  /** USD cost of the agent work for this item. */
  costUsd?: number;
}

/**
 * One line of the run ledger (JSONL): one finished run on one work item. Same
 * core fields as the other agents' cost-ledger.jsonl, so the dashboard reads
 * them all with one parser.
 */
export interface LedgerRecord {
  /** ISO timestamp of when the run finished. */
  at: string;
  workItemId: number;
  title: string;
  outcome: 'completed' | 'failed';
  mode: ItemMode;
  /** Key of the item's product profile. Absent when no product matched, and in older lines. */
  product?: string;
  /** `pr:<id>@<8 chars of the commit>` when the demo was built from a pull request. Absent for main. */
  sourceRef?: string;
  /** The work item's spend so far: this run plus every earlier run on it. */
  costUsd: number;
  /** This run's spend alone. */
  runCostUsd: number;
  /** Per-stage usage of this run, in run order. */
  stages: StageUsage[];
  /** One-line summary of why the run failed, or what it could not deliver (e.g. the video). */
  reason?: string;
  /** The full error output of a failed run, capped in length. */
  error?: string;
  /** Lowercased email of whoever tagged the item for this run, or 'unknown'. */
  triggeredBy?: string;
}

/** An Azure DevOps identity. */
export interface IdentityRef {
  id?: string;
  displayName?: string;
  uniqueName?: string;
}

/**
 * One revision from `/workItems/{id}/updates`. `fields` maps a field reference
 * name to its old/new value for that revision.
 */
export interface WorkItemUpdate {
  id?: number;
  revisedBy?: IdentityRef;
  revisedDate?: string;
  fields?: Record<string, { oldValue?: unknown; newValue?: unknown }>;
}

/** Connection details for a provisioned BC environment. */
export interface EnvDetails {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
}

/** Structured result returned by the orchestrator agent for one work item. */
export interface ScriptResult {
  status: 'success' | 'failed';
  feature?: string;
  /** Absolute path to the generated human-readable .md recording script. */
  scriptPath?: string;
  /** Absolute path to the generated PTE AL project folder. */
  ptePath?: string;
  env?: EnvDetails;
  assumptions?: string[];
  gaps?: string[];
  errorMessage?: string;
  /** Total USD cost of all agent stages. */
  costUsd?: number;
  /** Per-stage usage, in run order. */
  stages?: StageUsage[];
  /** Video outcome, set only for video items. */
  /** `notes`: what the recording agent said about the video, e.g. a part of the script it left out. */
  video?: { ok: boolean; path?: string; error?: string; notes?: string[] };
  /**
   * The item's video in further languages, one run each: its own environment and its own video.
   * A language that failed is here too, with the reason; it does not fail the item.
   */
  variants?: Array<{ language: string; result: ScriptResult }>;
  /** The pull request the demo was built from. Absent = main. */
  source?: PrSource;
  /** Set for an item built with the demo seam: which answers are canned, and from which recipes. */
  demoSeam?: { services: string[]; recipes: string[]; status: 'proven' | 'derived' };
}

/** What a tagged item asks for. `video` is a superset of `script`. */
export type ItemMode = 'script' | 'video';
