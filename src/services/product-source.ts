import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ProductProfile } from '../products/profile.ts';
import type { AppConfig } from '../types/index.ts';
import { runProcess } from './process-runner.ts';
import type { Env, ProcessResult, RunProcess } from './process-runner.ts';
import { sourceLabel } from './source-ref.ts';
import type { PrSource } from './source-ref.ts';

export interface ProductSource {
  /** Fetches the PR, makes the detached worktree with the overlay, returns its absolute path. */
  checkout(product: ProductProfile, itemId: number, source: PrSource): Promise<string>;
  /** Repo-relative paths that differ between the merge base with the target branch and the head commit. */
  changedFiles(product: ProductProfile, itemId: number, source: PrSource): Promise<string[]>;
  /** Makes the worktree exactly the head commit again; overlay files are put back. */
  restore(product: ProductProfile, itemId: number, source: PrSource): Promise<void>;
  /** Removes the worktree, the item's refs and its work folder. Never throws. */
  release(product: ProductProfile, itemId: number): Promise<void>;
  /**
   * Prunes stale worktree registrations and deletes the refs and work folders of items that are not running:
   * not in `runningItemIds` and without an owner marker of a live process. Runs gc when the last one is over
   * 7 days old and no item is running. Never throws.
   */
  sweep(products: ProductProfile[], runningItemIds: number[]): Promise<void>;
}

/** The file-system operations the module needs. */
export interface SourceIo {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  removeDir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Names of the entries directly inside `path`. */
  listDir(path: string): Promise<string[]>;
  /** Paths of all files under `path`, relative to it, with `/` separators. */
  listFiles(path: string): Promise<string[]>;
  copyFile(from: string, to: string): Promise<void>;
  readText(path: string): Promise<string | undefined>;
  writeText(path: string, text: string): Promise<void>;
}

export interface ProductSourceOptions {
  /** Remote URL of the product's repository; defaults to the Azure DevOps URL. */
  remoteUrl?: (config: AppConfig, product: ProductProfile) => string;
  /** Whether a process with this id runs; defaults to a signal-0 probe. */
  isAlive?: (pid: number) => boolean;
}

const GIT_TIMEOUT_MS = 10 * 60 * 1000;
const GC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** Pids are reused: an owner marker older than this counts as dead whatever its pid. */
const OWNER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const OWNER_FILE = 'owner.json';

/** Signal 0 checks existence only; EPERM means the process exists under another user. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export const nodeSourceIo: SourceIo = {
  exists: async (path) => {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  },
  mkdir: async (path) => {
    await mkdir(path, { recursive: true });
  },
  removeDir: (path) => rm(path, { recursive: true, force: true }),
  rename: (from, to) => rename(from, to),
  listDir: async (path) => readdir(path),
  listFiles: async (path) => {
    const entries = await readdir(path, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(path.length + 1).replaceAll('\\', '/'));
  },
  copyFile: (from, to) => copyFile(from, to),
  readText: async (path) => {
    try {
      return await readFile(path, 'utf-8');
    } catch {
      return undefined;
    }
  },
  writeText: (path, text) => writeFile(path, text),
};

export function mirrorPath(config: AppConfig, product: ProductProfile): string {
  return resolve(config.stateDir, 'repos', `${product.repoDir}.git`);
}

export function workPath(config: AppConfig, itemId: number): string {
  return resolve(config.stateDir, 'work', String(itemId), 'repo');
}

function defaultRemoteUrl(config: AppConfig, product: ProductProfile): string {
  const [org, project, repo] = [config.org, config.project, product.adoRepository ?? ''].map(encodeURIComponent);
  return `https://dev.azure.com/${org}/${project}/_git/${repo}`;
}

const headRef = (itemId: number) => `refs/demo/${itemId}/head`;
const baseRef = (itemId: number) => `refs/demo/${itemId}/base`;
/** Kept across items (release and sweep leave it), so a fetch negotiates from it and receives only new objects. */
const mirrorRef = (branch: string) => `refs/mirror/${branch}`;

/** The target branch, into the item's base ref and into the persistent mirror ref. */
function targetRefspecs(itemId: number, source: PrSource): string[] {
  return [
    `+refs/heads/${source.targetBranch}:${baseRef(itemId)}`,
    `+refs/heads/${source.targetBranch}:${mirrorRef(source.targetBranch)}`,
  ];
}

/** One git call at a time per mirror, across every ProductSource instance in the process. */
const chains = new Map<string, Promise<unknown>>();

function serialised<T>(mirror: string, task: () => Promise<T>): Promise<T> {
  const result = (chains.get(mirror) ?? Promise.resolve()).then(task, task);
  const tail = result.catch(() => undefined);
  chains.set(mirror, tail);
  void tail.then(() => {
    if (chains.get(mirror) === tail) chains.delete(mirror);
  });
  return result;
}

/** First argument that is not an option, skipping the value after -c. */
function subcommand(args: string[]): string {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c') i++;
    else if (!args[i]!.startsWith('-')) return args[i]!;
  }
  return args[0] ?? '';
}

export function createProductSource(
  config: AppConfig,
  run: RunProcess = runProcess,
  io: SourceIo = nodeSourceIo,
  now: () => Date = () => new Date(),
  options: ProductSourceOptions = {},
): ProductSource {
  const remoteUrl = options.remoteUrl ?? defaultRemoteUrl;
  const isAlive = options.isAlive ?? processAlive;
  const workRoot = resolve(config.stateDir, 'work');
  const authValue = `Authorization: Basic ${Buffer.from(`:${config.pat}`).toString('base64')}`;
  const env: Env = {
    ...process.env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraheader',
    GIT_CONFIG_VALUE_0: authValue,
    // A failed authentication must fail, never wait for input.
    GIT_TERMINAL_PROMPT: '0',
  };
  function scrub(text: string): string {
    let out = text.replace(/Authorization:[^\r\n]*/gi, 'Authorization: [removed]');
    if (config.pat) out = out.split(config.pat).join('[removed]');
    return out.split(Buffer.from(`:${config.pat}`).toString('base64')).join('[removed]');
  }

  /** Runs git; returns the result and leaves the exit code to the caller. */
  async function gitRaw(args: string[], cwd: string) {
    const result = await run(['git', ...args], cwd, env, GIT_TIMEOUT_MS);
    return result;
  }

  /** The error of a failed git call, or undefined when it succeeded. */
  function gitError(args: string[], result: ProcessResult): Error | undefined {
    if (result.timedOut) return new Error(`git ${subcommand(args)} timed out after 10 minutes`);
    if (result.exitCode === 0) return undefined;
    const lines = scrub(result.stderr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return new Error(`git ${subcommand(args)} failed: ${lines[lines.length - 1] ?? `exit code ${result.exitCode}`}`);
  }

  async function git(args: string[], cwd: string): Promise<string> {
    const result = await gitRaw(args, cwd);
    const error = gitError(args, result);
    if (error) throw error;
    return result.stdout;
  }

  /**
   * Fetches the PR's branches. When the source branch is gone (a completed PR whose branch was deleted),
   * fetches the head commit itself instead and points the head ref at it.
   */
  async function fetchSource(mirror: string, itemId: number, source: PrSource): Promise<void> {
    const args = [
      'fetch',
      '--no-tags',
      'origin',
      `+refs/heads/${source.sourceBranch}:${headRef(itemId)}`,
      ...targetRefspecs(itemId, source),
    ];
    const result = await gitRaw(args, mirror);
    const error = gitError(args, result);
    if (!error) return;
    const branchGone =
      !result.timedOut &&
      result.stderr.toLowerCase().includes(`couldn't find remote ref refs/heads/${source.sourceBranch}`.toLowerCase());
    if (!branchGone) throw error;
    try {
      await git(['fetch', '--no-tags', 'origin', source.headCommit, ...targetRefspecs(itemId, source)], mirror);
    } catch {
      throw new Error(
        `${sourceLabel(source)} branch ${source.sourceBranch} is gone and commit ${source.headCommit.slice(0, 8)} cannot be fetched; run the item again without --resume`,
      );
    }
    await git(['update-ref', headRef(itemId), source.headCommit], mirror);
  }

  async function ensureMirror(product: ProductProfile): Promise<string> {
    const mirror = mirrorPath(config, product);
    if (!(await io.exists(mirror))) {
      // Built beside the final path and renamed, so an interrupted run leaves no half mirror.
      // No clone: the mirror holds only the refs checkout fetches into refs/demo.
      const parent = dirname(mirror);
      const tmp = `${mirror}.tmp`;
      await io.mkdir(parent);
      if (await io.exists(tmp)) await io.removeDir(tmp);
      await git(['init', '--bare', tmp], parent);
      // config, not 'remote add': that would add a default fetch refspec filling refs/remotes.
      await git(['config', 'remote.origin.url', remoteUrl(config, product)], tmp);
      await io.rename(tmp, mirror);
    }
    return mirror;
  }

  async function applyOverlay(product: ProductProfile, worktree: string): Promise<void> {
    if (!product.worktreeOverlay) return;
    const from = resolve(product.worktreeOverlay);
    if (!(await io.exists(from))) throw new Error(`worktree overlay not found: ${from}`);
    for (const rel of await io.listFiles(from)) {
      const target = join(worktree, rel);
      if (await io.exists(target)) continue;
      await io.mkdir(dirname(target));
      await io.copyFile(join(from, rel), target);
    }
  }

  /** True when the marker names a live process other than this one and is younger than OWNER_MAX_AGE_MS. */
  function ownerAlive(text: string | undefined): boolean {
    if (text === undefined) return false;
    try {
      const marker = JSON.parse(text) as { pid?: unknown; startedAt?: unknown };
      const started = Date.parse(typeof marker.startedAt === 'string' ? marker.startedAt : '');
      if (typeof marker.pid !== 'number' || Number.isNaN(started)) return false;
      if (now().getTime() - started > OWNER_MAX_AGE_MS) return false;
      // The sweeping process passes its own runs in `runningItemIds`, so a marker with its pid is
      // from a run before a restart: in a container the restarted watcher gets the same pid.
      if (marker.pid === process.pid) return false;
      return isAlive(marker.pid);
    } catch {
      return false;
    }
  }

  /** `runningItemIds` plus the items whose work folder names a live owner (a run in another process). */
  async function runningItems(runningItemIds: number[]): Promise<Set<string>> {
    const running = new Set(runningItemIds.map(String));
    try {
      if (!(await io.exists(workRoot))) return running;
      for (const name of await io.listDir(workRoot)) {
        if (!running.has(name) && ownerAlive(await io.readText(join(workRoot, name, OWNER_FILE)))) running.add(name);
      }
    } catch {
      // an unreadable work root has no owners
    }
    return running;
  }

  async function removeWorktree(mirror: string, worktree: string): Promise<void> {
    await gitRaw(['worktree', 'remove', '--force', '--force', worktree], mirror);
    if (await io.exists(worktree)) await io.removeDir(worktree);
  }

  return {
    checkout(product, itemId, source) {
      const mirror = mirrorPath(config, product);
      return serialised(mirror, async () => {
        await ensureMirror(product);
        // Tells a sweep in another process (the watcher) that this item is in use, before the fetch
        // writes its refs and objects, so neither the refs nor a gc pass can pull them away.
        const workDir = join(workRoot, String(itemId));
        await io.mkdir(workDir);
        await io.writeText(
          join(workDir, OWNER_FILE),
          JSON.stringify({ pid: process.pid, startedAt: now().toISOString() }),
        );
        await fetchSource(mirror, itemId, source);
        const ancestor = await gitRaw(['merge-base', '--is-ancestor', source.headCommit, headRef(itemId)], mirror);
        if (ancestor.timedOut) throw new Error('git merge-base timed out after 10 minutes');
        if (ancestor.exitCode !== 0) {
          throw new Error(
            `${sourceLabel(source)} head ${source.headCommit.slice(0, 8)} is no longer on ${source.sourceBranch}; re-add the tag to use the new commit`,
          );
        }
        const worktree = workPath(config, itemId);
        await removeWorktree(mirror, worktree);
        await git(['worktree', 'prune'], mirror);
        await io.mkdir(dirname(worktree));
        await git(['worktree', 'add', '--detach', worktree, source.headCommit], mirror);
        await applyOverlay(product, worktree);
        // A missing host folder becomes an empty bind mount: fail here, not at the first compile.
        for (const rel of [product.rulesetSubPath, ...Object.values(product.rulesetOverrides)]) {
          if (rel && !(await io.exists(join(worktree, rel)))) {
            throw new Error(`ruleset not found in the checkout: ${rel} (is the worktree overlay mounted?)`);
          }
        }
        return worktree;
      });
    },

    changedFiles(product, itemId, source) {
      const mirror = mirrorPath(config, product);
      return serialised(mirror, async () => {
        // A completed PR is built from main, where head and base are the same commit: the files
        // it changed are what its merge commit changed.
        const [from, to] = source.mergeCommit
          ? [`${source.mergeCommit}^1`, source.mergeCommit]
          : [(await git(['merge-base', source.headCommit, baseRef(itemId)], mirror)).trim(), source.headCommit];
        const out = await git(['-c', 'core.quotePath=false', 'diff', '--name-only', from, to], mirror);
        return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      });
    },

    restore(product, itemId, source) {
      const mirror = mirrorPath(config, product);
      return serialised(mirror, async () => {
        const worktree = workPath(config, itemId);
        await git(['reset', '--hard', source.headCommit], worktree);
        // -x: an ignored file an agent changed must go too; the overlay is put back right after.
        await git(['clean', '-fdx'], worktree);
        await applyOverlay(product, worktree);
      });
    },

    release(product, itemId) {
      const mirror = mirrorPath(config, product);
      return serialised(mirror, async () => {
        const attempt = async (task: () => Promise<unknown>) => {
          try {
            await task();
          } catch {
            // release never throws
          }
        };
        await attempt(() => removeWorktree(mirror, workPath(config, itemId)));
        for (const ref of [headRef(itemId), baseRef(itemId)]) {
          await attempt(() => gitRaw(['update-ref', '-d', ref], mirror));
        }
        await attempt(() => io.removeDir(join(workRoot, String(itemId))));
      }).catch(() => undefined);
    },

    async sweep(products, runningItemIds) {
      const running = await runningItems(runningItemIds);
      const seen = new Set<string>();
      for (const product of products) {
        const mirror = mirrorPath(config, product);
        if (seen.has(mirror)) continue;
        seen.add(mirror);
        try {
          if (!(await io.exists(mirror))) continue;
          await serialised(mirror, async () => {
            await git(['worktree', 'prune'], mirror);
            const refs = await git(['for-each-ref', '--format=%(refname)', 'refs/demo'], mirror);
            for (const ref of refs.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
              if (running.has(ref.split('/')[2] ?? '')) continue;
              await git(['update-ref', '-d', ref], mirror);
            }
            // gc --prune=now could delete objects a running fetch has just written.
            if (running.size > 0) return;
            const marker = join(mirror, 'last-gc');
            const last = Date.parse((await io.readText(marker)) ?? '');
            if (Number.isNaN(last) || now().getTime() - last > GC_INTERVAL_MS) {
              await git(['gc', '--prune=now'], mirror);
              await io.writeText(marker, now().toISOString());
            }
          });
        } catch {
          // sweep never throws
        }
      }
      try {
        if (!(await io.exists(workRoot))) return;
        for (const name of await io.listDir(workRoot)) {
          if (running.has(name)) continue;
          try {
            await io.removeDir(join(workRoot, name));
          } catch {
            // keep going
          }
        }
      } catch {
        // sweep never throws
      }
    },
  };
}
