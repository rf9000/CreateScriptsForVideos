import { describe, test, expect, afterEach, mock } from 'bun:test';
import { testProducts } from '../helpers/products.ts';
import type { AppConfig } from '../../src/types/index.ts';
import {
  AzureDevOpsError,
  adoFetch,
  adoFetchWithRetry,
  queryWorkItems,
  queryTaggedWorkItems,
  areaPathClause,
  itemMode,
  videoLanguages,
  getWorkItem,
  getWorkItemsBatch,
  getWorkItemComments,
  addWorkItemComment,
  removeTagFromWorkItem,
  uploadAttachment,
  linkAttachment,
  pullRequestIds,
  getBranchHead,
  getPullRequest,
} from '../../src/sdk/azure-devops-client.ts';

const originalFetch = globalThis.fetch;
let mockFn: ReturnType<typeof mock>;

function mockConfig(): AppConfig {
  return {
    org: 'my-org',
    orgUrl: 'https://dev.azure.com/my-org',
    project: 'my-project',
    pat: 'test-pat-token',
    pollIntervalMinutes: 5,
    dryRun: false,
    areaPath: '',
    createScriptTag: 'create script',
    createVideoTag: 'create video',
    videoLanguageTagPrefix: 'video ',
    openaiApiKey: '',
    videoLocale: 'en-US',
    videoHeaded: false,
    products: testProducts(),
    continiaApiToken: '',
    continiaAuthMethod: 'api-token',
    anthropicApiKey: '',
    workspaceOutputDir: './output',
    pteOutputDir: './output',
    lspPluginPath: '',
    outputRetentionDays: 14,
    costLogPath: '.state/cost-ledger.jsonl',
    jobsPath: '.state/jobs.json',
    stateDir: '.state',
    prBranchDemos: true,
    branchDeployTimeoutMinutes: 45,
    watchConcurrency: 1,
    continiaCliPath: 'continia',
    envProfileId: 'profile-1',
    envLocalization: 'base',
    envReadyTimeoutMinutes: 15,
    stages: {
      generate: { model: 'claude-sonnet-4-6', maxTurns: 150, timeoutMinutes: 60 },
      validate: { model: 'claude-sonnet-4-6', maxTurns: 60, timeoutMinutes: 30 },
      deploy: { model: 'claude-sonnet-4-6', maxTurns: 80, timeoutMinutes: 45 },
      recording: { model: 'claude-sonnet-4-6', maxTurns: 60, timeoutMinutes: 30 },
      localize: { model: 'claude-sonnet-4-6', maxTurns: 60, timeoutMinutes: 30 },
    },
  };
}

function setMockFetch(body: unknown, status = 200, statusText = 'OK') {
  mockFn = mock(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        statusText,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
  globalThis.fetch = mockFn as unknown as typeof fetch;
}

function setSequentialMockFetch(
  ...responses: Array<{ body: unknown; status?: number }>
) {
  let callIndex = 0;
  mockFn = mock(() => {
    const r = responses[callIndex] ?? responses[responses.length - 1]!;
    callIndex++;
    return Promise.resolve(
      new Response(JSON.stringify(r.body), {
        status: r.status ?? 200,
        statusText: r.status && r.status >= 400 ? 'Error' : 'OK',
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  globalThis.fetch = mockFn as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('adoFetch', () => {
  test('builds the correct URL and auth header', async () => {
    setMockFetch({ hello: 'world' });
    const config = mockConfig();

    const result = await adoFetch<{ hello: string }>(config, 'some/path');

    expect(result).toEqual({ hello: 'world' });
    expect(mockFn).toHaveBeenCalledTimes(1);

    const call = mockFn.mock.calls[0]!;
    const url = call[0] as string;
    const init = call[1] as RequestInit;

    expect(url).toBe(
      'https://dev.azure.com/my-org/my-project/_apis/some/path',
    );

    const headers = init.headers as Record<string, string>;
    const expectedAuth =
      'Basic ' + Buffer.from(':test-pat-token').toString('base64');
    expect(headers['Authorization']).toBe(expectedAuth);
    expect(headers['Content-Type']).toBe('application/json');
  });

  test('throws AzureDevOpsError on non-ok response', async () => {
    setMockFetch({ message: 'Not Found' }, 404, 'Not Found');
    const config = mockConfig();

    try {
      await adoFetch(config, 'missing/resource');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AzureDevOpsError);
      const adoErr = err as AzureDevOpsError;
      expect(adoErr.statusCode).toBe(404);
      expect(adoErr.name).toBe('AzureDevOpsError');
    }
  });
});

describe('adoFetchWithRetry', () => {
  test('retries on 500 and eventually succeeds', async () => {
    setSequentialMockFetch(
      { body: { error: 'Internal Server Error' }, status: 500 },
      { body: { ok: true }, status: 200 },
    );
    const config = mockConfig();

    const result = await adoFetchWithRetry<{ ok: boolean }>(
      config,
      'test/path',
      undefined,
      [0, 0, 0],
    );

    expect(result).toEqual({ ok: true });
    expect(mockFn).toHaveBeenCalledTimes(2);
  });

  test('does not retry on 404', async () => {
    setSequentialMockFetch(
      { body: { error: 'Not Found' }, status: 404 },
      { body: { ok: true }, status: 200 },
    );
    const config = mockConfig();

    try {
      await adoFetchWithRetry(config, 'test/path', undefined, [0, 0, 0]);
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AzureDevOpsError);
      expect((err as AzureDevOpsError).statusCode).toBe(404);
    }

    expect(mockFn).toHaveBeenCalledTimes(1);
  });

  test('throws after exhausting retries on 500', async () => {
    setSequentialMockFetch(
      { body: { error: 'fail' }, status: 500 },
      { body: { error: 'fail' }, status: 500 },
      { body: { error: 'fail' }, status: 500 },
      { body: { error: 'fail' }, status: 500 },
    );
    const config = mockConfig();

    try {
      await adoFetchWithRetry(config, 'test/path', undefined, [0, 0, 0]);
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AzureDevOpsError);
      expect((err as AzureDevOpsError).statusCode).toBe(500);
    }

    expect(mockFn).toHaveBeenCalledTimes(4);
  });
});

describe('retry policy', () => {
  test('adoFetch exposes Retry-After as retryAfterMs', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response('slow down', {
          status: 429,
          headers: { 'Retry-After': '7' },
        }),
      ),
    ) as unknown as typeof fetch;
    try {
      await adoFetch(mockConfig(), 'wit/anything?api-version=7.0');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AzureDevOpsError);
      expect((err as AzureDevOpsError).statusCode).toBe(429);
      expect((err as AzureDevOpsError).retryAfterMs).toBe(7000);
    }
  });

  test('adoFetchWithRetry retries 429 and succeeds', async () => {
    setSequentialMockFetch(
      { body: 'throttled', status: 429 },
      { body: { ok: true } },
    );
    const result = await adoFetchWithRetry<{ ok: boolean }>(
      mockConfig(), 'wit/x?api-version=7.0', undefined, [1],
    );
    expect(result.ok).toBe(true);
    expect(mockFn.mock.calls.length).toBe(2);
  });

  test('non-idempotent calls do NOT retry 5xx', async () => {
    setSequentialMockFetch({ body: 'boom', status: 503 }, { body: { ok: true } });
    await expect(
      adoFetchWithRetry(mockConfig(), 'wit/x?api-version=7.0', { method: 'POST' }, [1], false),
    ).rejects.toThrow('503');
    expect(mockFn.mock.calls.length).toBe(1);
  });

  test('non-idempotent calls still retry 429', async () => {
    setSequentialMockFetch({ body: 'throttled', status: 429 }, { body: { ok: true } });
    const result = await adoFetchWithRetry<{ ok: boolean }>(
      mockConfig(), 'wit/x?api-version=7.0', { method: 'POST' }, [1], false,
    );
    expect(result.ok).toBe(true);
    expect(mockFn.mock.calls.length).toBe(2);
  });

  test('non-idempotent calls do not retry network errors', async () => {
    let calls = 0;
    globalThis.fetch = mock(() => {
      calls++;
      return Promise.reject(new Error('socket hang up'));
    }) as unknown as typeof fetch;
    await expect(
      adoFetchWithRetry(mockConfig(), 'wit/x?api-version=7.0', { method: 'POST' }, [1], false),
    ).rejects.toThrow('socket hang up');
    expect(calls).toBe(1);
  });
});

describe('queryWorkItems', () => {
  test('posts WIQL query and returns work item IDs', async () => {
    setMockFetch({
      workItems: [
        { id: 1, url: 'https://example.com/1' },
        { id: 2, url: 'https://example.com/2' },
      ],
    });
    const config = mockConfig();

    const result = await queryWorkItems(config, "SELECT [System.Id] FROM workitems WHERE [System.State] = 'New'");

    expect(result).toEqual([1, 2]);
    const call = mockFn.mock.calls[0]!;
    const url = call[0] as string;
    const init = call[1] as RequestInit;
    expect(url).toContain('wit/wiql?api-version=7.0');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string) as { query: string };
    expect(body.query).toBe("SELECT [System.Id] FROM workitems WHERE [System.State] = 'New'");
  });

  test('returns empty array when no work items match', async () => {
    setMockFetch({ workItems: [] });
    const config = mockConfig();

    const result = await queryWorkItems(config, "SELECT [System.Id] FROM workitems WHERE 1=0");
    expect(result).toEqual([]);
  });
});

describe('getWorkItem', () => {
  test('builds correct URL and returns work item directly', async () => {
    const workItem = {
      id: 100,
      fields: { 'System.Title': 'Some work item' },
      rev: 3,
      url: 'https://example.com/100',
    };
    setMockFetch(workItem);
    const config = mockConfig();

    const result = await getWorkItem(config, 100);

    expect(result).toEqual(workItem);
    const url = mockFn.mock.calls[0]![0] as string;
    expect(url).toContain('wit/workitems/100');
    expect(url).toContain('$expand=all');
    expect(url).toContain('api-version=7.0');
  });
});

describe('getWorkItemsBatch', () => {
  test('fetches multiple work items and returns them', async () => {
    const items = [
      { id: 1, fields: { 'System.Title': 'Item 1' }, rev: 1, url: 'https://example.com/1' },
      { id: 2, fields: { 'System.Title': 'Item 2' }, rev: 1, url: 'https://example.com/2' },
    ];
    setMockFetch({ value: items });
    const config = mockConfig();

    const result = await getWorkItemsBatch(config, [1, 2]);

    expect(result).toEqual(items);
    const url = mockFn.mock.calls[0]![0] as string;
    expect(url).toContain('wit/workitems?ids=1,2');
    expect(url).toContain('$expand=all');
    expect(url).toContain('api-version=7.0');
  });

  test('returns empty array for empty input', async () => {
    const config = mockConfig();
    const result = await getWorkItemsBatch(config, []);
    expect(result).toEqual([]);
  });
});

describe('areaPathClause', () => {
  test('joins the area paths with OR, in parentheses', () => {
    expect(areaPathClause(['A\\B', 'C'])).toBe("([System.AreaPath] UNDER 'A\\B' OR [System.AreaPath] UNDER 'C')");
  });
  test('doubles a single quote', () => {
    expect(areaPathClause(["O'Brien\\X"])).toContain("'O''Brien\\X'");
  });
  test('no area paths: empty', () => {
    expect(areaPathClause([])).toBe('');
  });
});

describe('queryTaggedWorkItems', () => {
  const wiqlOf = () => (JSON.parse((mockFn.mock.calls[0]![1] as RequestInit).body as string) as { query: string }).query;

  test("searches under every product's area path", async () => {
    setSequentialMockFetch({ body: { workItems: [] } });
    const [banking] = testProducts();
    const products = [banking!, { ...banking!, key: 'dc', areaPaths: ['Continia Software\\Document Capture', "It's\\DC"] }];
    await queryTaggedWorkItems({ ...mockConfig(), products });
    expect(wiqlOf()).toContain(
      " AND ([System.AreaPath] UNDER 'Continia Software\\Continia Banking'" +
        " OR [System.AreaPath] UNDER 'Continia Software\\Document Capture'" +
        " OR [System.AreaPath] UNDER 'It''s\\DC')",
    );
  });

  test('keeps the configured area path as an extra filter next to the product paths', async () => {
    setSequentialMockFetch({ body: { workItems: [] } });
    await queryTaggedWorkItems({ ...mockConfig(), areaPath: 'Continia Software\\Continia Banking\\Team A' });
    expect(wiqlOf()).toContain(" AND [System.AreaPath] UNDER 'Continia Software\\Continia Banking\\Team A'");
    expect(wiqlOf()).toContain(" AND ([System.AreaPath] UNDER 'Continia Software\\Continia Banking')");
  });

  test('no products: no product area clause', async () => {
    setSequentialMockFetch({ body: { workItems: [] } });
    await queryTaggedWorkItems({ ...mockConfig(), products: [] });
    expect(wiqlOf()).not.toContain('System.AreaPath');
  });

  test('fetches the area path of each item', async () => {
    setSequentialMockFetch(
      { body: { workItems: [{ id: 7, url: 'u7' }] } },
      { body: { value: [{ id: 7, rev: 1, url: 'u7', fields: { 'System.Tags': 'create script' } }] } },
    );
    await queryTaggedWorkItems(mockConfig());
    expect(String(mockFn.mock.calls[1]![0])).toContain('System.AreaPath');
  });

  test('returns full items for exact tag matches using exactly two requests', async () => {
    setSequentialMockFetch(
      { body: { workItems: [{ id: 1, url: 'u1' }, { id: 2, url: 'u2' }] } },
      {
        body: {
          value: [
            {
              id: 1, rev: 3, url: 'u1',
              fields: {
                'System.Tags': 'create script; other',
                'System.Title': 'Item one',
                'System.Description': '<p>desc</p>',
                'System.WorkItemType': 'Product Backlog Item',
              },
            },
            {
              id: 2, rev: 1, url: 'u2',
              fields: { 'System.Tags': 'create scripts', 'System.Title': 'Item two' },
            },
          ],
        },
      },
    );
    const items = await queryTaggedWorkItems(mockConfig());
    expect(items.map((i) => i.id)).toEqual([1]);
    expect(items[0]!.fields['System.Title']).toBe('Item one');
    expect(mockFn.mock.calls.length).toBe(2);
    const batchUrl = String(mockFn.mock.calls[1]![0]);
    expect(batchUrl).toContain('System.Title');
    expect(batchUrl).not.toContain('$expand');
  });

  test('returns empty without a batch call when WIQL finds nothing', async () => {
    setMockFetch({ workItems: [] });
    const items = await queryTaggedWorkItems(mockConfig());
    expect(items).toEqual([]);
    expect(mockFn.mock.calls.length).toBe(1);
  });

  test('narrows via WIQL (no TeamProject clause) using a CONTAINS clause', async () => {
    setSequentialMockFetch(
      { body: { workItems: [{ id: 7, url: 'u7' }, { id: 8, url: 'u8' }] } },
      {
        body: {
          value: [
            { id: 7, rev: 1, url: 'u7', fields: { 'System.Tags': 'create script; other' } },
            { id: 8, rev: 1, url: 'u8', fields: { 'System.Tags': 'create scripts' } }, // substring-only
          ],
        },
      },
    );
    const config = mockConfig();

    const result = await queryTaggedWorkItems(config);

    // #8 is dropped: CONTAINS matched the substring, but exact match rejects it.
    expect(result.map((i) => i.id)).toEqual([7]);
    const wiqlInit = mockFn.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(wiqlInit.body as string) as { query: string };
    expect(body.query).not.toContain('System.TeamProject');
    expect(body.query).toContain("[System.Tags] CONTAINS 'create script'");
  });

  test('adds an AreaPath UNDER clause when areaPath is set', async () => {
    setSequentialMockFetch(
      { body: { workItems: [{ id: 7, url: 'u7' }] } },
      { body: { value: [{ id: 7, rev: 1, url: 'u7', fields: { 'System.Tags': 'create script' } }] } },
    );
    const config = { ...mockConfig(), areaPath: 'Continia Software\\Continia Banking' };

    await queryTaggedWorkItems(config);

    const body = JSON.parse(
      (mockFn.mock.calls[0]![1] as RequestInit).body as string,
    ) as { query: string };
    expect(body.query).toContain(
      "[System.AreaPath] UNDER 'Continia Software\\Continia Banking'",
    );
  });

  test('escapes single quotes in WIQL values', async () => {
    setSequentialMockFetch({ body: { workItems: [] } });
    await queryTaggedWorkItems({ ...mockConfig(), createScriptTag: "it's", areaPath: "O'Brien" });
    const body = JSON.parse((mockFn.mock.calls[0]![1] as RequestInit).body as string) as { query: string };
    expect(body.query).toContain("CONTAINS 'it''s'");
    expect(body.query).toContain("UNDER 'O''Brien'");
  });

  test('queries both tags and keeps items with either exact tag', async () => {
    setSequentialMockFetch(
      { body: { workItems: [{ id: 1, url: 'u1' }, { id: 2, url: 'u2' }, { id: 3, url: 'u3' }] } },
      {
        body: {
          value: [
            { id: 1, rev: 1, url: 'u1', fields: { 'System.Tags': 'create script' } },
            { id: 2, rev: 1, url: 'u2', fields: { 'System.Tags': 'foo; create video' } },
            { id: 3, rev: 1, url: 'u3', fields: { 'System.Tags': 'create videos' } },
          ],
        },
      },
    );
    const items = await queryTaggedWorkItems(mockConfig());
    expect(items.map((i) => i.id)).toEqual([1, 2]);
    const body = JSON.parse((mockFn.mock.calls[0]![1] as RequestInit).body as string) as { query: string };
    expect(body.query).toContain("([System.Tags] CONTAINS 'create script' OR [System.Tags] CONTAINS 'create video')");
  });

  test('itemMode: video wins when both tags are present', () => {
    const item = (tags: string) => ({ id: 1, rev: 1, url: 'u', fields: { 'System.Tags': tags } });
    expect(itemMode(mockConfig(), item('create script'))).toBe('script');
    expect(itemMode(mockConfig(), item('Create Video'))).toBe('video');
    expect(itemMode(mockConfig(), item('create script; create video'))).toBe('video');
    expect(itemMode(mockConfig(), item('other'))).toBeUndefined();
  });

  test('uploadAttachment sends binary content unchanged', async () => {
    setMockFetch({ id: 'att-9', url: 'https://att/att-9' });
    const bytes = new Uint8Array([0, 1, 2, 255]);
    const ref = await uploadAttachment(mockConfig(), 'demo.mp4', bytes);
    expect(ref.url).toBe('https://att/att-9');
    const init = mockFn.mock.calls[0]![1] as RequestInit;
    expect(init.body).toBe(bytes);
    expect(String(mockFn.mock.calls[0]![0])).toContain('fileName=demo.mp4');
  });

  test('adds no extra AreaPath clause when areaPath is empty: only the product paths', async () => {
    setSequentialMockFetch(
      { body: { workItems: [{ id: 7, url: 'u7' }] } },
      { body: { value: [{ id: 7, rev: 1, url: 'u7', fields: { 'System.Tags': 'create script' } }] } },
    );

    await queryTaggedWorkItems(mockConfig());

    const body = JSON.parse(
      (mockFn.mock.calls[0]![1] as RequestInit).body as string,
    ) as { query: string };
    expect(body.query.split('[System.AreaPath]').length - 1).toBe(mockConfig().products.flatMap((p) => p.areaPaths).length);
  });

  test('chunks batch fetches at 200 ids', async () => {
    const candidateIds = Array.from({ length: 250 }, (_, i) => i + 1);
    const firstChunk = candidateIds.slice(0, 200);
    const secondChunk = candidateIds.slice(200);
    setSequentialMockFetch(
      { body: { workItems: candidateIds.map((id) => ({ id, url: `u${id}` })) } },
      {
        body: {
          value: firstChunk.map((id) => ({
            id, rev: 1, url: `u${id}`, fields: { 'System.Tags': 'create script' },
          })),
        },
      },
      {
        body: {
          value: secondChunk.map((id) => ({
            id, rev: 1, url: `u${id}`, fields: { 'System.Tags': 'create script' },
          })),
        },
      },
    );

    const result = await queryTaggedWorkItems(mockConfig());

    expect(result.length).toBe(250);
    expect(mockFn.mock.calls.length).toBe(3); // WIQL + 2 batch chunks
    const firstBatchUrl = String(mockFn.mock.calls[1]![0]);
    const secondBatchUrl = String(mockFn.mock.calls[2]![0]);
    expect(firstBatchUrl).toContain(`ids=${firstChunk.join(',')}`);
    expect(secondBatchUrl).toContain(`ids=${secondChunk.join(',')}`);
  });
});

describe('removeTagFromWorkItem', () => {
  test('removes the tag (case-insensitive) via a replace patch', async () => {
    setSequentialMockFetch(
      { body: { id: 42, fields: { 'System.Tags': 'Create Script; demo; other' }, rev: 1, url: 'u' } },
      { body: { id: 42, fields: {}, rev: 2, url: 'u' } },
    );

    await removeTagFromWorkItem(mockConfig(), 42, 'create script');

    const patchInit = mockFn.mock.calls[1]![1] as RequestInit;
    expect(patchInit.method).toBe('PATCH');
    const ops = JSON.parse(patchInit.body as string) as Array<{
      op: string;
      path: string;
      value: string;
    }>;
    expect(ops[1]!.op).toBe('replace');
    expect(ops[1]!.path).toBe('/fields/System.Tags');
    expect(ops[1]!.value).toBe('demo; other');
  });

  test('guards the tags rewrite with a rev test op', async () => {
    setSequentialMockFetch(
      { body: { id: 1, rev: 7, url: 'u', fields: { 'System.Tags': 'create script; keep' } } },
      { body: { id: 1, rev: 8, url: 'u', fields: {} } },
    );
    await removeTagFromWorkItem(mockConfig(), 1, 'create script');
    const patchInit = mockFn.mock.calls[1]![1] as RequestInit;
    const ops = JSON.parse(String(patchInit.body)) as Array<Record<string, unknown>>;
    expect(ops[0]).toEqual({ op: 'test', path: '/rev', value: 7 });
    expect(ops[1]).toEqual({ op: 'replace', path: '/fields/System.Tags', value: 'keep' });
    const getUrl = String(mockFn.mock.calls[0]![0]);
    expect(getUrl).toContain('fields=System.Tags');
    expect(getUrl).not.toContain('$expand');
  });

  test('re-reads and retries once when the rev test fails', async () => {
    setSequentialMockFetch(
      { body: { id: 1, rev: 7, url: 'u', fields: { 'System.Tags': 'create script' } } },
      { body: 'rev mismatch', status: 409 },
      { body: { id: 1, rev: 9, url: 'u', fields: { 'System.Tags': 'create script; new-tag' } } },
      { body: { id: 1, rev: 10, url: 'u', fields: {} } },
    );
    await removeTagFromWorkItem(mockConfig(), 1, 'create script');
    expect(mockFn.mock.calls.length).toBe(4);
    const secondPatch = JSON.parse(
      String((mockFn.mock.calls[3]![1] as RequestInit).body),
    ) as Array<Record<string, unknown>>;
    expect(secondPatch[0]).toEqual({ op: 'test', path: '/rev', value: 9 });
    expect(secondPatch[1]!['value']).toBe('new-tag');
  });
});

describe('getWorkItemComments', () => {
  test('returns comment texts and uses the comments endpoint', async () => {
    setMockFetch({
      totalCount: 2,
      count: 2,
      comments: [
        { id: 1, text: 'first comment' },
        { id: 2, text: 'second comment' },
      ],
    });
    const config = mockConfig();

    const result = await getWorkItemComments(config, 100);

    expect(result).toEqual(['first comment', 'second comment']);
    const url = mockFn.mock.calls[0]![0] as string;
    expect(url).toContain('wit/workItems/100/comments');
    expect(url).toContain('order=asc');
  });

  test('returns empty array when there are no comments', async () => {
    setMockFetch({ totalCount: 0, count: 0, comments: [] });
    const result = await getWorkItemComments(mockConfig(), 100);
    expect(result).toEqual([]);
  });
});

describe('addWorkItemComment', () => {
  test('POSTs the comment text to the comments endpoint', async () => {
    setMockFetch({ id: 5, text: 'hello' });
    const config = mockConfig();

    await addWorkItemComment(config, 100, 'hello');

    const call = mockFn.mock.calls[0]!;
    const url = call[0] as string;
    const init = call[1] as RequestInit;
    expect(url).toContain('wit/workItems/100/comments');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string) as { text: string };
    expect(body.text).toBe('hello');
  });
});

describe('uploadAttachment', () => {
  test('POSTs raw content to the attachments endpoint and returns id+url', async () => {
    setMockFetch({ id: 'abc-123', url: 'https://dev.azure.com/att/abc-123' });
    const config = mockConfig();

    const result = await uploadAttachment(config, 'script.md', '# Recording Script');

    expect(result).toEqual({ id: 'abc-123', url: 'https://dev.azure.com/att/abc-123' });
    const call = mockFn.mock.calls[0]!;
    const url = call[0] as string;
    const init = call[1] as RequestInit;
    expect(url).toContain('wit/attachments?fileName=script.md');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('# Recording Script');
  });
});

describe('linkAttachment', () => {
  test('PATCHes an AttachedFile relation with a comment', async () => {
    setMockFetch({ id: 100, fields: {}, rev: 5, url: 'u' });
    const config = mockConfig();

    await linkAttachment(config, 100, 'https://dev.azure.com/att/abc-123', 'Recording script');

    const call = mockFn.mock.calls[0]!;
    const init = call[1] as RequestInit;
    expect(init.method).toBe('PATCH');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json-patch+json');
    const body = JSON.parse(init.body as string) as Array<{
      op: string;
      path: string;
      value: { rel: string; url: string; attributes: { comment: string } };
    }>;
    expect(body[0]!.op).toBe('add');
    expect(body[0]!.path).toBe('/relations/-');
    expect(body[0]!.value.rel).toBe('AttachedFile');
    expect(body[0]!.value.url).toBe('https://dev.azure.com/att/abc-123');
    expect(body[0]!.value.attributes.comment).toBe('Recording script');
  });
});

describe('error handling', () => {
  test('404 throws AzureDevOpsError with statusCode', async () => {
    setMockFetch({ message: 'Resource not found' }, 404, 'Not Found');
    const config = mockConfig();

    try {
      await queryWorkItems(config, 'invalid');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AzureDevOpsError);
      const adoErr = err as AzureDevOpsError;
      expect(adoErr.statusCode).toBe(404);
      expect(adoErr.name).toBe('AzureDevOpsError');
      expect(adoErr.message).toContain('404');
    }
  });
});

describe('pullRequestIds', () => {
  const link = (url: string, rel = 'ArtifactLink') => ({ rel, url });
  const pr = 'vstfs:///Git/PullRequestId/fe625cb4-1b5a-47d3-ac70-74d6ff992324%2Fa838fce3-3b9c-4c78-beec-cb4cf5983144%2F';

  test('extracts the id from a stored pull request link', () => {
    expect(pullRequestIds([link(`${pr}63104`)])).toEqual([63104]);
  });

  test('accepts lower-case %2f separators', () => {
    expect(pullRequestIds([link(`${pr.replace(/%2F/g, '%2f')}63104`)])).toEqual([63104]);
  });

  test('ignores branch links and other relation types', () => {
    expect(
      pullRequestIds([
        link('vstfs:///Git/Ref/fe625cb4-1b5a-47d3-ac70-74d6ff992324%2Fa838fce3-3b9c-4c78-beec-cb4cf5983144%2FGBmain'),
        link('https://dev.azure.com/org/_apis/wit/workItems/5', 'System.LinkTypes.Hierarchy-Forward'),
        link(`${pr}7`, 'Hyperlink'),
      ]),
    ).toEqual([]);
  });

  test('undefined gives an empty list', () => {
    expect(pullRequestIds(undefined)).toEqual([]);
  });

  test('de-duplicates and sorts ascending', () => {
    expect(pullRequestIds([link(`${pr}90`), link(`${pr}12`), link(`${pr}90`)])).toEqual([12, 90]);
  });
});

describe('getPullRequest', () => {
  const body = {
    pullRequestId: 63104,
    status: 'active',
    sourceRefName: 'refs/heads/feature/x',
    targetRefName: 'refs/heads/main',
    repository: { name: 'continia-banking' },
    lastMergeSourceCommit: { commitId: 'abc123' },
  };

  test('maps the six fields and uses an organisation-level URL', async () => {
    setMockFetch(body);
    const pull = await getPullRequest(mockConfig(), 63104);
    expect(pull).toEqual({
      id: 63104,
      status: 'active',
      sourceRefName: 'refs/heads/feature/x',
      targetRefName: 'refs/heads/main',
      repositoryName: 'continia-banking',
      headCommit: 'abc123',
    });
    expect(mockFn.mock.calls[0]![0]).toBe(
      'https://dev.azure.com/my-org/_apis/git/pullrequests/63104?api-version=7.0',
    );
  });

  test('a completed pull request carries its merge commit', async () => {
    setMockFetch({ ...body, status: 'completed', lastMergeCommit: { commitId: 'merge99' } });
    expect((await getPullRequest(mockConfig(), 63104)).mergeCommit).toBe('merge99');
  });

  test('an active pull request has no merge commit: its lastMergeCommit is only a preview', async () => {
    setMockFetch({ ...body, lastMergeCommit: { commitId: 'preview1' } });
    expect((await getPullRequest(mockConfig(), 63104)).mergeCommit).toBeUndefined();
  });

  test('a pull request without a head commit says so', async () => {
    const { lastMergeSourceCommit: _, ...noHead } = body;
    setMockFetch(noHead);
    await expect(getPullRequest(mockConfig(), 63104)).rejects.toThrow('pull request 63104 has no head commit yet');
  });

  test('a 401 rejects with status 401', async () => {
    setMockFetch({ message: 'nope' }, 401, 'Unauthorized');
    try {
      await getPullRequest(mockConfig(), 1);
      throw new Error('should have thrown');
    } catch (err) {
      expect((err as { status?: number }).status).toBe(401);
    }
  });
});

describe('getBranchHead', () => {
  test('reads the commit of the branch, not of a branch that only starts with its name', async () => {
    setMockFetch({ value: [{ name: 'refs/heads/main-old', objectId: 'old1' }, { name: 'refs/heads/main', objectId: 'head1' }] });
    expect(await getBranchHead(mockConfig(), 'Continia Banking', 'main')).toBe('head1');
    expect(String(mockFn.mock.calls[0]![0])).toEndWith('/_apis/git/repositories/Continia%20Banking/refs?filter=heads/main&api-version=7.0');
  });

  test('a branch that is not there says so', async () => {
    setMockFetch({ value: [] });
    await expect(getBranchHead(mockConfig(), 'Continia Banking', 'main')).rejects.toThrow('branch main not found in Continia Banking');
  });
});

describe('videoLanguages', () => {
  const item = (tags: string) => ({ id: 1, rev: 1, url: 'u', fields: { 'System.Tags': tags } });

  test('one tag per further language, the prefix then a language tag', () => {
    expect(videoLanguages(mockConfig(), item('create video; video da-DK'))).toEqual(['da-DK']);
    expect(videoLanguages(mockConfig(), item('Video DA-dk; create video; video de-DE; video da-DK'))).toEqual(['da-DK', 'de-DE']);
  });

  test('no language tag, the language recordings are written in, and other tags give none', () => {
    expect(videoLanguages(mockConfig(), item('create video'))).toEqual([]);
    expect(videoLanguages(mockConfig(), item('create video; video en-US'))).toEqual([]);
    expect(videoLanguages(mockConfig(), item('video; video later; videos da-DK; video danish'))).toEqual([]);
    expect(videoLanguages(mockConfig(), { id: 1, rev: 1, url: 'u', fields: {} })).toEqual([]);
  });

  test('the prefix is configurable', () => {
    expect(videoLanguages({ ...mockConfig(), videoLanguageTagPrefix: 'video-' }, item('create-video; video-da-DK'))).toEqual(['da-DK']);
  });
});
