import type {
  AppConfig,
  WorkItemResponse,
  ItemProcessResult,
} from '../types/index.ts';
import * as sdk from '../sdk/azure-devops-client.ts';
import * as proc from './processor.ts';
import * as pruner from './pruner.ts';
import { isAbsolute, resolve } from 'path';
import { DemoPortalAuth } from './demoportal-auth.ts';
import type { DemoPortalSession } from './demoportal-auth.ts';
import { runProcess } from './process-runner.ts';
import { createProductSource } from './product-source.ts';
import { createControlHandler, startControlServer } from '../server/control.ts';

export interface WatcherDeps {
  fetchItems: (config: AppConfig) => Promise<WorkItemResponse[]>;
  processItem: (
    config: AppConfig,
    item: WorkItemResponse,
  ) => Promise<ItemProcessResult>;
  /** Delete aged per-item output folders. Returns the count pruned. */
  pruneOutputs: (config: AppConfig) => number;
  /** Remove checkouts of pull request branches that no running item owns. */
  sweepSources: (config: AppConfig, runningItemIds: number[]) => Promise<void>;
  /** DemoPortal's Azure AD session; absent with an API token. Items wait while it needs a sign-in. */
  demoPortal?: DemoPortalSession;
}

async function defaultFetchItems(config: AppConfig): Promise<WorkItemResponse[]> {
  return sdk.queryTaggedWorkItems(config);
}

const defaultDeps: WatcherDeps = {
  fetchItems: defaultFetchItems,
  processItem: proc.processItem,
  pruneOutputs: pruner.pruneOldOutputs,
  sweepSources: (config, runningItemIds) => createProductSource(config).sweep(config.products, runningItemIds),
};

function log(message: string): void {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  console.log(`[${ts}] ${message}`);
}

/**
 * One poll cycle. The tag IS the work queue: discovery returns only tagged items,
 * and the processor removes the tag after every attempt — so there's no processed
 * state to track. Re-tagging an item is how you request it again.
 */
export async function runPollCycle(
  config: AppConfig,
  deps: WatcherDeps = defaultDeps,
): Promise<{ processed: number; errors: number; costUsd: number }> {
  let totalProcessed = 0;
  let totalErrors = 0;
  let totalCostUsd = 0;

  // Nothing is in checkout between cycles, so no item is running. Housekeeping: a failure never stops the cycle.
  try {
    await deps.sweepSources(config, []);
  } catch (err) {
    log(`  Source sweep failed: ${message(err)}`);
  }

  log('Polling for tagged items...');
  const items = await deps.fetchItems(config);
  log(`  Found ${items.length} tagged item(s)`);

  // Without a DemoPortal session every item would fail at provisioning and lose its tag.
  // Held items keep the tag, so they run on the first cycle after someone signs in.
  const held = items.length > 0 && deps.demoPortal !== undefined && !(await signedIn(deps.demoPortal));
  if (held) {
    log(`  DemoPortal sign-in needed; ${items.length} item(s) wait. Sign in from the dashboard or run continia auth login`);
  } else if (items.length === 0) {
    // Nothing to run: read the cached session only, so the dashboard shows a needed sign-in early.
    await deps.demoPortal?.peek().catch((err: unknown) => log(`  DemoPortal sign-in check failed: ${message(err)}`));
  }

  const queue = held ? [] : [...items];
  const worker = async (): Promise<void> => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        const result = await deps.processItem(config, item);
        totalCostUsd += result.costUsd ?? 0;
        if (result.processed) totalProcessed++;
        else totalErrors++;
      } catch (err) {
        log(`  Item #${item.id}: Fatal error — ${err}`);
        totalErrors++;
      }
    }
  };
  const workerCount = Math.min(Math.max(1, config.watchConcurrency), queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (config.outputRetentionDays > 0) {
    const prunedCount = deps.pruneOutputs(config);
    if (prunedCount > 0) log(`  Pruned ${prunedCount} aged output folder(s)`);
  }

  return { processed: totalProcessed, errors: totalErrors, costUsd: totalCostUsd };
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * True when DemoPortal has a usable session. A check that throws (the CLI could not
 * even start) does not hold work back: the item then reports its own error.
 */
async function signedIn(demoPortal: DemoPortalSession): Promise<boolean> {
  try {
    return await demoPortal.ensure();
  } catch (err) {
    log(`  DemoPortal sign-in check failed: ${message(err)}`);
    return true;
  }
}

/** A bare name (`continia`) is found on PATH; a relative path with a separator resolves against the process directory. */
function continiaCliExe(cliPath: string): string {
  return isAbsolute(cliPath) || !/[\\/]/.test(cliPath) ? cliPath : resolve(cliPath);
}

/** The DemoPortal session of the watcher; undefined with an API token (nothing to sign in to). */
export function createDemoPortal(config: AppConfig): DemoPortalSession | undefined {
  if (config.continiaAuthMethod !== 'azure-ad') return undefined;
  return new DemoPortalAuth(continiaCliExe(config.continiaCliPath), process.cwd(), runProcess, log);
}

/** Sleeps up to `ms`; ends early on abort, or when `wake.pending` is set (a sign-in completed). */
export function sleep(ms: number, signal: { aborted: boolean }, wake?: { pending: boolean }): Promise<void> {
  return new Promise(resolve => {
    const checkInterval = 1000;
    let elapsed = 0;
    const timer = setInterval(() => {
      elapsed += checkInterval;
      if (signal.aborted || wake?.pending || elapsed >= ms) {
        clearInterval(timer);
        resolve();
      }
    }, checkInterval);
  });
}

export async function startWatcher(config: AppConfig): Promise<void> {
  const signal = { aborted: false };

  const shutdown = () => {
    log('Shutting down...');
    signal.aborted = true;
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Waiting items run as soon as someone signs in, not a poll interval later.
  const wake = { pending: false };
  const demoPortal = createDemoPortal(config);
  if (demoPortal) demoPortal.onSignedIn = () => { wake.pending = true; };
  const deps: WatcherDeps = { ...defaultDeps, ...(demoPortal ? { demoPortal } : {}) };

  // The control API runs beside the loop, also while an item is being processed.
  const control = config.controlPort !== undefined
    ? startControlServer(config.controlPort, createControlHandler(demoPortal ? { demoPortal } : {}))
    : undefined;
  if (control) log(`Control API on port ${control.port}`);

  log(`Starting watcher — polling every ${config.pollIntervalMinutes} minutes`);

  while (!signal.aborted) {
    wake.pending = false;
    try {
      const result = await runPollCycle(config, deps);
      log(
        `Cycle complete: ${result.processed} processed, ${result.errors} errors, ` +
          `$${result.costUsd.toFixed(4)} total cost`,
      );
    } catch (err) {
      log(`Cycle failed: ${err}`);
    }

    if (!signal.aborted && !wake.pending) {
      log(`Sleeping ${config.pollIntervalMinutes} minutes...`);
      await sleep(config.pollIntervalMinutes * 60 * 1000, signal, wake);
    }
  }

  // Stopped last, so SIGTERM lets the process exit.
  control?.stop();

  log('Watcher stopped');
}
