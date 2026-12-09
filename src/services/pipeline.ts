import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { z } from 'zod';
import type { AppConfig, EnvDetails, ItemMode, ScriptResult, StageUsage } from '../types/index.ts';
import { runAgentStage, defaultAgentStageDeps } from './agent-stage.ts';
import type { AgentStageDeps, StageRun } from './agent-stage.ts';
import { createContiniaCli, waitForRunning } from './continia-cli.ts';
import type { ContiniaCli } from './continia-cli.ts';
import { selectProfile } from './profile-selection.ts';
import { countryAppDir, discoverApps, requiredBcVersion } from '../utils/product-repo.ts';
import type { ProductApp } from '../utils/product-repo.ts';
import { makeVideo } from '../video/make-video.ts';
import type { VideoResult } from '../video/make-video.ts';
import { checkRecording, symbolDirsFor } from '../video/recording-check.ts';
import { loadSymbolIndex } from '../video/symbols.ts';
import { checkLocalizedNarration, FILES_DIR, narrationFile } from '../video/recording.ts';
import { SOURCE_LANGUAGE } from '../video/translations.ts';
import { enforcePteIdentity } from './pte-identity.ts';
import type { AppIdentity, ProductProfile } from '../products/profile.ts';
import { localizationFor, productByKey } from '../products/profile.ts';
import { alignActivationApp, enforcePteActivation } from './pte-activation.ts';
import type { ActivationProfile } from './pte-activation.ts';
import { createProductSource } from './product-source.ts';
import type { ProductSource } from './product-source.ts';
import { mainSource, sourceLabel } from './source-ref.ts';
import type { PrSource } from './source-ref.ts';
import { publishBranchApps } from './branch-publish.ts';
import { applyDemoSeam, seamObjects } from './demo-seam.ts';
import { loadRecipes, RECIPES_DIR, recipeOpenedBy, seamStatus } from './demo-recipes.ts';
import type { Recipe } from './demo-recipes.ts';

/**
 * The per-item pipeline. LLM stages (generate, validate, deploy) each run as a
 * separate agent session; environment work (provision, activate, verify,
 * credentials) is plain code against the continia CLI. Progress is saved after
 * each step so a failed item can resume from the last good step.
 */

/** GUID of the Continia Core Internal Activation App; Continia products need it on a fresh env. */
export const ACTIVATION_APP_ID = 'c3755ece-dab0-4d16-987d-040661f18522';

/** The product of an item that names none: every item was a Banking item before product profiles. */
export const DEFAULT_PRODUCT_KEY = 'banking';

export interface WorkItemContext {
  itemId: number;
  itemTitle: string;
  itemType: string;
  itemDescription: string;
  /** Human comments posted before the pipeline's last post on the item. */
  comments: string[];
  /** Human comments posted after the pipeline's last post: corrections to the previous run, oldest first. */
  feedback?: string[];
  /** Key of the product profile the item belongs to. Absent = banking. */
  productKey?: string;
  /** Pull request to build the demo from. Absent = main. */
  source?: PrSource;
  /** Files attached to the work item, downloaded into `dir`. Absent = none. */
  files?: { dir: string; names: string[] };
}

export const generateOutputSchema = z.object({
  status: z.enum(['success', 'failed']),
  feature: z.string().describe('Short feature name, e.g. "Merge Rules"'),
  needsBankingDemo: z
    .boolean()
    .describe('True if the demo relies on baseline data from the banking-demo app'),
  assumptions: z.array(z.string()),
  gaps: z.array(z.string()),
  errorMessage: z.string().optional().describe('Required when status is failed'),
  // Required, no defaults: an omitted field must not turn a seam flow into an ordinary item.
  demoSeam: z
    .boolean()
    .describe(
      'True when the flow the script shows cannot go on without an answer from a party the customer has their own ' +
        'agreement with (a bank, Ponto, a payment service provider): the consent, authentication, account-list and ' +
        'activation calls of an onboarding or connection flow. False for services that already answer in a demo ' +
        'environment (bank information lookup, exchange rates, setup data import), and when the outside call is not ' +
        'on the path the script shows',
    ),
  services: z
    .array(z.string())
    .describe('The outside services whose answers are canned, e.g. ["Ponto"]. Empty when demoSeam is false'),
  recipes: z
    .array(z.string())
    .describe('Names of the demo-external-services recipes used. Empty when every answer was derived'),
});

export const validateOutputSchema = z.object({
  status: z.enum(['passed', 'blocked']),
  blockers: z.array(z.string()).describe('Blockers still open after the fix attempts'),
  warnings: z.array(z.string()),
});

export const recordingOutputSchema = z.object({
  status: z.enum(['success', 'failed']),
  notes: z.array(z.string()).describe('Anything a reviewer of the video should know'),
  errorMessage: z.string().optional().describe('Required when status is failed'),
});

export const localizeOutputSchema = z.object({
  status: z.enum(['success', 'failed']),
  notes: z.array(z.string()).describe('Anything a reviewer of the video should know'),
  errorMessage: z.string().optional().describe('Required when status is failed'),
});

export const deployOutputSchema = z.object({
  status: z.enum(['success', 'failed']),
  gaps: z.array(z.string()),
  errorMessage: z.string().optional().describe('Required when status is failed'),
});

type GenerateOutput = z.infer<typeof generateOutputSchema>;
/** The saved generate output; a state file from before the demo seam has no seam fields. */
type SavedGenerate = Omit<GenerateOutput, 'demoSeam' | 'services' | 'recipes'> &
  Partial<Pick<GenerateOutput, 'demoSeam' | 'services' | 'recipes'>>;
type ValidateOutput = z.infer<typeof validateOutputSchema>;

/** What is saved between steps. Never holds credentials. */
export interface PipelineState {
  generate?: SavedGenerate;
  validate?: ValidateOutput;
  profileId?: string;
  envId?: string;
  activated?: boolean;
  deployGaps?: string[];
  /** Item mode of the first attempt, so a resume keeps it. */
  mode?: ItemMode;
  /** A recording already ran on this environment (its demo data may have changed). */
  videoAttempted?: boolean;
  /** recording.yml was written and passed the symbol check. */
  recordingChecked?: boolean;
  /** What the recording agent said a reviewer of the video should know (e.g. a part it left out). */
  recordingNotes?: string[];
  /** Languages the narration has been put in (narration.<tag>.yml written and checked). */
  narrationLanguages?: string[];
  /** The country app (e.g. Continia Banking - W1) is installed from the catalogue. */
  countryAppInstalled?: boolean;
  /** Product of the first attempt, so a resume keeps it. Absent in older files = banking. */
  productKey?: string;
  /** Pull request of the first attempt, so a resume builds the same commit. Absent = main. */
  source?: PrSource;
  /** The product's apps from the pull request are published on the environment. */
  branchPublished?: boolean;
}

export interface PipelineDeps {
  stageDeps: AgentStageDeps;
  cli: (config: AppConfig) => ContiniaCli;
  waitForRunning: typeof waitForRunning;
  loadState: (path: string) => PipelineState | undefined;
  saveState: (path: string, state: PipelineState) => void;
  clearState: (path: string) => void;
  fileExists: (path: string) => boolean;
  readAppName: (ptePath: string) => string;
  /** Gives the PTE the product's internal-access identity; returns what it changed. */
  enforcePteIdentity: (ptePath: string, identity: AppIdentity) => string[];
  /** Makes the PTE activate the product first on install; returns what it changed. */
  enforcePteActivation: (ptePath: string, profile: ActivationProfile) => string[];
  /** Matches the activation app to the installed Continia Core and the PTE's dependency to it. */
  alignActivationApp: (cli: ContiniaCli, envId: string, ptePath: string) => Promise<string | undefined>;
  discoverApps: (repoPath: string) => ProductApp[];
  makeVideo: (input: Parameters<typeof makeVideo>[0]) => Promise<VideoResult>;
  /** Structure + symbol-name check of recording.yml; writes FastTab hints when clean. */
  checkRecording: (itemDir: string, ptePath: string) => string[];
  /** Problems of narration.<language>.yml against narration.yml; empty = fine. */
  checkLocalizedNarration: (itemDir: string, language: string) => string[];
  /** Copies what a language's run takes over from the item's first run: script, PTE, recording, narration. */
  seedVariant: (from: ItemPaths, to: ItemPaths) => void;
  /** Worktrees of pull requests; created only for a run with a source. */
  productSource: (config: AppConfig) => ProductSource;
  publishBranchApps: typeof publishBranchApps;
  /** Inserts the demo seam into a checkout; returns the repo-relative path of the patched file. */
  applyDemoSeam: (product: ProductProfile, worktree: string) => string;
  /** The codeunits the demo seam adds to the product, as `codeunit <id> "<name>"`. */
  seamObjects: (product: ProductProfile) => string[];
  /** The recipes of the demo-external-services skill. */
  loadRecipes: () => Recipe[];
  /** The newest commit on main, for a seam item without a pull request. */
  mainSource: (config: AppConfig, product: ProductProfile) => Promise<PrSource>;
  readScript: (path: string) => string;
}

export const defaultPipelineDeps: PipelineDeps = {
  stageDeps: defaultAgentStageDeps,
  cli: (config) => createContiniaCli(config),
  productSource: (config) => createProductSource(config),
  publishBranchApps,
  applyDemoSeam: (product, worktree) => applyDemoSeam(product, worktree),
  seamObjects: (product) => seamObjects(product),
  loadRecipes: () => loadRecipes(join(import.meta.dir, '..', '..', RECIPES_DIR)),
  mainSource: (config, product) => mainSource(config, product),
  readScript: (path) => readFileSync(path, 'utf-8'),
  waitForRunning,
  loadState: (path) =>
    existsSync(path) ? (JSON.parse(readFileSync(path, 'utf-8')) as PipelineState) : undefined,
  saveState: (path, state) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(state, null, 2));
  },
  clearState: (path) => rmSync(path, { force: true }),
  fileExists: existsSync,
  discoverApps,
  makeVideo: (input) => makeVideo(input),
  checkRecording: (itemDir, ptePath) => checkRecording(itemDir, loadSymbolIndex(symbolDirsFor(ptePath))),
  checkLocalizedNarration: (itemDir, language) => checkLocalizedNarration(itemDir, language),
  seedVariant: (from, to) => seedVariant(from, to),
  enforcePteIdentity: (ptePath, identity) => enforcePteIdentity(ptePath, identity),
  enforcePteActivation: (ptePath, profile) => enforcePteActivation(ptePath, profile),
  alignActivationApp: (cli, envId, ptePath) => alignActivationApp(cli, envId, ptePath),
  readAppName: (ptePath) => {
    const app = JSON.parse(readFileSync(join(ptePath, 'app.json'), 'utf-8')) as { name?: unknown };
    if (typeof app.name !== 'string' || !app.name) throw new Error(`no name in ${ptePath}/app.json`);
    return app.name;
  },
};

export interface ItemPaths {
  scriptPath: string;
  ptePath: string;
  statePath: string;
}

/**
 * Where an item's files live. `language`: the folder of the item's video in that language, below
 * the item folder (`<id>/da-DK/`); it holds its own copy of the script, the PTE and the recording,
 * because the PTE's symbols and the video belong to that language's environment.
 */
export function itemPaths(config: AppConfig, itemId: number, language?: string): ItemPaths {
  const folder = language ? [String(itemId), language] : [String(itemId)];
  const outDir = resolve(config.workspaceOutputDir, ...folder);
  return {
    scriptPath: join(outDir, 'recording-script.md'),
    // One level below the item folder, so deploying from the PTE's parent gives
    // each item its own workspace root (the CLI writes <root>/.alpackages there).
    ptePath: resolve(config.pteOutputDir, ...folder, 'pte'),
    statePath: join(outDir, 'pipeline-state.json'),
  };
}

function log(message: string): void {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  console.log(`[${ts}] ${message}`);
}

/** The work item as the agent's brief. */
export function buildBrief(context: WorkItemContext, source?: PrSource): string {
  const lines: string[] = [
    `## Work Item #${context.itemId}`,
    `**Type:** ${context.itemType}`,
    `**Title:** ${context.itemTitle}`,
  ];
  if (source) {
    lines.push(
      '',
      (source.prId === undefined
        ? `Source: branch ${source.sourceBranch}, commit ${source.headCommit.slice(0, 8)}. `
        : source.mergeCommit
        ? `Source: branch ${source.sourceBranch}, commit ${source.headCommit.slice(0, 8)}, which holds completed pull request ${source.prId}. `
        : `Source: pull request ${source.prId}, branch ${source.sourceBranch}, commit ${source.headCommit.slice(0, 8)}. `) +
        'The feature is expected in this code; report it as a gap when it is not.',
    );
  }
  if (context.itemDescription) {
    lines.push('', '## Description', context.itemDescription);
  }
  if (context.comments.length > 0) {
    lines.push('', '## Comments');
    context.comments.forEach((comment, i) => {
      lines.push('', `### Comment ${i + 1}`, comment);
    });
  }
  const files = filesBlock(context.files);
  if (files) lines.push('', files);
  const feedback = context.feedback ?? [];
  if (feedback.length > 0) {
    lines.push(
      '',
      '## Feedback on the previous run',
      'A reviewer saw the previous output and asked for these changes. They take priority over the',
      'description and the comments above. Where two of them disagree, the later one wins.',
    );
    feedback.forEach((text, i) => {
      lines.push('', `### Feedback ${i + 1}`, text);
    });
  }
  return lines.join('\n');
}

/** The folder of the files attached to an item (see item-files.ts). */
export function itemFilesDir(config: AppConfig, itemId: number, language?: string): string {
  return join(itemPaths(config, itemId, language).scriptPath, '..', FILES_DIR);
}

/**
 * Tells the agent stages which files the work item carries. Such a file is what the recording
 * can give when Business Central asks for a file from the computer.
 */
export function filesBlock(files: WorkItemContext['files']): string | undefined {
  if (!files || files.names.length === 0) return undefined;
  return [
    '## Files attached to the work item',
    `Folder: ${files.dir}`,
    ...files.names.map((name) => `- ${name}`),
    '',
    'Read a file before you use it. When the flow asks the presenter for a file from the computer and one',
    'of these is that file, the video can show the real step: the recording gives the file with an upload',
    'step, named by its file name. Use only a file from this list; never write a file of your own here.',
  ].join('\n');
}

/** Points the generate stage at the output a previous run left in the item folder. */
function previousRunBlock(paths: ItemPaths): string {
  return [
    '## Previous version',
    `A previous run left a recording script at ${paths.scriptPath} and a PTE in ${paths.ptePath}.`,
    'Revise them in place instead of starting over: apply the feedback, and keep what the feedback',
    'does not ask to change.',
  ].join('\n');
}

function pathsBlock(config: AppConfig, product: ProductProfile, repoPath: string, paths: ItemPaths): string {
  return [
    '## Paths for this item',
    `- ${product.repoDir} repo (read-only): ${resolve(repoPath)}`,
    `- Recording script file: ${paths.scriptPath}`,
    `- PTE folder (app.json goes directly here): ${paths.ptePath}`,
    `- continia CLI: \`${config.continiaCliPath} <command>\` (already signed in; no --auth-method or --token)`,
  ].join('\n');
}

/**
 * Tells the agent stages that the PTE and the steps they write are used again on other
 * localizations: another company, another local currency, another language on screen.
 */
export function otherLocalizations(product: Pick<ProductProfile, 'languages'>, languages: string[], first: string): string | undefined {
  const rows = languages
    .map((language) => ({ language, localization: localizationFor(product, language, first) }))
    .filter((row) => row.localization !== first);
  if (rows.length === 0) return undefined;
  return [
    '## The same demo is recorded on other localizations',
    `After this environment, the same PTE is installed and the same steps are recorded on: ${rows.map((r) => `${r.localization} (${r.language})`).join(', ')}.`,
    'Each is another demo company: another company name, another local currency, other standard data, the screen in another language.',
    '- The PTE creates every record the story uses. It does not rely on a record the demo company happens to hold.',
    '- A company-wide value (the local currency, the country) is read at run time, or set by the PTE without a condition and checked in `VerifyDemoData()`. It is never assumed.',
    '- The script and the recording name no value that differs between the companies: no company name, no amount in a local currency that only one of them has.',
    '- Codes and names the PTE seeds are the same everywhere; that is what the steps and the checks use.',
  ].join('\n');
}

function envName(context: WorkItemContext, seam: boolean, language?: string): string {
  const suffix = `${language ? ` ${language}` : ''}${seam ? ' (demo seam)' : ''}`;
  return `${`Demo #${context.itemId} ${context.itemTitle}`.slice(0, 60 - suffix.length).trim()}${suffix}`;
}

/** Tells the validate stage what a seam PTE must answer and seed. */
function seamValidateBlock(services: string[], names: string[], objects: string[]): string {
  return [
    '## Demo seam',
    `This item is built with the demo seam: answers from ${services.join(', ') || 'outside services'} are canned.`,
    `Recipes: ${names.length ? names.join(', ') : 'none (every answer was derived from the product code)'} ` +
      `(in ${RECIPES_DIR}).`,
    'Check the PTE against each recipe: every call the recipe lists is answered, and every seed table it lists is filled.',
    `The pipeline adds ${objects.join(' and ')} to the product when it builds, after this stage. ` +
      'They are not in the checkout. Their absence from the checkout is not a finding. ' +
      "Do not remove or change the PTE's subscriber to the seam event `OnBeforeSend` because of it. " +
      "The event's signature is in .claude/skills/demo-external-services/SKILL.md.",
  ].join('\n');
}

/** The recorder rules of a seam item: one generic rule, then the rules of each named recipe that has a file. */
function recorderRulesBlock(services: string[], names: string[], recipes: Recipe[]): string {
  const found = recipes.filter((r) => names.includes(r.name) && r.recorderRules);
  const generic =
    `The answers of ${services.join(', ') || 'the outside services'} are canned. ` +
    'Do not add a step that follows a link out of Business Central. ' +
    'Where a page offers a link to the outside party, press Next instead.';
  return ['## Recorder rules (demo seam)', generic, ...found.map((r) => `### ${r.name}\n${r.recorderRules}`)].join('\n\n');
}

export interface PipelineOptions {
  /** Continue from the saved state instead of starting over. */
  resume?: boolean;
  /** Forces the product (the `--product` flag); the processor uses it instead of the area path. */
  productKey?: string;
  /** 'video' also records a demo video. Default 'script'. */
  mode?: ItemMode;
  /**
   * Languages the item's video is also wanted in, besides the one recordings are written in. The
   * run itself records one video; this tells its agent stages that the same PTE and steps are
   * used again on other localizations.
   */
  languages?: string[];
  /**
   * Record the item's video again in this language. The run takes the script, the PTE and the
   * recording of the item's first run as they are, gives them an environment of the language's
   * localization, and records there. It writes no script and no recording of its own.
   */
  variant?: { language: string };
  /** Called as each step starts, for the dashboard's stage chips. */
  onStage?: (stage: PipelineStage) => void;
}

/**
 * The pipeline's steps in run order; branch runs only for a pull request, recording and video only
 * for video items, localize only for a video in another language than recordings are written in.
 */
export const PIPELINE_STAGES = [
  'profile', 'generate', 'validate', 'provision', 'activate', 'branch', 'deploy', 'verify', 'recording', 'localize', 'video',
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** Files of the item folder a language's run takes over, besides the script and the PTE. */
const VARIANT_FILES = ['recording.yml', 'narration.yml', 'recording.staging.yml'];

/**
 * Copies the first run's output into a language's folder. The symbol packages are left behind:
 * they are the first environment's, and the language's own are downloaded when its PTE is deployed.
 */
/** The folder that makes its parent a workspace root for the continia CLI. */
export const WORKSPACE_MARKER = '.continia';

export function seedVariant(from: ItemPaths, to: ItemPaths): void {
  const fromDir = join(from.scriptPath, '..');
  const toDir = join(to.scriptPath, '..');
  rmSync(toDir, { recursive: true, force: true });
  rmSync(join(to.ptePath, '..'), { recursive: true, force: true });
  mkdirSync(toDir, { recursive: true });
  cpSync(from.scriptPath, to.scriptPath);
  // The files the recording gives are the same in every language.
  if (existsSync(join(fromDir, FILES_DIR))) cpSync(join(fromDir, FILES_DIR), join(toDir, FILES_DIR), { recursive: true });
  for (const file of VARIANT_FILES) {
    if (existsSync(join(fromDir, file))) cpSync(join(fromDir, file), join(toDir, file));
  }
  cpSync(from.ptePath, to.ptePath, {
    recursive: true,
    filter: (source) => !/[\\/]\.alpackages([\\/]|$)/.test(source),
  });
  // The continia CLI takes the nearest folder with a `.continia` folder, upwards, as the workspace
  // root, and writes the symbol packages below that root. A language's folder lies inside the
  // item's folder, which already is such a root: without one of its own, the language's packages
  // land in the first run's PTE and the language's PTE has none (no captions in the language).
  mkdirSync(join(to.ptePath, '..', WORKSPACE_MARKER), { recursive: true });
}

export async function runPipeline(
  baseConfig: AppConfig,
  context: WorkItemContext,
  options: PipelineOptions = {},
  deps: PipelineDeps = defaultPipelineDeps,
): Promise<ScriptResult> {
  const variant = options.variant;
  // A language's run is the same pipeline with that language as the video's.
  const config: AppConfig = variant ? { ...baseConfig, videoLocale: variant.language } : baseConfig;
  const paths = itemPaths(config, context.itemId, variant?.language);
  const stages: StageUsage[] = [];
  const cli = deps.cli(config);

  // A fresh run on an item that already has output is a re-run after a retag.
  // Checked before generate overwrites the files.
  const previous =
    !variant && !options.resume && deps.fileExists(paths.scriptPath) && deps.fileExists(join(paths.ptePath, 'app.json'));
  if (!options.resume) deps.clearState(paths.statePath);
  const loaded = options.resume ? deps.loadState(paths.statePath) : undefined;
  let seeded: PipelineState | undefined;
  if (variant && !loaded) {
    // What the first run decided and wrote is taken as it is; the environment and the video are new.
    const first = deps.loadState(itemPaths(baseConfig, context.itemId).statePath);
    if (!first?.generate || !first.recordingChecked) {
      return {
        status: 'failed',
        errorMessage: `no ${variant.language} video: the item's first run left no checked recording to record again`,
      };
    }
    try {
      deps.seedVariant(itemPaths(baseConfig, context.itemId), paths);
    } catch (err) {
      return { status: 'failed', errorMessage: `no ${variant.language} video: ${err instanceof Error ? err.message : String(err)}` };
    }
    seeded = {
      generate: first.generate,
      ...(first.validate ? { validate: first.validate } : {}),
      ...(first.productKey ? { productKey: first.productKey } : {}),
      ...(first.source ? { source: first.source } : {}),
      recordingChecked: true,
    };
  }
  const state: PipelineState = loaded || seeded || {};
  const save = () => deps.saveState(paths.statePath, state);
  // Resume keeps the mode of the first attempt (the tag is gone by then).
  const mode: ItemMode = variant ? 'video' : options.mode ?? state.mode ?? 'script';
  state.mode = mode;
  // The source is fixed by the first attempt: a resume builds the commit its environment has.
  // A state file without one was a run on main.
  if (!loaded && context.source) state.source = context.source;
  // A seam item without a pull request gets its source after generate (newest main).
  let source = state.source;
  // Read once, on first use; a failure path of a resumed seam item may need them before the seam step.
  let recipes: Recipe[] | undefined;
  const loadedRecipes = (): Recipe[] => (recipes ??= deps.loadRecipes());

  const seam = () => {
    const generated = state.generate;
    if (!generated?.demoSeam) return undefined;
    // A state file from before the seam has none of these fields.
    const names = generated.recipes ?? [];
    let status: 'proven' | 'derived' = 'derived';
    try {
      status = seamStatus(names, loadedRecipes());
    } catch {
      // Unreadable recipes prove nothing; the seam step reports them as a failure.
    }
    return { services: generated.services ?? [], recipes: names, status };
  };

  const base = () => ({
    scriptPath: paths.scriptPath,
    ptePath: paths.ptePath,
    feature: state.generate?.feature,
    assumptions: state.generate?.assumptions ?? [],
    gaps: [
      ...(state.generate?.gaps ?? []),
      ...(state.validate?.warnings ?? []),
      ...(state.deployGaps ?? []),
    ],
    stages,
    costUsd: stages.reduce((sum, s) => sum + s.costUsd, 0),
    ...(source ? { source } : {}),
    ...(seam() ? { demoSeam: seam() } : {}),
  });

  const failed = async (errorMessage: string): Promise<ScriptResult> => {
    const env = state.envId ? await collectEnv(cli, state.envId).catch(() => undefined) : undefined;
    return { ...base(), status: 'failed', errorMessage, ...(env ? { env } : {}) };
  };

  const record = <T>(run: StageRun<T>): run is Extract<StageRun<T>, { ok: true }> => {
    stages.push(run.usage);
    return run.ok;
  };

  // Resolve the profile before any agent spends money: a version or
  // localization mismatch should fail here, not after generate and validate.
  const enter = (stage: PipelineStage) => options.onStage?.(stage);
  // The product is fixed by the first attempt: its files and environment belong to it.
  // A state file from before product profiles has no key: it was a Banking run.
  const savedKey = state.productKey ?? (loaded ? DEFAULT_PRODUCT_KEY : undefined);
  const key = savedKey ?? context.productKey ?? DEFAULT_PRODUCT_KEY;
  if (savedKey && context.productKey && context.productKey !== savedKey) {
    return failed(
      `item #${context.itemId} was started as ${savedKey} and cannot resume as ${context.productKey}; run it again without --resume`,
    );
  }
  let product: ProductProfile;
  try {
    product = productByKey(config, key);
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err));
  }
  const identity = product.dataAppIdentity;
  if (!identity) {
    return failed(
      `product "${product.key}" has no internal-access identity, and public-only mode is not supported yet`,
    );
  }
  if (product.requires.length) {
    return failed(`product "${product.key}" needs required products, which is not supported yet`);
  }
  state.productKey = product.key;
  // The recipes too: every item needs them for the backstop after generate, and an unreadable
  // folder should fail here, before generate is paid for. Later uses read the cache.
  try {
    loadedRecipes();
  } catch (err) {
    return failed(`demo recipes could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }

  // A pull request is built from its own worktree, which stands in for the product repo all run.
  let productSource = source ? deps.productSource(config) : undefined;
  let repoPath = product.repoPath;
  if (source && productSource) {
    try {
      repoPath = await productSource.checkout(product, context.itemId, source);
    } catch (err) {
      // A checkout can fail after the fetch or the owner marker; release never throws.
      await productSource.release(product, context.itemId);
      return failed(`checkout of ${sourceLabel(source)} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    let readDirs = [repoPath];

    let productApps = deps.discoverApps(repoPath);
    // The language of the video decides the localization it is recorded on.
    const localization = localizationFor(product, config.videoLocale, config.envLocalization);
    let countryDir = countryAppDir(productApps, product, localization);
    if (!state.envId && !state.profileId) {
      enter('profile');
      try {
        // A pinned profile is the one of the configured localization; a language with a
        // localization of its own gets the profile of that one.
        if (config.envProfileId && localization === config.envLocalization) {
          state.profileId = config.envProfileId;
        } else {
          const required = requiredBcVersion(productApps);
          if (!required) {
            return failed(
              `no app.json under ${repoPath} declares "application" or "platform"; ` +
                'set CONTINIA_ENV_PROFILE_ID to pin a profile',
            );
          }
          const profile = await selectProfile(cli, required, localization, (m) => log(`  ${m}`));
          log(`  ${product.repoDir} requires BC ${required}: using ${profile.description || profile.id} (${profile.id})`);
          state.profileId = profile.id;
        }
      } catch (err) {
        return failed(`profile selection failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const others = otherLocalizations(product, options.languages ?? [], localization);
    const withOthers = (text: string) => (others ? `${text}\n\n${others}` : text);
    let brief = withOthers(buildBrief(context, source));
    let where = pathsBlock(config, product, repoPath, paths);

    // A. Generate: research, PTE, recording script.
    if (!state.generate) {
      enter('generate');
      const run = await runAgentStage(
        config,
        'generate',
        ['invariants', 'generate'],
        // Only generate sees the earlier output as a previous version; by validate it is this run's.
        previous ? `${brief}\n\n${where}\n\n${previousRunBlock(paths)}` : `${brief}\n\n${where}`,
        generateOutputSchema,
        deps.stageDeps,
        readDirs,
      );
      if (!record(run)) return failed(run.error);
      if (run.output.status === 'failed') {
        return failed(run.output.errorMessage || 'generate stage failed without a message');
      }
      if (!deps.fileExists(paths.scriptPath)) return failed(`recording script not written to ${paths.scriptPath}`);
      if (!deps.fileExists(join(paths.ptePath, 'app.json'))) return failed(`PTE app.json not written in ${paths.ptePath}`);
      state.generate = run.output;
      save();
    }

    // Demo seam, on every run: a resume may come from a state file written before the seam.
    const allRecipes = loadedRecipes();
    if (!state.generate.demoSeam) {
      // Backstop: a flow that needs canned answers would otherwise give a short video without a word.
      let script: string;
      try {
        script = deps.readScript(paths.scriptPath);
      } catch (err) {
        return failed(`recording script could not be read: ${err instanceof Error ? err.message : String(err)}`);
      }
      const opened = recipeOpenedBy(script, allRecipes);
      if (opened) {
        return failed(`the script opens ${opened.page}, which needs the demo seam (recipe ${opened.recipe.name})`);
      }
    } else if (!product.demoSeam) {
      // Fails before an environment exists; applyDemoSeam would say the same in the branch stage.
      return failed(`demo seam could not be applied: product "${product.key}" has no demo seam`);
    } else if (!state.source) {
      // A seam item is built from source; without a pull request that is the newest main.
      try {
        state.source = await deps.mainSource(config, product);
      } catch (err) {
        return failed(err instanceof Error ? err.message : String(err));
      }
      save();
      source = state.source;
      productSource = deps.productSource(config);
      try {
        repoPath = await productSource.checkout(product, context.itemId, source);
      } catch (err) {
        // The finally below releases it, as it does every checkout.
        return failed(`checkout of ${sourceLabel(source)} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      // The later stages get the prompts a resume of this item would give them.
      brief = withOthers(buildBrief(context, source));
      readDirs = [repoPath];
      productApps = deps.discoverApps(repoPath);
      countryDir = countryAppDir(productApps, product, localization);
      where = pathsBlock(config, product, repoPath, paths);
    }

    // The PTE sees internal objects only with the identity the product repo grants
    // through internalsVisibleTo. Enforced in code on every run, resumes included,
    // so an older or slightly wrong app.json never reaches deploy.
    try {
      const changes = deps.enforcePteIdentity(paths.ptePath, identity);
      if (changes.length) log(`  PTE identity fixed: ${changes.join('; ')}`);
      const activation = deps.enforcePteActivation(paths.ptePath, product);
      if (activation.length) log(`  PTE activation added: ${activation.join('; ')}`);
    } catch (err) {
      return failed(`PTE check failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // B. Validate: blocking gate; the stage fixes and re-validates on its own.
    if (state.validate?.status !== 'passed') {
      enter('validate');
      let seamBlock = '';
      if (state.generate.demoSeam) {
        try {
          const objects = deps.seamObjects(product);
          seamBlock = seamValidateBlock(state.generate.services ?? [], state.generate.recipes ?? [], objects);
        } catch (err) {
          return failed(`demo seam could not be applied: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const run = await runAgentStage(
        config,
        'validate',
        ['invariants', 'validate'],
        seamBlock ? `${brief}\n\n${where}\n\n${seamBlock}` : `${brief}\n\n${where}`,
        validateOutputSchema,
        deps.stageDeps,
        readDirs,
      );
      if (!record(run)) return failed(run.error);
      state.validate = run.output;
      save();
      if (run.output.status === 'blocked') {
        return failed(`demo data validation blocked: ${run.output.blockers.join('; ') || 'no details'}`);
      }
    }

    try {
      // C. Provision a fresh environment and wait for it.
      enter('provision');
      if (!state.envId) {
        if (!state.profileId) return failed('no profile resolved for provisioning');
        log(`  Provisioning environment from profile ${state.profileId}...`);
        state.envId = await cli.createEnvironment(envName(context, state.generate.demoSeam === true, variant?.language), state.profileId);
        save();
      }
      await deps.waitForRunning(cli, state.envId, config.envReadyTimeoutMinutes * 60_000);

      // D. Activate: Continia products need the activation app before any deploy.
      // From a pull request only the activation app goes on here: the branch step installs the
      // external dependencies and publishes the country app from the worktree. A plain deps install
      // would put catalogue builds of the product's own apps on, which then block their replacement.
      const countryStep = !source && !state.countryAppInstalled && countryDir;
      if (!state.activated || countryStep) enter('activate');
      if (!state.activated) {
        const install = await cli.installAppById(state.envId, ACTIVATION_APP_ID);
        if (!install.installed) {
          return failed(`activation app install failed (${install.reasonCode ?? 'no reason code'})`);
        }
        state.activated = true;
        save();
      }

      // A product's activation can require its country app (Continia Banking - W1 for base), so the
      // country app's dependencies and the app itself go on before the PTE, which activates.
      if (countryStep) {
        const country = productApps.find((app) => app.dir === countryStep);
        if (!country?.id) return failed(`no app id in ${countryStep}/app.json`);
        await cli.installDependencies(state.envId, countryStep, resolve(repoPath));
        const install = await cli.installAppById(state.envId, country.id);
        if (!install.installed) {
          return failed(`country app "${country.name}" install failed (${install.reasonCode ?? 'no reason code'})`);
        }
        state.countryAppInstalled = true;
        save();
      }
    } catch (err) {
      return failed(`environment setup failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // D2. Branch: publish the product's apps from the pull request, exactly at its head commit.
    if (source && productSource && !state.branchPublished) {
      enter('branch');
      const label = sourceLabel(source);
      const fail = (reason: string, app?: string) =>
        failed(`publishing ${label} failed${app ? ` at ${app}` : ''}: ${reason}`);
      if (!state.envId) return fail('no environment');
      let changedFiles: string[];
      try {
        // An agent stage may have changed files in the worktree; publish what the PR holds.
        await productSource.restore(product, context.itemId, source);
        changedFiles = await productSource.changedFiles(product, context.itemId, source);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      // On the restored tree, so every attempt patches a clean file; the patched app is published too.
      if (state.generate.demoSeam) {
        try {
          changedFiles = [...changedFiles, deps.applyDemoSeam(product, repoPath)];
        } catch (err) {
          return failed(`demo seam could not be applied: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const published = await deps.publishBranchApps(
        { cli, log: (m) => log(`  ${m}`) },
        {
          envId: state.envId,
          repoPath,
          product,
          apps: productApps,
          localization,
          changedFiles,
          timeoutMs: config.branchDeployTimeoutMinutes * 60_000,
        },
      );
      if (!published.ok) return fail(published.reason, published.app);
      state.branchPublished = true;
      save();
    }

    // E. Deploy: symbols, compile, publish, fix loop.
    if (!state.deployGaps) {
      enter('deploy');
      // In code, not left to the deploy agent: with the wrong version the PTE cannot fetch the
      // activation app's symbols, and the agent only sometimes found out why.
      try {
        if (!state.envId) return failed('no environment');
        const version = await deps.alignActivationApp(cli, state.envId, paths.ptePath);
        if (version) log(`  Activation app ${version}`);
      } catch (err) {
        return failed(`activation app setup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      const deployPrompt = [
        brief,
        where,
        '## Environment',
        `- Environment id: ${state.envId}`,
        '- It is running and activated.',
        `- Publish banking-demo first: ${state.generate.needsBankingDemo ? 'yes' : 'no'}`,
        `- Country app for localization '${localization}': ${countryDir ?? 'none found'} (already installed)`,
      ].join('\n\n');
      const run = await runAgentStage(
        config,
        'deploy',
        ['invariants', 'deploy'],
        deployPrompt,
        deployOutputSchema,
        deps.stageDeps,
        readDirs,
      );
      if (!record(run)) return failed(run.error);
      if (run.output.status === 'failed') {
        return failed(run.output.errorMessage || 'deploy stage failed without a message');
      }
      state.deployGaps = run.output.gaps;
      save();
    }

    // F. Verify the PTE is installed, then collect credentials.
    enter('verify');
    try {
      const appName = deps.readAppName(paths.ptePath);
      const apps = await cli.listApps(state.envId);
      if (!apps.some((app) => app.name === appName)) {
        return failed(`deploy reported success but "${appName}" is not installed on ${state.envId}`);
      }
      const env = await collectEnv(cli, state.envId);
      if (mode !== 'video') return { ...base(), status: 'success', env };
      const itemDir = join(paths.scriptPath, '..');
      const videoFailed = (error: string): ScriptResult => {
        log(`  Video failed: ${error}`);
        return { ...base(), status: 'success', env, video: { ok: false, error } };
      };

      // G. Recording: written after deploy, when the PTE's symbols (Microsoft's included) are on disk.
      if (!state.recordingChecked) {
        enter('recording');
        const recordingPrompt = [
          brief,
          where,
          '## Recording tools',
          `- Recording script to turn into a recording: ${paths.scriptPath}`,
          `- Write: ${join(itemDir, 'recording.yml')} and ${join(itemDir, 'narration.yml')}`,
          `- Look up a page's real names: \`bun src/cli/index.ts symbols "${paths.ptePath}" "<page name>"\``,
          `- Check your recording: \`bun src/cli/index.ts recording-check "${itemDir}" "${paths.ptePath}"\``,
          ...(state.generate.demoSeam
            ? [recorderRulesBlock(state.generate.services ?? [], state.generate.recipes ?? [], loadedRecipes())]
            : []),
        ].filter(Boolean).join('\n\n');
        const run = await runAgentStage(config, 'recording', ['invariants', 'recording'], recordingPrompt, recordingOutputSchema, deps.stageDeps, readDirs);
        if (!record(run)) return videoFailed(run.error);
        if (run.output.status === 'failed') return videoFailed(run.output.errorMessage || 'recording stage failed without a message');
        const problems = deps.checkRecording(itemDir, paths.ptePath);
        if (problems.length) return videoFailed(`recording.yml failed the check: ${problems.join('; ')}`);
        state.recordingChecked = true;
        state.recordingNotes = run.output.notes.map((note) => note.trim()).filter(Boolean);
        save();
      }
      // H. Narration in the language of the video. The steps need nothing: they name pages and
      // fields by AL name, and the recorder turns their values into the language itself.
      const language = config.videoLocale;
      if (language.toLowerCase() !== SOURCE_LANGUAGE.toLowerCase() && !(state.narrationLanguages ?? []).includes(language)) {
        enter('localize');
        const file = narrationFile(language);
        const localizePrompt = [
          brief,
          '## Narration to put in another language',
          `- Language: ${language}`,
          `- Item folder: ${itemDir}`,
          `- Read: ${join(itemDir, 'narration.yml')}, ${join(itemDir, 'recording.yml')} and the recording script ${paths.scriptPath}`,
          `- Write: ${join(itemDir, file)}`,
          `- What a page shows in ${language}: \`bun src/cli/index.ts symbols "${paths.ptePath}" "<page name>" --language ${language}\``,
        ].filter(Boolean).join('\n\n');
        const run = await runAgentStage(config, 'localize', ['invariants', 'localize'], localizePrompt, localizeOutputSchema, deps.stageDeps, readDirs);
        if (!record(run)) return videoFailed(run.error);
        if (run.output.status === 'failed') return videoFailed(run.output.errorMessage || 'localize stage failed without a message');
        const problems = deps.checkLocalizedNarration(itemDir, language);
        if (problems.length) return videoFailed(`${file} failed the check: ${problems.join('; ')}`);
        state.narrationLanguages = [...(state.narrationLanguages ?? []), language];
        const notes = run.output.notes.map((note) => note.trim()).filter(Boolean);
        if (notes.length) state.recordingNotes = [...(state.recordingNotes ?? []), ...notes];
        save();
      }
      const reused = state.videoAttempted === true;
      state.videoAttempted = true;
      save();
      enter('video');
      log('  Recording demo video...');
      const video = await deps.makeVideo({
        itemDir: join(paths.scriptPath, '..'),
        url: env.url,
        user: env.username,
        password: env.password,
        config,
        symbolDirs: symbolDirsFor(paths.ptePath),
      });
      if (!video.ok) log(`  Video failed: ${video.error}`);
      const result = base();
      if (reused) {
        result.gaps.push(
          'video: re-recorded on an environment an earlier recording already used; the demo data may not be in its starting state',
        );
      }
      return {
        ...result,
        status: 'success',
        env,
        video: {
          ...(video.ok ? { ok: true, path: video.videoPath } : { ok: false, error: video.error }),
          // A part the recording agent left out is silent in the video itself.
          ...(state.recordingNotes?.length ? { notes: state.recordingNotes } : {}),
        },
      };
    } catch (err) {
      return failed(`verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    if (source && productSource) await productSource.release(product, context.itemId);
  }
}

/** Environment details for the work-item comment. */
async function collectEnv(cli: ContiniaCli, envId: string): Promise<EnvDetails> {
  const info = await cli.getEnvironment(envId);
  const users = await cli.getUsers(envId);
  const user = users.find((u) => u.password) ?? users[0];
  return {
    id: info.id,
    name: info.name,
    url: info.url,
    username: user?.username ?? '',
    password: user?.password ?? '',
  };
}
