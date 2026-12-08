import { readFileSync, statSync } from 'fs';
import type {
  AppConfig,
  WorkItemResponse,
  ItemProcessResult,
  ItemMode,
  ScriptResult,
  WorkItemUpdate,
} from '../types/index.ts';
import type { AttachmentRef } from '../sdk/azure-devops-client.ts';
import type { WorkItemContext, PipelineOptions } from './pipeline.ts';

import * as sdk from '../sdk/azure-devops-client.ts';
import { runPipeline } from './pipeline.ts';
import { htmlToText } from './html.ts';
import { lookupTriggeredBy } from '../utils/triggered-by.ts';
import { appendRun, capError, summarizeError } from './cost-ledger.ts';
import { jobBoard } from './jobs.ts';
import type { JobPhase } from './jobs.ts';
import type { RunRecord } from './cost-ledger.ts';
import { existsSync } from 'fs';
import { productByKey } from '../products/profile.ts';
import type { ProductProfile } from '../products/profile.ts';
import { selectProduct } from '../products/select.ts';
import { selectSource, SourceError } from './source-ref.ts';
import type { PrSource, SourceSelection } from './source-ref.ts';
import type { WorkItemRelation } from '../types/index.ts';
import { fetchItemFiles } from './item-files.ts';
import type { ItemFiles } from './item-files.ts';
import { itemFilesDir } from './pipeline.ts';

export interface ProcessorDeps {
  fetchComments: (config: AppConfig, workItemId: number) => Promise<string[]>;
  runPipeline: (
    config: AppConfig,
    context: WorkItemContext,
    options: PipelineOptions,
  ) => Promise<ScriptResult>;
  readScript: (path: string) => string;
  uploadAttachment: (
    config: AppConfig,
    fileName: string,
    content: string | Uint8Array<ArrayBuffer>,
  ) => Promise<AttachmentRef>;
  linkAttachment: (
    config: AppConfig,
    workItemId: number,
    attachmentUrl: string,
    comment: string,
  ) => Promise<WorkItemResponse>;
  addComment: (config: AppConfig, workItemId: number, text: string) => Promise<void>;
  removeTag: (config: AppConfig, workItemId: number, tag: string) => Promise<void>;
  /** Human-facing terminal output (used for dry-run reporting). */
  report: (text: string) => void;
  readVideo: (path: string) => Uint8Array<ArrayBuffer>;
  fileSize: (path: string) => number;
  /** Append a finished run to the dashboard's ledger. */
  recordRun: (config: AppConfig, run: RunRecord) => void;
  /** The item's revision history, used to find who tagged it. */
  fetchUpdates: (config: AppConfig, workItemId: number) => Promise<WorkItemUpdate[]>;
  /** Show the item's current stage on the dashboard; a null phase takes it off. */
  trackJob: (
    config: AppConfig,
    item: { itemId: number; title: string; mode: ItemMode; product?: string; sourceRef?: string },
    phase: JobPhase | null,
  ) => void;
  /** Whether a product's repo clone is on this machine. */
  repoExists: (path: string) => boolean;
  /** Reads one work item with its relations; the watcher's batch has none. */
  fetchItem: (config: AppConfig, workItemId: number) => Promise<WorkItemResponse>;
  /** Picks the pull request the demo is built from, if any. */
  selectSource: (
    config: AppConfig,
    product: ProductProfile,
    relations: WorkItemRelation[] | undefined,
  ) => Promise<SourceSelection>;
  /**
   * Downloads the files attached to the item into `dir`. `relations`: the item's, when they were
   * read already; otherwise the item is read for them. Never throws: a file that cannot be had is a note.
   */
  fetchFiles: (config: AppConfig, workItemId: number, relations: WorkItemRelation[] | undefined, dir: string) => Promise<ItemFiles>;
}

export const defaultProcessorDeps: ProcessorDeps = {
  fetchComments: sdk.getWorkItemComments,
  runPipeline: (config, context, options) => runPipeline(config, context, options),
  readScript: (path) => readFileSync(path, 'utf-8'),
  uploadAttachment: sdk.uploadAttachment,
  linkAttachment: sdk.linkAttachment,
  addComment: sdk.addWorkItemComment,
  removeTag: sdk.removeTagFromWorkItem,
  report: (text) => console.log(text),
  readVideo: (path) => new Uint8Array(readFileSync(path)),
  fileSize: (path) => statSync(path).size,
  recordRun: (config, run) => appendRun(config.costLogPath, run),
  fetchUpdates: sdk.getWorkItemUpdates,
  repoExists: existsSync,
  fetchItem: sdk.getWorkItem,
  selectSource: (config, product, relations) => selectSource(config, product, relations),
  fetchFiles: async (config, workItemId, relations, dir) => {
    try {
      const all = relations ?? (await sdk.getWorkItem(config, workItemId)).relations;
      return await fetchItemFiles(config, all, dir, sdk.downloadAttachment);
    } catch (err) {
      return { dir, names: [], notes: [`the item's attachments could not be read: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`] };
    }
  },
  trackJob: (config, item, phase) => {
    const board = jobBoard(config.jobsPath);
    if (phase) board.enter(item.itemId, item.title, item.mode, phase, item.product, item.sourceRef);
    else board.finish(item.itemId);
  },
};

function log(message: string): void {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  console.log(`[${ts}] ${message}`);
}

/** Escape text for safe inclusion in the HTML comment body ADO renders. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Marker embedded in every comment this pipeline posts, so later runs can filter them out of the brief. */
export const BOT_COMMENT_MARKER = '[create-scripts]';

/** Phrases identifying comments posted by builds that predate the marker. */
const LEGACY_BOT_PHRASES = [
  'Recording environment ready for',
  'Script generation failed for this work item',
];

export function isBotComment(text: string): boolean {
  return (
    text.includes(BOT_COMMENT_MARKER) ||
    LEGACY_BOT_PHRASES.some((phrase) => text.includes(phrase))
  );
}

/**
 * Split a work item's comments (oldest first) for the brief. Human comments
 * after the pipeline's last post are feedback on that run; the rest is context.
 * ADO stores comments as HTML and includes this pipeline's own posts (env
 * credentials, failure reports). Neither belongs in the agent's brief.
 */
export function splitComments(raw: string[]): { comments: string[]; feedback: string[] } {
  let lastBot = -1;
  raw.forEach((c, i) => {
    if (isBotComment(c)) lastBot = i;
  });
  const human = (list: string[]) =>
    list
      .filter((c) => !isBotComment(c))
      .map((c) => htmlToText(c))
      .filter((c) => c.length > 0);
  // No earlier post means no earlier run: everything is context.
  if (lastBot < 0) return { comments: human(raw), feedback: [] };
  return { comments: human(raw.slice(0, lastBot)), feedback: human(raw.slice(lastBot + 1)) };
}

const botFooter =`<p><em>Posted automatically by the create-scripts pipeline</em> <code>${BOT_COMMENT_MARKER}</code></p>`;

// ADO work-item comments render HTML, not Markdown — build HTML directly.
/** ADO's default work-item attachment size limit. */
const MAX_ATTACHMENT_BYTES = 130 * 1024 * 1024;

/** Short form of a source for the ledger and the jobs board: `pr:<id>@<8 chars>`. */
function sourceRef(source: PrSource): string {
  return `${source.prId === undefined ? 'main' : `pr:${source.prId}`}@${source.headCommit.slice(0, 8)}`;
}

/** The lines that follow a comment's first line: which PR the demo was built from, then the notes. */
function sourceLines(source: PrSource | undefined, notes: string[], demoSeam?: ScriptResult['demoSeam']): string[] {
  const lines: string[] = [];
  if (source) {
    const commit = escapeHtml(source.headCommit.slice(0, 8));
    lines.push(
      source.prId === undefined
        ? `<p>Built from ${escapeHtml(source.sourceBranch)}, commit ${commit}.</p>`
        : source.mergeCommit
        ? `<p>Built from ${escapeHtml(source.sourceBranch)}, commit ${commit} (PR ${source.prId} is completed).</p>`
        : `<p>Built from PR ${source.prId} (${escapeHtml(source.sourceBranch)}, commit ${commit}).</p>`,
    );
  }
  if (demoSeam) {
    const services = demoSeam.services.length > 0 ? `from ${escapeHtml(demoSeam.services.join(', '))}` : 'from an outside service';
    const recipe = demoSeam.recipes.length > 0 ? `recipe ${escapeHtml(demoSeam.recipes.join(', '))}` : 'no recipe';
    lines.push(`<p>Built with the demo seam: answers ${services} are canned (${recipe}, ${demoSeam.status}). Not for testing.</p>`);
  }
  for (const note of notes) lines.push(`<p>${escapeHtml(note)}</p>`);
  return lines;
}

/** Sends the reader to the canned answers and seed data when the video of a seam item failed. */
function seamVideoHint(demoSeam: NonNullable<ScriptResult['demoSeam']>): string {
  const recipe = demoSeam.recipes.length > 0 ? ` (recipe ${escapeHtml(demoSeam.recipes.join(', '))})` : '';
  return `<p>Check the canned answers and seed data${recipe}.</p>`;
}

function buildEnvComment(
  result: ScriptResult,
  fileName: string,
  videoNote = '',
  extra: string[] = [],
): string {
  const env = result.env;
  const feature = escapeHtml(result.feature ?? 'this feature');
  const url = env?.url ?? '';
  const lines = [
    `<p>Recording environment ready for <strong>${feature}</strong>.</p>`,
    ...extra,
    '<ul>',
    `<li><strong>Environment:</strong> ${escapeHtml(env?.name ?? '(unknown)')} (${escapeHtml(env?.id ?? '?')})</li>`,
    `<li><strong>URL:</strong> ${url ? `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>` : '(unknown)'}</li>`,
    `<li><strong>Username:</strong> ${escapeHtml(env?.username ?? '(unknown)')}</li>`,
    `<li><strong>Password:</strong> ${escapeHtml(env?.password ?? '(unknown)')}</li>`,
    '</ul>',
  ];
  if (result.assumptions && result.assumptions.length > 0) {
    lines.push('<p><strong>Assumptions made:</strong></p>', '<ul>');
    for (const a of result.assumptions) lines.push(`<li>${escapeHtml(a)}</li>`);
    lines.push('</ul>');
  }
  if (result.gaps && result.gaps.length > 0) {
    lines.push('<p><strong>Gaps to be aware of:</strong></p>', '<ul>');
    for (const g of result.gaps) lines.push(`<li>${escapeHtml(g)}</li>`);
    lines.push('</ul>');
  }
  lines.push(`<p>The recording script is attached to this work item as <code>${escapeHtml(fileName)}</code>.</p>`);
  if (videoNote) lines.push(videoNote);
  lines.push(
    '<p><strong>Not what you expected?</strong> Add a comment that says what to change (the flow to show, the demo data you want), then re-add the tag. The next run revises this version and treats your comment as the top priority.</p>',
    botFooter,
  );
  return lines.join('\n');
}

function buildFailureComment(result: ScriptResult, extra: string[] = []): string {
  const lines = [
    '<p>Script generation failed for this work item:</p>',
    ...extra,
    `<blockquote>${escapeHtml(result.errorMessage ?? 'unknown error')}</blockquote>`,
  ];
  if (result.env) {
    lines.push(
      '<p><strong>An environment was provisioned before the failure and is still running:</strong></p>',
      '<ul>',
      `<li><strong>Environment:</strong> ${escapeHtml(result.env.name)} (${escapeHtml(result.env.id)})</li>`,
      `<li><strong>URL:</strong> <a href="${escapeHtml(result.env.url)}">${escapeHtml(result.env.url)}</a></li>`,
      `<li><strong>Username:</strong> ${escapeHtml(result.env.username)}</li>`,
      `<li><strong>Password:</strong> ${escapeHtml(result.env.password)}</li>`,
      '</ul>',
    );
  }
  lines.push(
    '<p>The tag has been removed. To try again, add a comment with more detail if needed, then <strong>re-add the tag</strong>. The next run treats comments posted after this one as the top priority.</p>',
    botFooter,
  );
  return lines.join('\n');
}

function envList(env: NonNullable<ScriptResult['env']>): string {
  return [
    '<ul>',
    `<li><strong>Environment:</strong> ${escapeHtml(env.name)} (${escapeHtml(env.id)})</li>`,
    `<li><strong>URL:</strong> <a href="${escapeHtml(env.url)}">${escapeHtml(env.url)}</a></li>`,
    `<li><strong>Username:</strong> ${escapeHtml(env.username)}</li>`,
    `<li><strong>Password:</strong> ${escapeHtml(env.password)}</li>`,
    '</ul>',
  ].join('\n');
}

/** Why the product cannot give a video in one of the languages asked for, or undefined when it can in all. */
export function languageProblem(product: ProductProfile, languages: string[]): string | undefined {
  const known = Object.keys(product.languages ?? {}).map((tag) => tag.toLowerCase());
  const unknown = languages.filter((language) => !known.includes(language.toLowerCase()));
  if (unknown.length === 0) return undefined;
  const offered = Object.keys(product.languages ?? {}).join(', ') || 'none';
  return `no video can be made in ${unknown.join(', ')}: ${product.name} names no localization for it (languages it has: ${offered}). Remove the language tag or use one of these, then re-add the tag.`;
}

/** What a run left behind for the ledger, filled in as it goes. */
interface RunTrack {
  /**
   * Set once the pipeline starts. Before that nothing was spent and nothing was
   * provisioned, so a failure (e.g. a transient comment fetch error) keeps the
   * tag, the item is retried on the next cycle, and the ledger gets no line.
   */
  attempted: boolean;
  result?: ScriptResult;
  /** The pull request the demo is built from; undefined means main. */
  source?: PrSource;
  /** Lines about PRs that were not used, for the comment. */
  notes: string[];
  /** The dashboard job; gains its sourceRef once the source is selected. */
  job: { sourceRef?: string };
  /** Moves the item's stage chip on the dashboard. */
  enter: (phase: JobPhase) => void;
}

export async function processItem(
  config: AppConfig,
  item: WorkItemResponse,
  deps: ProcessorDeps = defaultProcessorDeps,
  options: PipelineOptions = {},
): Promise<ItemProcessResult> {
  const title = String(item.fields['System.Title'] ?? '(untitled)');
  const mode = options.mode ?? sdk.itemMode(config, item) ?? 'script';
  // A product named on the command line wins; otherwise the item's area path decides.
  const areaPath = String(item.fields['System.AreaPath'] ?? '').trim();
  let product: ProductProfile | undefined;
  if (options.productKey) {
    try {
      product = productByKey(config, options.productKey);
    } catch (err) {
      // An operator's typo, not an attempt: nothing is posted and the tag stays.
      const error = err instanceof Error ? err.message : String(err);
      log(`  Item #${item.id}: ${error}`);
      return { itemId: item.id, processed: false, error };
    }
  } else {
    product = selectProduct(config.products, areaPath);
  }
  // Dry runs write nothing, so they show no stages either.
  const job: { itemId: number; title: string; mode: ItemMode; product?: string; sourceRef?: string } = {
    itemId: item.id, title, mode, ...(product ? { product: product.key } : {}),
  };
  const enter = (phase: JobPhase) => {
    if (!config.dryRun) deps.trackJob(config, job, phase);
  };
  const track: RunTrack = { attempted: false, notes: [], job, enter };
  let outcome: ItemProcessResult;
  try {
    outcome = await runItem(config, item, deps, options, title, mode, track, areaPath, product);
  } finally {
    if (track.attempted && !config.dryRun) deps.trackJob(config, job, null);
  }
  // Dry runs post nothing, so they record nothing.
  if (track.attempted && !config.dryRun) {
    const triggeredBy = await lookupTriggeredBy(
      () => deps.fetchUpdates(config, item.id),
      [config.createScriptTag, config.createVideoTag],
      (msg) => log(`  Item #${item.id}: ${msg}`),
    );
    safeRecordRun(deps, config, item.id, title, mode, track, outcome, triggeredBy, product?.key);
  }
  return outcome;
}

// The ledger is bookkeeping for the dashboard, so a failed write must never
// change the outcome of an item.
function safeRecordRun(
  deps: ProcessorDeps,
  config: AppConfig,
  itemId: number,
  title: string,
  mode: ItemMode,
  track: RunTrack,
  outcome: ItemProcessResult,
  triggeredBy: string,
  product: string | undefined,
): void {
  const source = track.result?.source;
  const video = track.result?.video;
  const reason = outcome.error
    ? summarizeError(outcome.error)
    : video && !video.ok
      ? summarizeError(`video not attached: ${video.error ?? 'unknown error'}`)
      : undefined;
  try {
    deps.recordRun(config, {
      at: new Date().toISOString(),
      workItemId: itemId,
      title,
      outcome: outcome.processed ? 'completed' : 'failed',
      mode,
      ...(product ? { product } : {}),
      ...(source ? { sourceRef: sourceRef(source) } : {}),
      runCostUsd: outcome.costUsd ?? 0,
      stages: track.result?.stages ?? [],
      triggeredBy,
      ...(reason ? { reason } : {}),
      ...(outcome.error ? { error: capError(outcome.error) } : {}),
    });
  } catch (err) {
    log(`  Item #${itemId}: Skipping run ledger write — ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function runItem(
  config: AppConfig,
  item: WorkItemResponse,
  deps: ProcessorDeps,
  options: PipelineOptions,
  title: string,
  mode: ItemMode,
  track: RunTrack,
  areaPath: string,
  product: ProductProfile | undefined,
): Promise<ItemProcessResult> {
  log(`Processing item #${item.id}: ${title}`);
  let result: ScriptResult | undefined;
  // Once the pipeline returned, its result says what was built (a resume of an older state file runs on main).
  const extra = () => sourceLines(result ? result.source : track.source, track.notes, result?.demoSeam);

  try {
    // An item no product can serve is a finished attempt: say why and drop the tag,
    // or it would be rediscovered and fail again on every cycle.
    const problem = productProblem(config, areaPath, product, deps.repoExists);
    if (problem) {
      track.attempted = true;
      log(`  Item #${item.id}: ${problem}`);
      if (!config.dryRun) {
        await deps.addComment(config, item.id, buildFailureComment({ status: 'failed', errorMessage: problem }));
      }
      return { itemId: item.id, processed: false, error: problem };
    }

    // The watcher's batch has no relations; a local brief states its (empty) links and skips this.
    // Without the switch or a repository no PR can be used, so the lookup (and its failure mode) is skipped.
    let relations = item.relations;
    if (relations === undefined && config.prBranchDemos && product!.adoRepository) {
      relations = (await deps.fetchItem(config, item.id)).relations;
    }
    let selection: SourceSelection;
    try {
      selection = await deps.selectSource(config, product!, relations);
    } catch (err) {
      if (!(err instanceof SourceError)) throw err;
      // Like an item no product can serve: a finished attempt, or it would fail again every cycle.
      track.attempted = true;
      log(`  Item #${item.id}: ${err.message}`);
      if (!config.dryRun) {
        await deps.addComment(config, item.id, buildFailureComment({ status: 'failed', errorMessage: err.message }));
      }
      return { itemId: item.id, processed: false, error: err.message };
    }
    track.source = selection.source;
    track.notes = selection.notes;
    if (selection.source) track.job.sourceRef = sourceRef(selection.source);

    const { comments, feedback } = splitComments(await deps.fetchComments(config, item.id));

    const files = await deps.fetchFiles(config, item.id, relations, itemFilesDir(config, item.id));
    for (const note of files.notes) log(`  Item #${item.id}: ${note}`);
    if (files.names.length > 0) log(`  Item #${item.id}: attached file(s) ${files.names.join(', ')}`);

    const context: WorkItemContext = {
      itemId: item.id,
      itemTitle: title,
      itemType: String(item.fields['System.WorkItemType'] ?? ''),
      itemDescription: htmlToText(String(item.fields['System.Description'] ?? '')),
      comments,
      ...(feedback.length > 0 ? { feedback } : {}),
      ...(product ? { productKey: product.key } : {}),
      ...(selection.source ? { source: selection.source } : {}),
      ...(files.names.length > 0 ? { files: { dir: files.dir, names: files.names } } : {}),
    };

    // A language the product has no localization for is a finished attempt, found before anything is spent.
    const languages = mode === 'video' ? options.languages ?? sdk.videoLanguages(config, item) : [];
    const noLanguage = languageProblem(product!, languages);
    if (noLanguage) {
      track.attempted = true;
      log(`  Item #${item.id}: ${noLanguage}`);
      if (!config.dryRun) {
        await deps.addComment(config, item.id, buildFailureComment({ status: 'failed', errorMessage: noLanguage }));
      }
      return { itemId: item.id, processed: false, error: noLanguage };
    }

    log(`  Item #${item.id}: Running pipeline...`);
    track.attempted = true;
    result = await deps.runPipeline(config, context, {
      ...options,
      ...(mode === 'video' ? { mode } : {}),
      ...(languages.length > 0 ? { languages } : {}),
      onStage: track.enter,
    });
    // The same steps again, once per further language, each on an environment of its own. A
    // language that fails costs its video, never the item.
    if (result.status === 'success' && languages.length > 0) {
      const variants: NonNullable<ScriptResult['variants']> = [];
      for (const language of languages) {
        let variant: ScriptResult;
        if (!result.video?.ok) {
          variant = { status: 'failed', errorMessage: 'not recorded: the first video failed, so there is no proven recording to record again' };
        } else {
          log(`  Item #${item.id}: Recording again in ${language}...`);
          try {
            variant = await deps.runPipeline(config, context, {
              ...options, mode: 'video', variant: { language }, onStage: track.enter,
            });
          } catch (err) {
            variant = { status: 'failed', errorMessage: String(err) };
          }
          log(`  Item #${item.id}: ${language} ${variant.status === 'success' && variant.video?.ok ? 'recorded' : `failed: ${variant.errorMessage ?? variant.video?.error ?? 'unknown error'}`}`);
        }
        variants.push({ language, result: variant });
      }
      result.variants = variants;
      result.costUsd = (result.costUsd ?? 0) + variants.reduce((sum, v) => sum + (v.result.costUsd ?? 0), 0);
      result.stages = [...(result.stages ?? []), ...variants.flatMap((v) => v.result.stages ?? [])];
    }
    track.result = result;
    const costUsd = result.costUsd;
    log(`  Item #${item.id}: Agent cost $${(costUsd ?? 0).toFixed(4)}`);

    if (config.dryRun) {
      deps.report(buildDryRunReport(item.id, title, result, deps.readScript));
      return { itemId: item.id, processed: result.status === 'success', costUsd };
    }

    if (result.status !== 'success') {
      await deps.addComment(config, item.id, buildFailureComment(result, extra()));
      log(`  Item #${item.id}: Failed — ${result.errorMessage}`);
      return { itemId: item.id, processed: false, error: result.errorMessage, costUsd };
    }

    if (!result.scriptPath) {
      const msg = 'orchestrator reported success but returned no scriptPath';
      await deps.addComment(config, item.id, buildFailureComment({ status: 'failed', errorMessage: msg }));
      return { itemId: item.id, processed: false, error: msg, costUsd };
    }

    track.enter('deliver');
    const fileName = `recording-script-${item.id}.md`;
    const content = deps.readScript(result.scriptPath);
    const attachment = await deps.uploadAttachment(config, fileName, content);
    await deps.linkAttachment(
      config,
      item.id,
      attachment.url,
      `Recording script for ${result.feature ?? title}`,
    );
    let videoNote = '';
    if (result.video?.ok && result.video.path) {
      const size = deps.fileSize(result.video.path);
      if (size > MAX_ATTACHMENT_BYTES) {
        videoNote = `<p>The demo video is too large to attach (${Math.round(size / 1048576)} MB). It is on the server at <code>${escapeHtml(result.video.path)}</code>.</p>`;
      } else {
        const videoName = `demo-video-${item.id}.mp4`;
        try {
          const video = await deps.uploadAttachment(config, videoName, deps.readVideo(result.video.path));
          await deps.linkAttachment(config, item.id, video.url, `Demo video for ${result.feature ?? title}`);
          videoNote = `<p>The demo video is attached as <code>${escapeHtml(videoName)}</code>. It is a draft: watch it before sharing.</p>`;
        } catch (err) {
          // The script and env are delivered; a failed upload only costs the video attachment.
          videoNote = `<p><strong>The demo video could not be attached:</strong> ${escapeHtml(String(err))}. It is on the server at <code>${escapeHtml(result.video.path)}</code>.</p>`;
        }
      }
    } else if (result.video && !result.video.ok) {
      videoNote = `<p><strong>No video was attached:</strong> ${escapeHtml(result.video.error ?? 'unknown error')}</p>`;
      if (result.demoSeam) videoNote += seamVideoHint(result.demoSeam);
    }
    if (result.video?.notes?.length) {
      videoNote += `<p>Notes on the video:</p><ul>${result.video.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>`;
    }
    for (const { language, result: variant } of result.variants ?? []) {
      const lang = escapeHtml(language);
      const env = variant.env ? `<p>Environment of the ${lang} video:</p>\n${envList(variant.env)}` : '';
      const reason = variant.status !== 'success' ? variant.errorMessage : variant.video?.ok ? undefined : variant.video?.error ?? 'no video was made';
      if (reason !== undefined || !variant.video?.path) {
        videoNote += `<p><strong>No ${lang} video was attached:</strong> ${escapeHtml(reason ?? 'unknown error')}</p>${env}`;
        continue;
      }
      const size = deps.fileSize(variant.video.path);
      const videoName = `demo-video-${item.id}-${language}.mp4`;
      if (size > MAX_ATTACHMENT_BYTES) {
        videoNote += `<p>The ${lang} demo video is too large to attach (${Math.round(size / 1048576)} MB). It is on the server at <code>${escapeHtml(variant.video.path)}</code>.</p>${env}`;
        continue;
      }
      try {
        const video = await deps.uploadAttachment(config, videoName, deps.readVideo(variant.video.path));
        await deps.linkAttachment(config, item.id, video.url, `Demo video (${language}) for ${result.feature ?? title}`);
        videoNote += `<p>The ${lang} demo video is attached as <code>${escapeHtml(videoName)}</code>: the same steps on a ${lang} environment, with ${lang} voice and subtitles. It is a draft: watch it before sharing.</p>${env}`;
      } catch (err) {
        videoNote += `<p><strong>The ${lang} demo video could not be attached:</strong> ${escapeHtml(String(err))}. It is on the server at <code>${escapeHtml(variant.video.path)}</code>.</p>${env}`;
      }
      if (variant.video.notes?.length) {
        videoNote += `<p>Notes on the ${lang} video:</p><ul>${variant.video.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul>`;
      }
    }
    await deps.addComment(config, item.id, buildEnvComment(result, fileName, videoNote, extra()));

    log(`  Item #${item.id}: Script attached and environment details posted`);
    return { itemId: item.id, processed: true, costUsd };
  } catch (err) {
    log(`  Item #${item.id}: Error — ${err}`);
    if (!track.attempted) {
      log(`  Item #${item.id}: Pipeline not started; keeping the tag to retry next cycle`);
      return { itemId: item.id, processed: false, error: String(err) };
    }
    // Best-effort failure comment so a removed tag always has an explanation.
    // Carries the env when the pipeline provisioned one (e.g. the attachment
    // upload failed after a successful run) so its credentials aren't lost.
    if (!config.dryRun) {
      try {
        await deps.addComment(
          config,
          item.id,
          buildFailureComment({
            status: 'failed',
            errorMessage: String(err),
            ...(result?.env ? { env: result.env } : {}),
          }, extra()),
        );
      } catch {
        // ignore — the finally still removes the tag
      }
    }
    return { itemId: item.id, processed: false, error: String(err), costUsd: result?.costUsd };
  } finally {
    // The tag is the work queue: drop it after every real attempt (success or
    // failure) so the item isn't rediscovered. Re-tagging is how you request it
    // again. Skipped in dry-run (no writes). Best-effort — a failed removal just
    // means the item may be retried on the next cycle.
    if (track.attempted && !config.dryRun) {
      try {
        const tags = String(item.fields['System.Tags'] ?? '').split(';').map((t) => t.trim().toLowerCase());
        const optIns = [config.createScriptTag, config.createVideoTag].filter((t) => tags.includes(t.toLowerCase()));
        for (const tag of optIns.length ? optIns : [config.createScriptTag]) {
          // Each tag on its own: a failed removal must not keep the other tag (and the item) queued.
          await deps.removeTag(config, item.id, tag).catch((err) => log(`  Item #${item.id}: Failed to remove tag "${tag}" — ${err}`));
        }
      } catch (err) {
        log(`  Item #${item.id}: Failed to remove tag — ${err}`);
      }
    }
  }
}

/** Why no product can serve this item, or undefined when one can. */
function productProblem(
  config: AppConfig,
  areaPath: string,
  product: ProductProfile | undefined,
  repoExists: (path: string) => boolean,
): string | undefined {
  if (product) {
    return repoExists(product.repoPath)
      ? undefined
      : `the ${product.name} repo (${product.repoDir}) is not available on the server, so this item cannot be processed`;
  }
  const configured = config.products
    .flatMap((p) => p.areaPaths.map((path) => `"${path}" (${p.name})`))
    .join(', ');
  const where = areaPath ? `area path "${areaPath}" belongs to no configured product` : 'the work item has no area path';
  return `${where}, so there is no product to build a demo for. Configured area paths: ${configured || 'none'}`;
}

function buildDryRunReport(
  itemId: number,
  title: string,
  result: ScriptResult,
  readScript: (path: string) => string,
): string {
  const lines = [
    '',
    `===== [DRY RUN] Work item #${itemId}: ${title} =====`,
    `Status:  ${result.status}`,
    `Feature: ${result.feature ?? '-'}`,
    `Cost:    $${(result.costUsd ?? 0).toFixed(4)}`,
  ];

  if (result.env) {
    lines.push(
      '',
      '--- Environment (not posted to DevOps in dry run) ---',
      `  Name:     ${result.env.name} (${result.env.id})`,
      `  URL:      ${result.env.url}`,
      `  Username: ${result.env.username}`,
      `  Password: ${result.env.password}`,
    );
  }

  if (result.errorMessage) {
    lines.push('', `Error: ${result.errorMessage}`);
  }

  if (result.video) {
    lines.push('', `Video: ${result.video.ok ? result.video.path : `failed: ${result.video.error ?? 'unknown error'}`}`);
  }
  for (const { language, result: variant } of result.variants ?? []) {
    const video = variant.status !== 'success'
      ? `failed: ${variant.errorMessage ?? 'unknown error'}`
      : variant.video?.ok ? variant.video.path : `failed: ${variant.video?.error ?? 'no video was made'}`;
    lines.push('', `--- ${language} ---`, `  Video: ${video}`);
    if (variant.env) lines.push(`  Environment: ${variant.env.name} (${variant.env.id})`, `  URL:      ${variant.env.url}`, `  Username: ${variant.env.username}`, `  Password: ${variant.env.password}`);
  }

  if (result.scriptPath) {
    let content = `(could not read ${result.scriptPath})`;
    try {
      content = readScript(result.scriptPath);
    } catch {
      // keep the placeholder
    }
    lines.push('', `--- Recording script (${result.scriptPath}) ---`, content);
  }

  return lines.join('\n');
}
