import { describe, test, expect, mock } from 'bun:test';
import { testProducts } from '../helpers/products.ts';
import type { AppConfig, WorkItemResponse } from '../../src/types/index.ts';
import { runPollCycle, sleep } from '../../src/services/watcher.ts';
import type { DemoPortalSession } from '../../src/services/demoportal-auth.ts';
import type { WatcherDeps } from '../../src/services/watcher.ts';

function mockConfig(overrides: Partial<AppConfig> = {}): AppConfig {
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
    ...overrides,
  };
}

function mockWorkItem(overrides: Partial<WorkItemResponse> = {}): WorkItemResponse {
  return {
    id: 42,
    fields: {
      'System.Title': 'Test work item',
      'System.WorkItemType': 'Bug',
      'System.Description': 'A test work item.',
    },
    rev: 1,
    url: 'https://example.com/42',
    ...overrides,
  };
}

function makeDeps(overrides: Partial<WatcherDeps> = {}): WatcherDeps {
  return {
    fetchItems: mock(() => Promise.resolve([])),
    processItem: mock(() => Promise.resolve({ itemId: 0, processed: true })),
    pruneOutputs: mock(() => 0),
    sweepSources: mock(() => Promise.resolve()),
    ...overrides,
  };
}

describe('runPollCycle', () => {
  test('no items returns all zeros', async () => {
    const deps = makeDeps();

    const result = await runPollCycle(mockConfig(), deps);

    expect(result).toEqual({ processed: 0, errors: 0, costUsd: 0 });
    expect(deps.fetchItems).toHaveBeenCalledTimes(1);
    expect(deps.processItem).toHaveBeenCalledTimes(0);
  });

  test('processes each fetched (tagged) item', async () => {
    const items = [mockWorkItem({ id: 501 }), mockWorkItem({ id: 502 })];
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve(items)),
      processItem: mock((_cfg: AppConfig, item: WorkItemResponse) =>
        Promise.resolve({ itemId: item.id, processed: true }),
      ),
    });

    const result = await runPollCycle(mockConfig(), deps);

    expect(result).toEqual({ processed: 2, errors: 0, costUsd: 0 });
    expect(deps.processItem).toHaveBeenCalledTimes(2);
  });

  test('a processItem rejection is counted as an error, not fatal to the cycle', async () => {
    const items = [mockWorkItem({ id: 300 }), mockWorkItem({ id: 301 })];
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve(items)),
      processItem: mock((_cfg: AppConfig, item: WorkItemResponse) =>
        item.id === 300
          ? Promise.reject(new Error('boom'))
          : Promise.resolve({ itemId: item.id, processed: true }),
      ),
    });

    const result = await runPollCycle(mockConfig(), deps);

    // 301 still processed despite 300 throwing.
    expect(result).toEqual({ processed: 1, errors: 1, costUsd: 0 });
  });

  test('a failed (processed: false) result counts as an error', async () => {
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 400 })])),
      processItem: mock(() =>
        Promise.resolve({ itemId: 400, processed: false, error: 'AI failed' }),
      ),
    });

    const result = await runPollCycle(mockConfig(), deps);

    expect(result).toEqual({ processed: 0, errors: 1, costUsd: 0 });
  });

  test('sweeps left-over checkouts once per cycle, before any item, with none running', async () => {
    const order: string[] = [];
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 7 })])),
      processItem: mock(async () => { order.push('process'); return { itemId: 7, processed: true }; }),
      sweepSources: mock(async () => { order.push('sweep'); }),
    });
    const config = mockConfig();

    await runPollCycle(config, deps);

    expect(deps.sweepSources).toHaveBeenCalledTimes(1);
    expect(deps.sweepSources).toHaveBeenCalledWith(config, []);
    expect(order).toEqual(['sweep', 'process']);
  });

  test('a rejected sweep is logged and does not stop the cycle', async () => {
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 8 })])),
      processItem: mock(() => Promise.resolve({ itemId: 8, processed: true })),
      sweepSources: mock(() => Promise.reject(new Error('git exploded'))),
    });

    const result = await runPollCycle(mockConfig(), deps);

    expect(result).toEqual({ processed: 1, errors: 0, costUsd: 0 });
  });

  test('prunes outputs once per cycle when retention is enabled', async () => {
    const deps = makeDeps();

    await runPollCycle(mockConfig({ outputRetentionDays: 14 }), deps);

    expect(deps.pruneOutputs).toHaveBeenCalledTimes(1);
  });

  test('does not prune when retention is disabled (0)', async () => {
    const deps = makeDeps();

    await runPollCycle(mockConfig({ outputRetentionDays: 0 }), deps);

    expect(deps.pruneOutputs).toHaveBeenCalledTimes(0);
  });

  test('aggregates the USD cost across items', async () => {
    const items = [mockWorkItem({ id: 701 }), mockWorkItem({ id: 702 })];
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve(items)),
      processItem: mock((_cfg: AppConfig, item: WorkItemResponse) =>
        Promise.resolve({ itemId: item.id, processed: true, costUsd: 0.25 }),
      ),
    });

    const result = await runPollCycle(mockConfig(), deps);

    expect(result.costUsd).toBeCloseTo(0.5, 5);
  });

  test('processes items concurrently up to watchConcurrency', async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2, 3, 4].map((id) => mockWorkItem({ id }));
    const deps: WatcherDeps = {
      fetchItems: async () => items,
      processItem: async (_c, item) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return { itemId: item.id, processed: true, costUsd: 1 };
      },
      pruneOutputs: () => 0,
      sweepSources: async () => {},
    };
    const result = await runPollCycle(mockConfig({ watchConcurrency: 2 }), deps);
    expect(result.processed).toBe(4);
    expect(result.costUsd).toBe(4);
    expect(maxActive).toBe(2);
  });

  test('stays sequential at the default concurrency of 1', async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2].map((id) => mockWorkItem({ id }));
    const deps: WatcherDeps = {
      fetchItems: async () => items,
      processItem: async (_c, item) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return { itemId: item.id, processed: true };
      },
      pruneOutputs: () => 0,
      sweepSources: async () => {},
    };
    await runPollCycle(mockConfig({ watchConcurrency: 1 }), deps);
    expect(maxActive).toBe(1);
  });
});

/** A DemoPortal session whose `ensure` answers `usable`; counts the calls. */
function fakeSession(usable: boolean | Error) {
  const calls = { peek: 0, ensure: 0 };
  const session: DemoPortalSession = {
    status: () => ({ needed: usable !== true, reason: null, checkedAt: null, login: null }),
    peek: async () => { calls.peek++; },
    ensure: async () => {
      calls.ensure++;
      if (usable instanceof Error) throw usable;
      return usable;
    },
    startLogin: async () => session.status(),
  };
  return { session, calls };
}

describe('runPollCycle with a DemoPortal session', () => {
  test('holds every item while a sign-in is needed: none is processed, so no tag is removed', async () => {
    const { session, calls } = fakeSession(false);
    const deps = makeDeps({
      fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 1 }), mockWorkItem({ id: 2 })])),
      demoPortal: session,
    });

    const result = await runPollCycle(mockConfig(), deps);

    expect(deps.processItem).toHaveBeenCalledTimes(0);
    expect(result).toEqual({ processed: 0, errors: 0, costUsd: 0 });
    expect(calls.ensure).toBe(1);
  });

  test('processes the items when the session is usable', async () => {
    const { session } = fakeSession(true);
    const deps = makeDeps({ fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 1 })])), demoPortal: session });

    const result = await runPollCycle(mockConfig(), deps);

    expect(deps.processItem).toHaveBeenCalledTimes(1);
    expect(result.processed).toBe(1);
  });

  test('a sign-in check that throws does not hold work back', async () => {
    const { session } = fakeSession(new Error('continia not found'));
    const deps = makeDeps({ fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 1 })])), demoPortal: session });

    await runPollCycle(mockConfig(), deps);

    expect(deps.processItem).toHaveBeenCalledTimes(1);
  });

  test('with nothing to do it only reads the cached session, so the dashboard shows a needed sign-in early', async () => {
    const { session, calls } = fakeSession(false);

    await runPollCycle(mockConfig(), makeDeps({ demoPortal: session }));

    expect(calls).toEqual({ peek: 1, ensure: 0 });
  });

  test('still prunes old outputs while items wait for a sign-in', async () => {
    const { session } = fakeSession(false);
    const deps = makeDeps({ fetchItems: mock(() => Promise.resolve([mockWorkItem({ id: 1 })])), demoPortal: session });

    await runPollCycle(mockConfig({ outputRetentionDays: 14 }), deps);

    expect(deps.pruneOutputs).toHaveBeenCalledTimes(1);
  });
});

describe('sleep', () => {
  test('ends early when woken (a sign-in completed)', async () => {
    const wake = { pending: false };
    const started = Date.now();
    setTimeout(() => { wake.pending = true; }, 100);
    await sleep(60_000, { aborted: false }, wake);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
