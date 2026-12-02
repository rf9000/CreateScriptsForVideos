import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { createProductSource, mirrorPath, workPath } from '../../src/services/product-source.ts';
import type { SourceIo } from '../../src/services/product-source.ts';
import type { Env, ProcessResult, RunProcess } from '../../src/services/process-runner.ts';
import type { PrSource } from '../../src/services/source-ref.ts';
import { testConfig } from '../helpers/config.ts';
import { testProducts } from '../helpers/products.ts';

const config = testConfig({ stateDir: 'state' });
const banking = testProducts().find((p) => p.adoRepository)!;
const product = {
  ...banking,
  adoRepository: 'Continia Banking',
  worktreeOverlay: undefined,
  rulesetSubPath: undefined,
  rulesetOverrides: {},
};
const source: PrSource = { prId: 63200, sourceBranch: 'Userstory/RF/Bank Code#1', targetBranch: 'main', headCommit: 'abcdef1234567890' };
const mirror = mirrorPath(config, product);
const ok: ProcessResult = { exitCode: 0, stdout: '', stderr: '' };

interface Call { cmd: string[]; cwd: string; env?: Env }

function fakeRun(handler: (cmd: string[]) => Partial<ProcessResult> | Promise<Partial<ProcessResult>> = () => ({})) {
  const calls: Call[] = [];
  const run: RunProcess = async (cmd, cwd, env) => {
    calls.push({ cmd, cwd, env });
    return { ...ok, ...(await handler(cmd)) };
  };
  return { run, calls };
}

function fakeIo(initial: { files?: Record<string, string>; dirs?: string[]; listing?: Record<string, string[]> } = {}) {
  const files = new Map(Object.entries(initial.files ?? {}).map(([k, v]) => [resolve(k), v]));
  const dirs = new Set((initial.dirs ?? []).map((d) => resolve(d)));
  const removed: string[] = [];
  const copied: Array<[string, string]> = [];
  const renamed: Array<[string, string]> = [];
  const io: SourceIo = {
    exists: async (p) => files.has(resolve(p)) || dirs.has(resolve(p)),
    mkdir: async (p) => { dirs.add(resolve(p)); },
    removeDir: async (p) => { removed.push(resolve(p)); dirs.delete(resolve(p)); },
    rename: async (from, to) => { renamed.push([resolve(from), resolve(to)]); dirs.delete(resolve(from)); dirs.add(resolve(to)); },
    listDir: async (p) => [...dirs].filter((d) => resolve(d, '..') === resolve(p)).map((d) => d.split(/[\\/]/).pop()!),
    listFiles: async (p) => initial.listing?.[p] ?? [],
    copyFile: async (from, to) => { copied.push([from, to]); files.set(resolve(to), ''); },
    readText: async (p) => files.get(resolve(p)),
    writeText: async (p, t) => { files.set(resolve(p), t); },
  };
  return { io, files, dirs, removed, copied, renamed };
}

const base64 = Buffer.from(`:${config.pat}`).toString('base64');
const fixedNow = new Date('2026-11-30T12:00:00Z');
const daysAgo = (n: number) => new Date(fixedNow.getTime() - n * 86_400_000).toISOString();

describe('product source', () => {
  test('paths', () => {
    expect(mirrorPath(config, product)).toBe(resolve('state', 'repos', `${product.repoDir}.git`));
    expect(workPath(config, 7)).toBe(resolve('state', 'work', '7', 'repo'));
  });

  test('first checkout builds an empty mirror beside the final path and renames it; a second one does not', async () => {
    const fs = fakeIo();
    const { run, calls } = fakeRun((cmd) => {
      if (cmd[1] === 'init') fs.dirs.add(resolve(`${mirror}.tmp`));
      return {};
    });
    const src = createProductSource(config, run, fs.io, () => fixedNow);
    await src.checkout(product, 1, source);
    const setup = calls.filter((c) => ['init', 'config', 'clone'].includes(c.cmd[1]!));
    expect(setup.map((c) => c.cmd)).toEqual([
      ['git', 'init', '--bare', `${mirror}.tmp`],
      ['git', 'config', 'remote.origin.url', 'https://dev.azure.com/my-org/my-project/_git/Continia%20Banking'],
    ]);
    expect(setup[1]!.cwd).toBe(`${mirror}.tmp`);
    expect(fs.renamed).toEqual([[resolve(`${mirror}.tmp`), resolve(mirror)]]);
    await src.checkout(product, 2, source);
    expect(calls.filter((c) => c.cmd[1] === 'init')).toHaveLength(1);
  });

  test('a leftover .tmp is removed first; an interrupted creation is retried by the next checkout', async () => {
    const tmp = resolve(`${mirror}.tmp`);
    const fs = fakeIo({ dirs: [tmp] });
    let failInit = true;
    const { run, calls } = fakeRun((cmd) => {
      if (cmd[1] === 'init' && failInit) return { exitCode: 1, stderr: 'killed' };
      return {};
    });
    const src = createProductSource(config, run, fs.io, () => fixedNow);
    await expect(src.checkout(product, 1, source)).rejects.toThrow('git init failed: killed');
    expect(fs.removed).toEqual([tmp]);
    expect(fs.renamed).toEqual([]);
    failInit = false;
    await src.checkout(product, 1, source);
    expect(fs.renamed).toEqual([[tmp, resolve(mirror)]]);
    expect(calls.filter((c) => c.cmd[1] === 'init')).toHaveLength(2);
  });

  test('a timed-out ancestor check is a timeout, not a force-push', async () => {
    const { run } = fakeRun((cmd) => (cmd[2] === '--is-ancestor' ? { exitCode: -1, timedOut: true } : {}));
    const { io } = fakeIo({ dirs: [mirror] });
    await expect(createProductSource(config, run, io).checkout(product, 1, source)).rejects.toThrow('timed out');
  });

  test('the error prefix names the git subcommand, not -c', async () => {
    const { run } = fakeRun((cmd) => (cmd.includes('diff') ? { exitCode: 1, stderr: 'bad revision' } : { stdout: 'b' }));
    const { io } = fakeIo({ dirs: [mirror] });
    await expect(createProductSource(config, run, io).changedFiles(product, 1, source)).rejects.toThrow(
      'git diff failed: bad revision',
    );
  });

  test('two instances on one mirror never overlap git calls', async () => {
    let active = 0;
    let maxActive = 0;
    const { run } = fakeRun(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return {};
    });
    const { io } = fakeIo({ dirs: [mirror] });
    const a = createProductSource(config, run, io);
    const b = createProductSource(config, run, io);
    await Promise.all([a.checkout(product, 1, source), b.checkout(product, 2, source), a.release(product, 3)]);
    expect(maxActive).toBe(1);
  });

  test('sweep deletes refs of items that are not running', async () => {
    const { run, calls } = fakeRun((cmd) =>
      cmd[1] === 'for-each-ref'
        ? { stdout: 'refs/demo/77/head\nrefs/demo/77/base\nrefs/demo/88/head\nrefs/demo/88/base\n' }
        : {},
    );
    const fs = fakeIo({ dirs: [mirror], files: { [resolve(mirror, 'last-gc')]: daysAgo(1) } });
    await createProductSource(config, run, fs.io, () => fixedNow).sweep([product], [88]);
    expect(calls.map((c) => c.cmd.slice(1))).toEqual([
      ['worktree', 'prune'],
      ['for-each-ref', '--format=%(refname)', 'refs/demo'],
      ['update-ref', '-d', 'refs/demo/77/head'],
      ['update-ref', '-d', 'refs/demo/77/base'],
    ]);
  });

  test('fetch and worktree add argv; the branch is one argv element', async () => {
    const { run, calls } = fakeRun();
    const { io } = fakeIo({ dirs: [mirror] });
    const path = await createProductSource(config, run, io).checkout(product, 5, source);
    expect(path).toBe(workPath(config, 5));
    const fetch = calls.find((c) => c.cmd[1] === 'fetch')!;
    expect(fetch.cwd).toBe(mirror);
    expect(fetch.cmd).toEqual([
      'git', 'fetch', '--no-tags', 'origin',
      '+refs/heads/Userstory/RF/Bank Code#1:refs/demo/5/head',
      '+refs/heads/main:refs/demo/5/base',
      '+refs/heads/main:refs/mirror/main',
    ]);
    const add = calls.find((c) => c.cmd[1] === 'worktree' && c.cmd[2] === 'add')!;
    expect(add.cmd).toEqual(['git', 'worktree', 'add', '--detach', workPath(config, 5), source.headCommit]);
    const removeIdx = calls.findIndex((c) => c.cmd[2] === 'remove');
    expect(removeIdx).toBeGreaterThan(-1);
    expect(removeIdx).toBeLessThan(calls.indexOf(add));
    expect(calls.find((c) => c.cmd[2] === 'remove')!.cmd).toEqual(['git', 'worktree', 'remove', '--force', '--force', workPath(config, 5)]);
  });

  test('the PAT is only in the environment, as the extraheader', async () => {
    const { run, calls } = fakeRun();
    const { io } = fakeIo();
    await createProductSource(config, run, io).checkout(product, 1, source);
    for (const call of calls) {
      const text = call.cmd.join(' ');
      expect(text).not.toContain(config.pat);
      expect(text).not.toContain(base64);
      expect(call.env?.GIT_CONFIG_COUNT).toBe('1');
      expect(call.env?.GIT_CONFIG_KEY_0).toBe('http.extraheader');
      expect(call.env?.GIT_CONFIG_VALUE_0).toBe(`Authorization: Basic ${base64}`);
      expect(call.env?.GIT_TERMINAL_PROMPT).toBe('0');
    }
  });

  test('a failing git call throws the last stderr line without the Authorization value', async () => {
    const { run } = fakeRun((cmd) =>
      cmd[1] === 'fetch'
        ? { exitCode: 128, stderr: `warn\nfatal: bad Authorization: Basic ${base64} rejected\n` }
        : {},
    );
    const { io } = fakeIo({ dirs: [mirror] });
    const error = await createProductSource(config, run, io).checkout(product, 1, source).catch((e: Error) => e);
    expect((error as Error).message).toContain('fatal: bad');
    expect((error as Error).message).not.toContain(base64);
    expect((error as Error).message).not.toContain('warn');
  });

  describe('a source branch that is gone (merged PR, branch deleted)', () => {
    const gone = { exitCode: 128, stderr: 'fatal: couldn\'t find remote ref refs/heads/Userstory/RF/Bank Code#1\n' };

    test('fetches the head commit itself and points the head ref at it', async () => {
      const { run, calls } = fakeRun((cmd) => (cmd[1] === 'fetch' && cmd[4]!.startsWith('+refs/heads/Userstory') ? gone : {}));
      const { io } = fakeIo({ dirs: [mirror] });
      const path = await createProductSource(config, run, io).checkout(product, 5, source);
      expect(path).toBe(workPath(config, 5));
      const fetches = calls.filter((c) => c.cmd[1] === 'fetch').map((c) => c.cmd);
      expect(fetches[1]).toEqual([
        'git', 'fetch', '--no-tags', 'origin', source.headCommit,
        '+refs/heads/main:refs/demo/5/base',
        '+refs/heads/main:refs/mirror/main',
      ]);
      const updateIdx = calls.findIndex((c) => c.cmd[1] === 'update-ref');
      expect(calls[updateIdx]!.cmd).toEqual(['git', 'update-ref', 'refs/demo/5/head', source.headCommit]);
      expect(updateIdx).toBeLessThan(calls.findIndex((c) => c.cmd[2] === 'add'));
    });

    test('fails with a clear message when the commit cannot be fetched either', async () => {
      const { run, calls } = fakeRun((cmd) =>
        cmd[1] === 'fetch' ? (cmd[4] === source.headCommit ? { exitCode: 128, stderr: 'fatal: not our ref' } : gone) : {},
      );
      const { io } = fakeIo({ dirs: [mirror] });
      await expect(createProductSource(config, run, io).checkout(product, 5, source)).rejects.toThrow(
        'PR 63200 branch Userstory/RF/Bank Code#1 is gone and commit abcdef12 cannot be fetched; run the item again without --resume',
      );
      expect(calls.filter((c) => c.cmd[1] === 'fetch')).toHaveLength(2);
      expect(calls.some((c) => c.cmd[1] === 'update-ref' || c.cmd[2] === 'add')).toBe(false);
    });

    test('another fetch failure is not retried by commit', async () => {
      const { run, calls } = fakeRun((cmd) => (cmd[1] === 'fetch' ? { exitCode: 128, stderr: 'fatal: Authentication failed' } : {}));
      const { io } = fakeIo({ dirs: [mirror] });
      await expect(createProductSource(config, run, io).checkout(product, 5, source)).rejects.toThrow(
        'git fetch failed: fatal: Authentication failed',
      );
      expect(calls.filter((c) => c.cmd[1] === 'fetch')).toHaveLength(1);
    });
  });

  test('a head commit that is no longer an ancestor fails', async () => {
    const { run, calls } = fakeRun((cmd) => (cmd[2] === '--is-ancestor' ? { exitCode: 1 } : {}));
    const { io } = fakeIo({ dirs: [mirror] });
    await expect(createProductSource(config, run, io).checkout(product, 1, source)).rejects.toThrow(
      'PR 63200 head abcdef12 is no longer on Userstory/RF/Bank Code#1; re-add the tag to use the new commit',
    );
    expect(calls.some((c) => c.cmd[2] === 'add')).toBe(false);
  });

  test('overlay is copied without overwriting; a missing folder fails', async () => {
    const overlayProduct = { ...product, worktreeOverlay: 'overlay' };
    const overlayDir = resolve('overlay');
    const worktree = workPath(config, 3);
    const { run } = fakeRun();
    const fs = fakeIo({
      dirs: [mirror, overlayDir],
      files: { [resolve(worktree, 'keep.json')]: 'tracked' },
      listing: { [overlayDir]: ['keep.json', 'sub/new.json'] },
    });
    await createProductSource(config, run, fs.io).checkout(overlayProduct, 3, source);
    expect(fs.copied).toEqual([[resolve(overlayDir, 'sub/new.json'), resolve(worktree, 'sub/new.json')]]);

    const missing = fakeIo({ dirs: [mirror] });
    await expect(createProductSource(config, run, missing.io).checkout(overlayProduct, 3, source)).rejects.toThrow(
      `worktree overlay not found: ${overlayDir}`,
    );
  });

  describe('the rulesets must be in the checkout after the overlay', () => {
    const rulesetProduct = {
      ...product,
      worktreeOverlay: 'overlay',
      rulesetSubPath: 'Banking Rulesets/.cli-ruleset.json',
      rulesetOverrides: { 'banking-demo': 'Banking Rulesets/Compiler.ruleset.json' },
    };
    const overlayDir = resolve('overlay');
    const worktree = workPath(config, 3);
    const tracked = { [resolve(worktree, 'Banking Rulesets/Compiler.ruleset.json')]: '{}' };

    test('a ruleset the overlay brings and a tracked override pass', async () => {
      const fs = fakeIo({
        dirs: [mirror, overlayDir],
        files: tracked,
        listing: { [overlayDir]: ['Banking Rulesets/.cli-ruleset.json'] },
      });
      await expect(createProductSource(config, fakeRun().run, fs.io).checkout(rulesetProduct, 3, source)).resolves.toBe(worktree);
    });

    test('an empty overlay mount fails at checkout, naming the missing ruleset', async () => {
      const fs = fakeIo({ dirs: [mirror, overlayDir], files: tracked, listing: { [overlayDir]: [] } });
      await expect(createProductSource(config, fakeRun().run, fs.io).checkout(rulesetProduct, 3, source)).rejects.toThrow(
        'ruleset not found in the checkout: Banking Rulesets/.cli-ruleset.json (is the worktree overlay mounted?)',
      );
    });

    test('a missing override target fails at checkout', async () => {
      const fs = fakeIo({ dirs: [mirror, overlayDir], listing: { [overlayDir]: ['Banking Rulesets/.cli-ruleset.json'] } });
      await expect(createProductSource(config, fakeRun().run, fs.io).checkout(rulesetProduct, 3, source)).rejects.toThrow(
        'ruleset not found in the checkout: Banking Rulesets/Compiler.ruleset.json (is the worktree overlay mounted?)',
      );
    });
  });

  test('changedFiles of a completed PR are the files its merge commit changed', async () => {
    const { run, calls } = fakeRun((cmd) => (cmd.includes('diff') ? { stdout: 'import/One.al\n' } : {}));
    const merged: PrSource = { ...source, sourceBranch: 'main', mergeCommit: 'merge99' };
    const { io } = fakeIo({ dirs: [mirror] });
    expect(await createProductSource(config, run, io).changedFiles(product, 9, merged)).toEqual(['import/One.al']);
    expect(calls.map((c) => c.cmd)).toEqual([['git', '-c', 'core.quotePath=false', 'diff', '--name-only', 'merge99^1', 'merge99']]);
  });

  test('changedFiles returns the diff lines without empty ones', async () => {
    const { run, calls } = fakeRun((cmd) => {
      if (cmd.includes('merge-base')) return { stdout: 'basesha\n' };
      if (cmd.includes('diff')) return { stdout: 'a/One.al\r\n\r\nb/Two ü.al\n' };
      return {};
    });
    const { io } = fakeIo({ dirs: [mirror] });
    const files = await createProductSource(config, run, io).changedFiles(product, 9, source);
    expect(files).toEqual(['a/One.al', 'b/Two ü.al']);
    expect(calls[0]!.cmd).toEqual(['git', 'merge-base', source.headCommit, 'refs/demo/9/base']);
    expect(calls[1]!.cmd).toEqual(['git', '-c', 'core.quotePath=false', 'diff', '--name-only', 'basesha', source.headCommit]);
  });

  test('restore resets hard, cleans ignored files too, then re-applies the overlay', async () => {
    const { run, calls } = fakeRun();
    const { io } = fakeIo({ dirs: [mirror] });
    await createProductSource(config, run, io).restore(product, 4, source);
    expect(calls.map((c) => c.cmd.slice(1))).toEqual([
      ['reset', '--hard', source.headCommit],
      ['clean', '-fdx'],
    ]);
    expect(calls[0]!.cwd).toBe(workPath(config, 4));
  });

  test('release does not throw when git fails and still removes the work folder', async () => {
    const { run } = fakeRun(() => ({ exitCode: 128, stderr: 'fatal' }));
    const fs = fakeIo({ dirs: [mirror, resolve('state', 'work', '6')] });
    await createProductSource(config, run, fs.io).release(product, 6);
    expect(fs.removed).toContain(resolve('state', 'work', '6'));
  });

  test('release removes the worktree and both refs', async () => {
    const { run, calls } = fakeRun();
    const { io } = fakeIo({ dirs: [mirror] });
    await createProductSource(config, run, io).release(product, 6);
    expect(calls.map((c) => c.cmd.slice(1))).toEqual([
      ['worktree', 'remove', '--force', '--force', workPath(config, 6)],
      ['update-ref', '-d', 'refs/demo/6/head'],
      ['update-ref', '-d', 'refs/demo/6/base'],
    ]);
  });

  test('sweep prunes and deletes work folders of items that are not running', async () => {
    const { run, calls } = fakeRun();
    const fs = fakeIo({
      dirs: [mirror, resolve('state', 'work'), resolve('state', 'work', '77'), resolve('state', 'work', '88')],
      files: { [resolve(mirror, 'last-gc')]: daysAgo(1) },
    });
    await createProductSource(config, run, fs.io, () => fixedNow).sweep([product], [88]);
    expect(calls.map((c) => c.cmd.slice(1))).toEqual([
      ['worktree', 'prune'],
      ['for-each-ref', '--format=%(refname)', 'refs/demo'],
    ]);
    expect(fs.removed).toEqual([resolve('state', 'work', '77')]);
  });

  test('checkout writes the owner marker before the fetch and the worktree; release removes it with the work folder', async () => {
    const marker = resolve('state', 'work', '5', 'owner.json');
    let markerAtFetch: string | undefined;
    let markerAtAdd: string | undefined;
    const fs = fakeIo({ dirs: [mirror] });
    const { run } = fakeRun((cmd) => {
      if (cmd[1] === 'fetch') markerAtFetch = fs.files.get(marker);
      if (cmd[1] === 'worktree' && cmd[2] === 'add') markerAtAdd = fs.files.get(marker);
      return {};
    });
    const src = createProductSource(config, run, fs.io, () => fixedNow);
    await src.checkout(product, 5, source);
    expect(JSON.parse(markerAtAdd!)).toEqual({ pid: process.pid, startedAt: fixedNow.toISOString() });
    expect(markerAtFetch).toBe(markerAtAdd);
    await src.release(product, 5);
    expect(fs.removed).toContain(resolve('state', 'work', '5'));
  });

  describe('sweep and the owner marker of another process', () => {
    const workDir = resolve('state', 'work', '77');
    const refs = 'refs/demo/77/head\nrefs/demo/77/base\n';

    async function sweepWith(marker: string | undefined, alive: (pid: number) => boolean) {
      const { run, calls } = fakeRun((cmd) => (cmd[1] === 'for-each-ref' ? { stdout: refs } : {}));
      const fs = fakeIo({
        dirs: [mirror, resolve('state', 'work'), workDir],
        files: marker === undefined ? {} : { [resolve(workDir, 'owner.json')]: marker },
      });
      const pids: number[] = [];
      const isAlive = (pid: number) => {
        pids.push(pid);
        return alive(pid);
      };
      await createProductSource(config, run, fs.io, () => fixedNow, { isAlive }).sweep([product], []);
      return {
        removed: fs.removed,
        deletedRefs: calls.filter((c) => c.cmd[1] === 'update-ref').map((c) => c.cmd[3]),
        gc: calls.some((c) => c.cmd[1] === 'gc'),
        pids,
      };
    }
    const owner = (hoursAgo: number) =>
      JSON.stringify({ pid: 4242, startedAt: new Date(fixedNow.getTime() - hoursAgo * 3_600_000).toISOString() });

    test('a live owner keeps the folder and the refs, and no gc runs', async () => {
      const r = await sweepWith(owner(1), () => true);
      expect(r.pids).toEqual([4242]);
      expect(r.removed).toEqual([]);
      expect(r.deletedRefs).toEqual([]);
      expect(r.gc).toBe(false);
    });

    test('a dead owner is swept', async () => {
      const r = await sweepWith(owner(1), () => false);
      expect(r.removed).toEqual([workDir]);
      expect(r.deletedRefs).toEqual(['refs/demo/77/head', 'refs/demo/77/base']);
      expect(r.gc).toBe(true);
    });

    test('a marker older than 24 hours is swept even when its pid is alive', async () => {
      const r = await sweepWith(owner(25), () => true);
      expect(r.removed).toEqual([workDir]);
      expect(r.deletedRefs).toEqual(['refs/demo/77/head', 'refs/demo/77/base']);
      expect(r.gc).toBe(true);
    });

    test('a marker with the pid of the sweeping process is swept: it is from a run before a restart', async () => {
      const marker = JSON.stringify({ pid: process.pid, startedAt: new Date(fixedNow.getTime() - 3_600_000).toISOString() });
      const r = await sweepWith(marker, () => true);
      expect(r.removed).toEqual([workDir]);
      expect(r.deletedRefs).toEqual(['refs/demo/77/head', 'refs/demo/77/base']);
      expect(r.gc).toBe(true);
    });

    test('a missing or unparsable marker is swept', async () => {
      for (const marker of [undefined, 'not json', '{"startedAt":"2026-11-30T11:00:00Z"}']) {
        const r = await sweepWith(marker, () => true);
        expect(r.removed).toEqual([workDir]);
        expect(r.deletedRefs).toEqual(['refs/demo/77/head', 'refs/demo/77/base']);
        expect(r.gc).toBe(true);
      }
    });
  });

  test('sweep runs gc when last-gc is 8 days old, not when 6', async () => {
    for (const [age, expected] of [[8, true], [6, false]] as const) {
      const { run, calls } = fakeRun();
      const fs = fakeIo({ dirs: [mirror], files: { [resolve(mirror, 'last-gc')]: daysAgo(age) } });
      await createProductSource(config, run, fs.io, () => fixedNow).sweep([product], []);
      expect(calls.some((c) => c.cmd[1] === 'gc')).toBe(expected);
      expect(fs.files.get(resolve(mirror, 'last-gc'))).toBe(expected ? fixedNow.toISOString() : daysAgo(age));
    }
  });

  test('sweep runs gc when last-gc is missing and skips products without a mirror', async () => {
    const { run, calls } = fakeRun();
    const fs = fakeIo();
    await createProductSource(config, run, fs.io, () => fixedNow).sweep([product], []);
    expect(calls).toHaveLength(0);
    const withMirror = fakeIo({ dirs: [mirror] });
    await createProductSource(config, run, withMirror.io, () => fixedNow).sweep([product], []);
    expect(calls.some((c) => c.cmd[1] === 'gc')).toBe(true);
  });

  test('sweep never throws', async () => {
    const { run } = fakeRun(() => ({ exitCode: 1, stderr: 'boom' }));
    const fs = fakeIo({ dirs: [mirror] });
    await createProductSource(config, run, fs.io, () => fixedNow).sweep([product], []);
  });

  test('concurrent checkouts on one mirror never overlap git calls', async () => {
    let active = 0;
    let maxActive = 0;
    const { run, calls } = fakeRun(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return {};
    });
    const { io } = fakeIo({ dirs: [mirror] });
    const src = createProductSource(config, run, io);
    await Promise.all([src.checkout(product, 1, source), src.checkout(product, 2, source)]);
    expect(maxActive).toBe(1);
    const firstAdd = calls.findIndex((c) => c.cmd[2] === 'add');
    const secondFetch = calls.findIndex((c) => c.cmd[1] === 'fetch' && c.cmd[5]?.includes('/2/'));
    expect(secondFetch).toBeGreaterThan(firstAdd);
  });
});
