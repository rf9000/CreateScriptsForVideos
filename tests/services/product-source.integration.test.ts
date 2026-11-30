import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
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

describe('product source with real git', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'product-source-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('check out, list changes, restore and release a PR head', async () => {
    const upstream = join(root, 'upstream');
    mkdirSync(upstream);
    await git(upstream, 'init', '--initial-branch=main');
    writeFileSync(join(upstream, 'README.md'), 'hello');
    await git(upstream, 'add', '-A');
    await git(upstream, 'commit', '-m', 'init');
    const config = testConfig({ stateDir: join(root, 'state') });
    const product = { ...testProducts().find((p) => p.adoRepository)!, worktreeOverlay: undefined };
    // The mirror exists before the PR branch does, so any local branch for it would be ours.
    mkdirSync(join(root, 'state', 'repos'), { recursive: true });
    await git(root, 'clone', '--bare', upstream, mirrorPath(config, product));
    await git(upstream, 'checkout', '-b', 'feature/new');
    mkdirSync(join(upstream, 'base-application'));
    writeFileSync(join(upstream, 'base-application', 'New.al'), 'codeunit 1 X {}');
    await git(upstream, 'add', '-A');
    await git(upstream, 'commit', '-m', 'add New.al');
    const headCommit = await git(upstream, 'rev-parse', 'HEAD');
    await git(upstream, 'checkout', 'main');

    const src = createProductSource(config, runProcess, undefined, undefined, { remoteUrl: () => upstream });
    const pr = { prId: 1, sourceBranch: 'feature/new', targetBranch: 'main', headCommit };

    const worktree = await src.checkout(product, 42, pr);
    expect(existsSync(join(worktree, 'base-application', 'New.al'))).toBe(true);
    expect(await git(mirrorPath(config, product), 'branch', '--list')).not.toContain('feature/new');

    expect(await src.changedFiles(product, 42, pr)).toEqual(['base-application/New.al']);

    writeFileSync(join(worktree, 'stray.txt'), 'x');
    await src.restore(product, 42, pr);
    expect(existsSync(join(worktree, 'stray.txt'))).toBe(false);
    expect(existsSync(join(worktree, 'base-application', 'New.al'))).toBe(true);

    await src.release(product, 42);
    expect(existsSync(join(root, 'state', 'work', '42'))).toBe(false);
    expect(await git(mirrorPath(config, product), 'for-each-ref', 'refs/demo')).toBe('');
  }, 60_000);
});
