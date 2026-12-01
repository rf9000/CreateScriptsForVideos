import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProductSource, mirrorPath } from '../../src/services/product-source.ts';
import { runProcess } from '../../src/services/process-runner.ts';
import { testConfig } from '../helpers/config.ts';
import { testProducts } from '../helpers/products.ts';

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runProcess(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    cwd,
  );
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

/** KiB the mirror's objects take on disk, loose and packed. */
async function objectKib(mirror: string): Promise<number> {
  const out = await git(mirror, 'count-objects', '-v');
  const value = (key: string) => Number(/^(\S+): (\d+)$/m.exec(out.split(/\r?\n/).find((l) => l.startsWith(`${key}:`)) ?? '')?.[2] ?? 0);
  return value('size') + value('size-pack');
}

describe('product source with real git', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'product-source-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('check out, list changes, restore and release a PR head; the next item fetches only new objects', async () => {
    const upstream = join(root, 'upstream');
    mkdirSync(upstream);
    await git(upstream, 'init', '--initial-branch=main');
    writeFileSync(join(upstream, 'README.md'), 'hello');
    // Incompressible data, and enough objects that git keeps the first fetch as a pack.
    writeFileSync(join(upstream, 'blob.bin'), randomBytes(400 * 1024));
    mkdirSync(join(upstream, 'many'));
    for (let i = 0; i < 150; i++) writeFileSync(join(upstream, 'many', `f${i}.txt`), `file ${i}`);
    await git(upstream, 'add', '-A');
    await git(upstream, 'commit', '-m', 'init');
    const config = testConfig({ stateDir: join(root, 'state') });
    const product = {
      ...testProducts().find((p) => p.adoRepository)!,
      worktreeOverlay: undefined,
      rulesetSubPath: undefined,
      rulesetOverrides: {},
    };
    await git(upstream, 'checkout', '-b', 'feature/new');
    mkdirSync(join(upstream, 'base-application'));
    writeFileSync(join(upstream, 'base-application', 'New.al'), 'codeunit 1 X {}');
    await git(upstream, 'add', '-A');
    await git(upstream, 'commit', '-m', 'add New.al');
    const headCommit = await git(upstream, 'rev-parse', 'HEAD');
    await git(upstream, 'checkout', 'main');

    const src = createProductSource(config, runProcess, undefined, undefined, { remoteUrl: () => upstream });
    const pr = { prId: 1, sourceBranch: 'feature/new', targetBranch: 'main', headCommit };
    const mirror = mirrorPath(config, product);

    const worktree = await src.checkout(product, 42, pr);
    expect(existsSync(join(worktree, 'base-application', 'New.al'))).toBe(true);
    expect(await git(mirror, 'branch', '--list')).toBe('');
    const firstKib = await objectKib(mirror);
    expect(firstKib).toBeGreaterThan(300);

    expect(await src.changedFiles(product, 42, pr)).toEqual(['base-application/New.al']);

    writeFileSync(join(worktree, 'stray.txt'), 'x');
    await src.restore(product, 42, pr);
    expect(existsSync(join(worktree, 'stray.txt'))).toBe(false);
    expect(existsSync(join(worktree, 'base-application', 'New.al'))).toBe(true);

    await src.release(product, 42);
    expect(existsSync(join(root, 'state', 'work', '42'))).toBe(false);
    expect(await git(mirror, 'for-each-ref', '--format=%(refname)')).toBe('refs/mirror/main');

    // main moves on and a second PR branches from it: the mirror must not receive the history again.
    writeFileSync(join(upstream, 'README.md'), 'hello again');
    await git(upstream, 'commit', '-am', 'main moves');
    await git(upstream, 'checkout', '-b', 'feature/second');
    writeFileSync(join(upstream, 'Second.al'), 'codeunit 2 Y {}');
    await git(upstream, 'add', '-A');
    await git(upstream, 'commit', '-m', 'add Second.al');
    const secondHead = await git(upstream, 'rev-parse', 'HEAD');
    await git(upstream, 'checkout', 'main');

    const second = { prId: 2, sourceBranch: 'feature/second', targetBranch: 'main', headCommit: secondHead };
    const secondTree = await src.checkout(product, 43, second);
    expect(existsSync(join(secondTree, 'Second.al'))).toBe(true);
    expect(await objectKib(mirror)).toBeLessThan(2 * firstKib);
    await src.release(product, 43);
  }, 60_000);
});
