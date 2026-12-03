import { beforeEach, describe, expect, test } from 'bun:test';
import { AzureDevOpsError } from '../../src/sdk/azure-devops-client.ts';
import { SourceError, mainSource, selectSource, sourceLabel } from '../../src/services/source-ref.ts';
import type { PullRequest, WorkItemRelation } from '../../src/types/index.ts';
import { testConfig } from '../helpers/config.ts';
import { testProducts } from '../helpers/products.ts';

const banking = testProducts().find((p) => p.adoRepository)!;

function link(id: number): WorkItemRelation {
  return { rel: 'ArtifactLink', url: `vstfs:///Git/PullRequestId/projectGuid%2FrepoGuid%2F${id}` };
}

function pr(id: number, overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    id,
    status: 'active',
    sourceRefName: 'refs/heads/Userstory/RF/BankCodeLookup',
    targetRefName: 'refs/heads/main',
    repositoryName: 'Continia Banking',
    headCommit: 'abc123',
    ...overrides,
  };
}

function reader(prs: PullRequest[]) {
  const calls: number[] = [];
  const read = async (_config: unknown, id: number) => {
    calls.push(id);
    const found = prs.find((p) => p.id === id);
    if (!found) throw new Error(`unexpected PR ${id}`);
    return found;
  };
  return { read, calls };
}

const headCalls: string[] = [];
const head = async (_config: unknown, repository: string, branch: string) => {
  headCalls.push(`${repository}:${branch}`);
  return 'mainhead1';
};

describe('selectSource', () => {
  beforeEach(() => void (headCalls.length = 0));

  test('no PR links gives main', async () => {
    const { read, calls } = reader([]);
    const result = await selectSource(testConfig(), banking, [{ rel: 'Hyperlink', url: 'http://x' }], read);
    expect(result).toEqual({ notes: [] });
    expect(calls).toEqual([]);
  });

  test('flag off gives main without reading PRs', async () => {
    const { read, calls } = reader([pr(63200)]);
    const result = await selectSource(testConfig({ prBranchDemos: false }), banking, [link(63200)], read);
    expect(result).toEqual({ notes: [] });
    expect(calls).toEqual([]);
  });

  test('product without adoRepository gives main', async () => {
    const { read, calls } = reader([pr(63200)]);
    const product = { ...banking, adoRepository: undefined };
    const result = await selectSource(testConfig(), product, [link(63200)], read);
    expect(result).toEqual({ notes: [] });
    expect(calls).toEqual([]);
  });

  test('one active PR to main is the source, without refs/heads prefix', async () => {
    const { read } = reader([pr(63200)]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read);
    expect(result).toEqual({
      source: {
        prId: 63200,
        sourceBranch: 'Userstory/RF/BankCodeLookup',
        targetBranch: 'main',
        headCommit: 'abc123',
      },
      notes: [],
    });
  });

  test('repository name is compared case-insensitively', async () => {
    const { read } = reader([pr(63200, { repositoryName: 'continia banking' })]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read);
    expect(result.source?.prId).toBe(63200);
  });

  test('an abandoned PR is ignored silently', async () => {
    const { read } = reader([pr(63200, { status: 'abandoned' })]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read, head);
    expect(result).toEqual({ notes: [] });
    expect(headCalls).toEqual([]);
  });

  test('a completed PR to main gives the newest commit on main', async () => {
    const { read } = reader([pr(63200, { status: 'completed', mergeCommit: 'merge99' })]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read, head);
    expect(result).toEqual({
      source: { prId: 63200, sourceBranch: 'main', targetBranch: 'main', headCommit: 'mainhead1', mergeCommit: 'merge99' },
      notes: [],
    });
    expect(headCalls).toEqual([`${banking.adoRepository}:main`]);
  });

  test('an active PR wins over a completed one', async () => {
    const { read } = reader([pr(63300, { status: 'completed', mergeCommit: 'merge99' }), pr(63200)]);
    const result = await selectSource(testConfig(), banking, [link(63200), link(63300)], read, head);
    expect(result.source).toEqual({ prId: 63200, sourceBranch: 'Userstory/RF/BankCodeLookup', targetBranch: 'main', headCommit: 'abc123' });
    expect(headCalls).toEqual([]);
  });

  test('with two completed PRs the newest names the source', async () => {
    const { read } = reader([pr(63104, { status: 'completed', mergeCommit: 'm1' }), pr(63200, { status: 'completed', mergeCommit: 'm2' })]);
    const result = await selectSource(testConfig(), banking, [link(63104), link(63200)], read, head);
    expect(result.source?.prId).toBe(63200);
    expect(result.source?.mergeCommit).toBe('m2');
  });

  test.each([
    ['to another branch', { targetRefName: 'refs/heads/release/28.1' }],
    ['in another repository', { repositoryName: 'Other Repo' }],
    ['without a merge commit', { mergeCommit: undefined }],
  ])('a completed PR %s is ignored silently', async (_name, over) => {
    const { read } = reader([pr(63200, { status: 'completed', mergeCommit: 'm1', ...over })]);
    expect(await selectSource(testConfig(), banking, [link(63200)], read, head)).toEqual({ notes: [] });
  });

  test('a main head that cannot be read fails the item', async () => {
    const { read } = reader([pr(63200, { status: 'completed', mergeCommit: 'm1' })]);
    const err = await selectSource(testConfig(), banking, [link(63200)], read, async () => { throw new Error('boom'); }).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe('could not read the newest commit on main for completed PR 63200: boom');
  });

  test('active PR targeting another branch is noted and not used', async () => {
    const { read } = reader([pr(63200, { targetRefName: 'refs/heads/release/28.1' })]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read);
    expect(result).toEqual({ notes: ['PR 63200 targets release/28.1 and was not used.'] });
  });

  test('active PR in another repository is ignored silently', async () => {
    const { read } = reader([pr(63200, { repositoryName: 'Other Repo' })]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read);
    expect(result).toEqual({ notes: [] });
  });

  test('with two usable PRs the newest wins and the other is noted', async () => {
    const { read } = reader([pr(63104), pr(63200)]);
    const result = await selectSource(testConfig(), banking, [link(63104), link(63200)], read);
    expect(result.source?.prId).toBe(63200);
    expect(result.notes).toEqual(['Other open PRs on this item were not used: 63104.']);
  });

  test.each([401, 403])('HTTP %d gives a scope hint', async (status) => {
    const read = async () => {
      throw new AzureDevOpsError('denied', status);
    };
    const err = await selectSource(testConfig(), banking, [link(63104)], read).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(
      `could not read PR 63104 (HTTP ${status}): AZURE_DEVOPS_PAT needs the Code (Read) scope`,
    );
  });

  test('other read errors are wrapped', async () => {
    const read = async () => {
      throw new Error('boom');
    };
    const err = await selectSource(testConfig(), banking, [link(63104)], read).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe('could not read PR 63104: boom');
  });
});

describe('mainSource', () => {
  const config = testConfig();
  test('is the newest commit on main, with no pull request', async () => {
    const s = await mainSource(config, banking, async () => 'abc123');
    expect(s).toEqual({ sourceBranch: 'main', targetBranch: 'main', headCommit: 'abc123' });
  });
  test('fails when pull request demos are off', async () => {
    await expect(mainSource({ ...config, prBranchDemos: false }, banking, async () => 'x'))
      .rejects.toThrow('the demo seam needs a build from source, and PR_BRANCH_DEMOS is false');
  });
  test('fails for a product without a repository', async () => {
    await expect(mainSource(config, { ...banking, adoRepository: undefined }, async () => 'x'))
      .rejects.toThrow('the demo seam needs a build from source, and product "banking" has no adoRepository');
  });
  test('fails when the head cannot be read', async () => {
    await expect(mainSource(config, banking, async () => { throw new Error('boom'); }))
      .rejects.toThrow('could not read the newest commit on main: boom');
  });
  test('sourceLabel', () => {
    expect(sourceLabel({ prId: 7, sourceBranch: 'b', targetBranch: 'main', headCommit: 'c' })).toBe('PR 7');
    expect(sourceLabel({ sourceBranch: 'main', targetBranch: 'main', headCommit: 'c' })).toBe('main');
  });
});
