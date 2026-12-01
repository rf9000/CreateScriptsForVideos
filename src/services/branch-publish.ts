import { join } from 'path';
import type { ContiniaCli, DeployAppResult } from './continia-cli.ts';
import type { ProductProfile } from '../products/profile.ts';
import { branchDeploySet, repoBuiltAppNames, type ProductApp } from '../utils/product-repo.ts';

export type BranchPublishResult = { ok: true; apps: string[] } | { ok: false; reason: string; app?: string };

export interface BranchPublishDeps {
  cli: ContiniaCli;
  log: (m: string) => void;
  /** Test override for the sibling-race backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** Test override for the clock behind `timeoutMs`. */
  now?: () => number;
}

export interface BranchPublishArgs {
  envId: string;
  repoPath: string;
  product: ProductProfile;
  apps: ProductApp[];
  localization: string;
  changedFiles: string[];
  /** Budget for the whole run; each deploy gets what is left. */
  timeoutMs: number;
  unpublishDependents?: boolean;
}

/**
 * Backoff for a deploy that reports a sibling this same run just published as
 * "not published" (seen on freshly created environments; the same deploy goes
 * green once the environment settles).
 */
const SIBLING_RACE_RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000];

/**
 * alc output starts with its banner and warnings; the comment needs the errors. Keeps the first
 * `max` error lines (code, file and line, message) and counts the rest. Output with no error line
 * comes back unchanged.
 */
export function compileErrors(output: string, max = 2): string {
  const errors = output.split(/\r?\n/).map((l) => l.trim()).filter((l) => /: error [A-Z]+\d+:/.test(l));
  if (errors.length === 0) return output;
  const more = errors.length > max ? ` (+${errors.length - max} more)` : '';
  return `${errors.length} error(s): ${errors.slice(0, max).join('; ')}${more}`;
}

/** True when a row is refused as `unpublished-sibling` naming an app already published in this run. */
function isSiblingRace(rows: DeployAppResult[], publishedApps: ReadonlySet<string>): boolean {
  return rows.some(
    (r) =>
      r.code === 'unpublished-sibling' &&
      [...publishedApps].some((app) => String(r.error ?? '').includes(`${app} is not published`)),
  );
}

/** Compile and publish the apps a pull-request demo needs, dependency-first, from the checked-out repo. */
export async function publishBranchApps(deps: BranchPublishDeps, args: BranchPublishArgs): Promise<BranchPublishResult> {
  const { cli, log } = deps;
  const { envId, repoPath, product, apps } = args;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const started = now();

  try {
    const order = branchDeploySet(apps, product, args.localization, args.changedFiles);
    if (order.length === 0) return { ok: false, reason: 'no deployable apps' };

    const repoBuilt = repoBuiltAppNames(apps);
    // Install an app's catalogue dependencies, except apps this repo builds itself
    // (those are deployed from the checkout); the rest go in one by one by id.
    const installDeps = async (dir: string): Promise<void> => {
      const wouldInstall = await cli.previewDependencies(envId, dir, repoPath);
      const siblings = wouldInstall.filter((n) => repoBuilt.has(n));
      if (siblings.length === 0) {
        await cli.installDependencies(envId, dir, repoPath);
        return;
      }
      log(`publish: deps install for ${dir} would fetch repo-built ${siblings.join(', ')} - skipping those, installing the rest by id`);
      const ids = apps.find((a) => a.dir === dir)?.dependencyIds ?? {};
      for (const name of wouldInstall.filter((n) => !repoBuilt.has(n))) {
        const id = ids[name];
        if (!id) {
          log(`publish: ${dir}/app.json declares no id for dependency '${name}' - NOT installed`);
          continue;
        }
        await cli.installAppById(envId, id);
      }
    };

    const rulesetFor = (dir: string): string | undefined => {
      const sub = product.rulesetOverrides[dir] ?? product.rulesetSubPath;
      return sub ? join(repoPath, sub) : undefined;
    };

    const published = new Set<string>();
    const done: string[] = [];
    const remainingMs = () => args.timeoutMs - (now() - started);
    const timedOut = (dir: string): BranchPublishResult =>
      ({ ok: false, reason: `timed out after ${Math.round(args.timeoutMs / 60_000)} min`, app: dir });
    for (const dir of order) {
      if (remainingMs() <= 0) return timedOut(dir);

      log(`publish: deploying ${dir}`);
      await installDeps(dir);
      await cli.downloadSymbols(envId, dir, repoPath);
      const ruleset = rulesetFor(dir);
      const deploy = () =>
        cli.deployApp(envId, join(repoPath, dir), {
          cwd: repoPath,
          ...(ruleset ? { ruleset } : {}),
          ...(args.unpublishDependents ? { unpublishDependents: true } : {}),
          // The budget covers the whole stage: every attempt gets what is left when it starts.
          timeoutMs: remainingMs(),
        });
      let rows = await deploy();
      for (const delay of SIBLING_RACE_RETRY_DELAYS_MS) {
        if (!isSiblingRace(rows, published)) break;
        log(`publish: ${dir}: an app just published is reported as not published - redeploying in ${Math.round(delay / 1000)}s`);
        await sleep(delay);
        if (remainingMs() <= 0) return timedOut(dir);
        rows = await deploy();
      }
      if (rows.length === 0) return { ok: false, reason: 'deploy returned no result', app: dir };
      const failed = rows.find((r) => !(r.compiled && r.published));
      if (failed) {
        const detail = failed.code === 'compile-failed' ? compileErrors(failed.error ?? '') : (failed.error ?? failed.app);
        return { ok: false, reason: `${failed.code ?? 'deploy-failed'}: ${detail}`, app: dir };
      }
      for (const r of rows) published.add(r.app);
      done.push(dir);
    }
    return { ok: true, apps: done };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
