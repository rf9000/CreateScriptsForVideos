import { describe, expect, test } from 'bun:test';
import { AzureDevOpsError } from '../../src/sdk/azure-devops-client.ts';
import { SourceError, selectSource } from '../../src/services/source-ref.ts';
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

describe('selectSource', () => {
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

  test.each(['completed', 'abandoned'])('%s PR is ignored silently', async (status) => {
    const { read } = reader([pr(63200, { status })]);
    const result = await selectSource(testConfig(), banking, [link(63200)], read);
    expect(result).toEqual({ notes: [] });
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
