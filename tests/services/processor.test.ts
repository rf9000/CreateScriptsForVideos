import { describe, test, expect, mock } from 'bun:test';
import { testProducts } from '../helpers/products.ts';
import type { AppConfig, WorkItemResponse, ScriptResult, WorkItemUpdate } from '../../src/types/index.ts';
import { processItem, isBotComment, BOT_COMMENT_MARKER } from '../../src/services/processor.ts';
import type { ProcessorDeps } from '../../src/services/processor.ts';
import { SourceError } from '../../src/services/source-ref.ts';
import type { PrSource } from '../../src/services/source-ref.ts';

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
      'System.Title': 'Demo merge rules',
      'System.WorkItemType': 'Product Backlog Item',
      'System.Description': 'Show how to create a merge rule.',
      'System.AreaPath': 'Continia Software\\Continia Banking',
    },
    rev: 1,
    url: 'https://example.com/42',
    ...overrides,
  };
}

const successResult: ScriptResult = {
  status: 'success',
  feature: 'Merge Rules',
  scriptPath: '/work/output/42/script.md',
  ptePath: '/work/pte/42',
  env: {
    id: 'env-1',
    name: 'Demo Env',
    url: 'https://env.example.com',
    username: 'admin',
    password: 'p@ssw0rd',
  },
  costUsd: 0.5,
};

function makeDeps(overrides: Partial<ProcessorDeps> = {}): ProcessorDeps {
  return {
    fetchComments: mock(async () => ['Use DK localization']),
    runPipeline: mock(async () => successResult),
    readScript: mock(() => '# Recording Script\n\nStep 1...'),
    uploadAttachment: mock(async () => ({ id: 'att-1', url: 'https://att/att-1' })),
    linkAttachment: mock(async () => ({}) as WorkItemResponse),
    addComment: mock(async () => {}),
    removeTag: mock(async () => {}),
    report: mock(() => {}),
    readVideo: mock(() => new Uint8Array([1, 2])),
    fileSize: mock(() => 1000),
    recordRun: mock(() => {}),
    fetchUpdates: mock(async () => []),
    trackJob: mock(() => {}),
    repoExists: mock(() => true),
    fetchItem: mock(async () => mockWorkItem({ relations: [] })),
    fetchFiles: mock(async (_config: unknown, _id: number, _relations: unknown, dir: string) => ({ dir, names: [] as string[], notes: [] as string[] })),
    selectSource: mock(async () => ({ notes: [] })),
    ...overrides,
  };
}

describe('processItem — success', () => {
  test('passes fetched comments into the orchestrator context', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    const call = (deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]!;
    const context = call[1] as { comments: string[]; itemTitle: string };
    expect(context.comments).toEqual(['Use DK localization']);
    expect(context.itemTitle).toBe('Demo merge rules');
  });

  test('uploads the script file content as an attachment', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    expect(deps.readScript).toHaveBeenCalledWith('/work/output/42/script.md');
    const upload = (deps.uploadAttachment as ReturnType<typeof mock>).mock.calls[0]!;
    expect(upload[2]).toBe('# Recording Script\n\nStep 1...');
  });

  test('links the uploaded attachment to the work item', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    const link = (deps.linkAttachment as ReturnType<typeof mock>).mock.calls[0]!;
    expect(link[1]).toBe(42);
    expect(link[2]).toBe('https://att/att-1');
  });

  test('posts a comment with the env URL, username, password, and mentions the attachment', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    const comment = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(comment).toContain('https://env.example.com');
    expect(comment).toContain('admin');
    expect(comment).toContain('p@ssw0rd');
    expect(comment.toLowerCase()).toContain('attach');
  });

  test('formats the comment as HTML (ADO renders HTML, not Markdown)', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    const comment = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(comment).toContain('<strong>Merge Rules</strong>');
    expect(comment).toContain('<li><strong>Environment:</strong>');
    expect(comment).toContain('<a href="https://env.example.com">');
    expect(comment).toContain('<code>recording-script-42.md</code>');
    expect(comment).not.toContain('**'); // no leftover Markdown
  });

  test('renders gaps as an escaped HTML list', async () => {
    const deps = makeDeps({
      runPipeline: mock(
        async (): Promise<ScriptResult> => ({
          ...successResult,
          gaps: ['Filter <Bank> not shown', 'Disable/Enable & flow omitted'],
        }),
      ),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);

    const comment = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(comment).toContain('<strong>Gaps to be aware of:</strong>');
    expect(comment).toContain('<li>Filter &lt;Bank&gt; not shown</li>');
    expect(comment).toContain('<li>Disable/Enable &amp; flow omitted</li>');
  });

  test('returns processed: true and propagates the USD cost', async () => {
    const result = await processItem(mockConfig(), mockWorkItem(), makeDeps());
    expect(result.processed).toBe(true);
    expect(result.itemId).toBe(42);
    expect(result.costUsd).toBe(0.5);
  });

  test('removes the create-script tag once handled', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    const call = (deps.removeTag as ReturnType<typeof mock>).mock.calls[0]!;
    expect(call[1]).toBe(42);
    expect(call[2]).toBe('create script');
  });

  test('still reports success if tag removal fails (best-effort)', async () => {
    const deps = makeDeps({
      removeTag: mock(async () => {
        throw new Error('tag PATCH failed');
      }),
    });
    const result = await processItem(mockConfig(), mockWorkItem(), deps);
    expect(result.processed).toBe(true);
  });
});

describe('processItem — failure', () => {
  const failDeps = () =>
    makeDeps({
      runPipeline: mock(
        async (): Promise<ScriptResult> => ({
          status: 'failed',
          errorMessage: 'environment would not start',
        }),
      ),
    });

  test('posts a comment with the error message', async () => {
    const deps = failDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    const comment = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(comment).toContain('environment would not start');
  });

  test('does not upload or link an attachment', async () => {
    const deps = failDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    expect(deps.uploadAttachment).not.toHaveBeenCalled();
    expect(deps.linkAttachment).not.toHaveBeenCalled();
  });

  test('returns processed: false with the error', async () => {
    const result = await processItem(mockConfig(), mockWorkItem(), failDeps());
    expect(result.processed).toBe(false);
    expect(result.error).toContain('environment would not start');
  });

  test('removes the tag on failure too, and the comment says to re-tag', async () => {
    const deps = failDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);

    expect(deps.removeTag).toHaveBeenCalledTimes(1);
    const comment = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(comment.toLowerCase()).toContain('re-add the tag');
  });
});

describe('processItem — dry run', () => {
  test('performs no ADO writes', async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig({ dryRun: true }), mockWorkItem(), deps);

    expect(deps.uploadAttachment).not.toHaveBeenCalled();
    expect(deps.linkAttachment).not.toHaveBeenCalled();
    expect(deps.addComment).not.toHaveBeenCalled();
    expect(deps.removeTag).not.toHaveBeenCalled();
    expect(result.processed).toBe(true);
    expect(result.costUsd).toBe(0.5);
  });

  test('prints the generated script and env details to the terminal', async () => {
    const deps = makeDeps();
    await processItem(mockConfig({ dryRun: true }), mockWorkItem(), deps);

    const reported = (deps.report as ReturnType<typeof mock>).mock.calls
      .map((c) => c[0] as string)
      .join('\n');
    expect(reported).toContain('# Recording Script');
    expect(reported).toContain('https://env.example.com');
    expect(reported).toContain('admin');
  });
});

describe('processItem — brief hygiene', () => {
  test('filters bot comments and strips HTML from the rest', async () => {
    const deps = makeDeps({
      fetchComments: mock(async () => [
        '<p>Use <b>DK</b> localization</p>',
        `<p>Recording environment ready for <strong>Merge Rules</strong>.</p><p><code>${BOT_COMMENT_MARKER}</code></p>`,
        '<p>Script generation failed for this work item:</p><blockquote>boom</blockquote>',
      ]),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);

    const call = (deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]!;
    const context = call[1] as { comments: string[] };
    expect(context.comments).toEqual(['Use DK localization']);
  });

  test('human comments after the last bot post become feedback; earlier ones stay context', async () => {
    const deps = makeDeps({
      fetchComments: mock(async () => [
        '<p>Use DK localization</p>',
        `<p>Recording environment ready for X</p><code>${BOT_COMMENT_MARKER}</code>`,
        '<p>Too short, show the merge step</p>',
        `<p>Recording environment ready for X</p><code>${BOT_COMMENT_MARKER}</code>`,
        '<p>Seed <b>3</b> bank accounts</p>',
        '<p>And use EUR</p>',
      ]),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);

    const call = (deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]!;
    const context = call[1] as { comments: string[]; feedback?: string[] };
    expect(context.comments).toEqual(['Use DK localization', 'Too short, show the merge step']);
    expect(context.feedback).toEqual(['Seed 3 bank accounts', 'And use EUR']);
  });

  test('without an earlier bot post every comment is context, not feedback', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);
    const call = (deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]!;
    const context = call[1] as { comments: string[]; feedback?: string[] };
    expect(context.comments).toEqual(['Use DK localization']);
    expect(context.feedback).toBeUndefined();
  });

  test('success comment tells the user how to ask for changes', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);
    const commentCall = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]!;
    expect(String(commentCall[2])).toContain('re-add the tag');
  });

  test('strips HTML from the description', async () => {
    const deps = makeDeps();
    const item = mockWorkItem({
      fields: {
        'System.Title': 'Demo merge rules',
        'System.WorkItemType': 'Product Backlog Item',
        'System.Description': '<div>Show how to create<br>a merge rule.</div>',
        'System.AreaPath': 'Continia Software\\Continia Banking',
      },
    });
    await processItem(mockConfig(), item, deps);

    const call = (deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]!;
    const context = call[1] as { itemDescription: string };
    expect(context.itemDescription).toBe('Show how to create\na merge rule.');
  });

  test('bot comments carry the marker so future runs filter them', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);
    const commentCall = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]!;
    expect(String(commentCall[2])).toContain(BOT_COMMENT_MARKER);
  });

  test('failure comments carry the marker too', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({ status: 'failed', errorMessage: 'boom' }) as ScriptResult),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);
    const commentCall = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]!;
    expect(String(commentCall[2])).toContain(BOT_COMMENT_MARKER);
  });
});

describe('failure comment env reporting', () => {
  test('failure comment includes provisioned env details when present', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({
        status: 'failed',
        errorMessage: 'compile failed',
        env: {
          id: 'env-9', name: 'Leaked Env', url: 'https://leak.example.com',
          username: 'admin', password: 'pw',
        },
      }) as ScriptResult),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('still running');
    expect(html).toContain('https://leak.example.com');
    expect(html).toContain('env-9');
  });

  test('env comment lists assumptions when present', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({
        ...successResult,
        assumptions: ['Assumed DK localization'],
      }) as ScriptResult),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('Assumptions');
    expect(html).toContain('Assumed DK localization');
  });
});

describe('isBotComment', () => {
  test('matches marker and legacy phrases, not user text', () => {
    expect(isBotComment(`anything ${BOT_COMMENT_MARKER} anything`)).toBe(true);
    expect(isBotComment('Recording environment ready for X')).toBe(true);
    expect(isBotComment('Script generation failed for this work item: y')).toBe(true);
    expect(isBotComment('Please use DK localization')).toBe(false);
  });
});

describe('processItem — failures around the pipeline', () => {
  test('keeps the tag and posts nothing when the pipeline never started', async () => {
    const deps = makeDeps({
      fetchComments: mock(async () => {
        throw new Error('ADO 503');
      }),
    });
    const result = await processItem(mockConfig(), mockWorkItem(), deps);
    expect(result.processed).toBe(false);
    expect(result.error).toContain('ADO 503');
    expect(deps.runPipeline).not.toHaveBeenCalled();
    expect(deps.addComment).not.toHaveBeenCalled();
    expect(deps.removeTag).not.toHaveBeenCalled();
  });

  test('reports the env when the attachment upload fails after a successful run', async () => {
    const deps = makeDeps({
      uploadAttachment: mock(async () => {
        throw new Error('upload 500');
      }),
    });
    const result = await processItem(mockConfig(), mockWorkItem(), deps);
    expect(result.processed).toBe(false);
    expect(result.costUsd).toBe(0.5);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('upload 500');
    expect(html).toContain('https://env.example.com');
    expect(html).toContain('p@ssw0rd');
    expect(deps.removeTag).toHaveBeenCalled();
  });

  test('passes pipeline options through', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps, { resume: true });
    const call = (deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]!;
    expect(call[2]).toMatchObject({ resume: true });
  });
});

describe('processItem — video items', () => {
  const videoItem = () =>
    mockWorkItem({ fields: { ...mockWorkItem().fields, 'System.Tags': 'create video' } });

  test('runs the pipeline in video mode and attaches the mp4', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({ ...successResult, video: { ok: true, path: '/out/42/demo.mp4' } })),
    });
    await processItem(mockConfig(), videoItem(), deps);
    expect((deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]![2]).toMatchObject({ mode: 'video' });
    const uploads = (deps.uploadAttachment as ReturnType<typeof mock>).mock.calls.map((c) => c[1]);
    expect(uploads).toEqual(['recording-script-42.md', 'demo-video-42.mp4']);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('demo-video-42.mp4');
    expect(deps.removeTag).toHaveBeenCalledWith(expect.anything(), 42, 'create video');
  });

  test('the notes of the recording agent follow the video line in the comment', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({
        ...successResult,
        video: { ok: true, path: '/out/42/demo.mp4', notes: ['Part 4 <wizard> is not in the video.', 'Part 5 is left out.'] },
      })),
    });
    await processItem(mockConfig(), videoItem(), deps);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain(
      '<p>Notes on the video:</p><ul><li>Part 4 &lt;wizard&gt; is not in the video.</li><li>Part 5 is left out.</li></ul>',
    );
    expect(html.indexOf('demo-video-42.mp4')).toBeLessThan(html.indexOf('Notes on the video:'));
  });

  test('a video without notes adds no notes list', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({ ...successResult, video: { ok: true, path: '/out/42/demo.mp4' } })),
    });
    await processItem(mockConfig(), videoItem(), deps);
    expect(String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2])).not.toContain('Notes on the video');
  });

  test('a failed video is explained in the comment; script still attached', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({ ...successResult, video: { ok: false, error: 'recording failed at step 4: dialog' } })),
    });
    const result = await processItem(mockConfig(), videoItem(), deps);
    expect(result.processed).toBe(true);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('No video was attached');
    expect(html).toContain('recording failed at step 4: dialog');
  });

  test('an mp4 over 130 MB is not uploaded', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({ ...successResult, video: { ok: true, path: '/out/42/demo.mp4' } })),
      fileSize: mock(() => 140 * 1024 * 1024),
    });
    await processItem(mockConfig(), videoItem(), deps);
    expect((deps.uploadAttachment as ReturnType<typeof mock>).mock.calls).toHaveLength(1);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('too large to attach');
    expect(html).toContain('/out/42/demo.mp4');
  });

  test('an item with both tags has both removed', async () => {
    const deps = makeDeps();
    const item = mockWorkItem({ fields: { ...mockWorkItem().fields, 'System.Tags': 'create script; create video' } });
    await processItem(mockConfig(), item, deps);
    const removed = (deps.removeTag as ReturnType<typeof mock>).mock.calls.map((c) => c[2]);
    expect(removed.sort()).toEqual(['create script', 'create video']);
  });
});

describe('processItem — review fixes', () => {
  test('a failed removal of one tag still removes the other', async () => {
    const deps = makeDeps({
      removeTag: mock(async (_c: unknown, _id: number, tag: string) => {
        if (tag === 'create script') throw new Error('409');
      }),
    });
    const item = mockWorkItem({ fields: { ...mockWorkItem().fields, 'System.Tags': 'create script; create video' } });
    await processItem(mockConfig(), item, deps);
    const removed = (deps.removeTag as ReturnType<typeof mock>).mock.calls.map((c) => c[2]);
    expect(removed.sort()).toEqual(['create script', 'create video']);
  });

  test('a failed video upload is reported in the env comment, not as a failed run', async () => {
    const deps = makeDeps({
      runPipeline: mock(async () => ({ ...successResult, video: { ok: true, path: '/out/42/demo.mp4' } })),
      uploadAttachment: mock(async (_c: unknown, name: string) => {
        if (name.endsWith('.mp4')) throw new Error('413 Request Entity Too Large');
        return { id: 'att-1', url: 'https://att/att-1' };
      }),
    });
    const item = mockWorkItem({ fields: { ...mockWorkItem().fields, 'System.Tags': 'create video' } });
    const result = await processItem(mockConfig(), item, deps);
    expect(result.processed).toBe(true);
    const html = String((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]);
    expect(html).toContain('Recording environment ready');
    expect(html).toContain('could not be attached');
    expect(html).toContain('413 Request Entity Too Large');
  });
});

describe('processItem — run ledger', () => {
  const recorded = (deps: ProcessorDeps) =>
    (deps.recordRun as ReturnType<typeof mock>).mock.calls.map((c) => c[1] as Record<string, unknown>);

  test('records a completed run with its cost, mode and title', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem(), deps);
    const [run] = recorded(deps);
    expect(run).toMatchObject({ workItemId: 42, title: 'Demo merge rules', outcome: 'completed', mode: 'script', runCostUsd: 0.5 });
    expect(run!.error).toBeUndefined();
  });

  test('records a failed run with a one-line reason and the full error', async () => {
    const deps = makeDeps({
      runPipeline: mock(async (): Promise<ScriptResult> => ({
        status: 'failed', errorMessage: 'deploy failed\nAL0132: line 1\nAL0118: line 2', costUsd: 1.25,
      })),
    });
    await processItem(mockConfig(), mockWorkItem(), deps);
    const [run] = recorded(deps);
    expect(run).toMatchObject({ outcome: 'failed', runCostUsd: 1.25, reason: 'deploy failed' });
    expect(run!.error).toBe('deploy failed\nAL0132: line 1\nAL0118: line 2');
  });

  test('records who tagged the item, from the update history', async () => {
    const fetchUpdates = mock(async (_config: AppConfig, _id: number): Promise<WorkItemUpdate[]> => [
      { revisedBy: { uniqueName: 'Ann@X.com' }, fields: { 'System.Tags': { newValue: 'create video' } } },
    ]);
    const deps = makeDeps({ fetchUpdates });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(recorded(deps)[0]).toMatchObject({ triggeredBy: 'ann@x.com' });
    expect(fetchUpdates.mock.calls[0]![1]).toBe(42);
  });

  test('records unknown when the history lookup fails, without failing the run', async () => {
    const deps = makeDeps({ fetchUpdates: mock(async () => { throw new Error('ADO 503'); }) });
    const result = await processItem(mockConfig(), mockWorkItem(), deps);
    expect(result.processed).toBe(true);
    expect(recorded(deps)[0]).toMatchObject({ triggeredBy: 'unknown' });
  });

  test('does not look up history when no run is recorded', async () => {
    const deps = makeDeps({ fetchComments: mock(async () => { throw new Error('ADO 503'); }) });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(deps.fetchUpdates).not.toHaveBeenCalled();
  });

  test('records a failure after the run, e.g. a failed upload', async () => {
    const deps = makeDeps({ uploadAttachment: mock(async () => { throw new Error('upload 500'); }) });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(recorded(deps)[0]).toMatchObject({ outcome: 'failed', runCostUsd: 0.5 });
    expect(String(recorded(deps)[0]!.error)).toContain('upload 500');
  });

  test('records nothing when the pipeline never started', async () => {
    const deps = makeDeps({ fetchComments: mock(async () => { throw new Error('ADO 503'); }) });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(deps.recordRun).not.toHaveBeenCalled();
  });

  test('records nothing on a dry run', async () => {
    const deps = makeDeps();
    await processItem(mockConfig({ dryRun: true }), mockWorkItem(), deps);
    expect(deps.recordRun).not.toHaveBeenCalled();
  });

  test('a failed ledger write does not change the outcome', async () => {
    const deps = makeDeps({ recordRun: mock(() => { throw new Error('disk full'); }) });
    const result = await processItem(mockConfig(), mockWorkItem(), deps);
    expect(result.processed).toBe(true);
  });

  test('a completed video item without its video gives the reason', async () => {
    const deps = makeDeps({
      runPipeline: mock(async (): Promise<ScriptResult> => ({ ...successResult, video: { ok: false, error: 'replay timed out' } })),
    });
    await processItem(mockConfig(), mockWorkItem(), deps, { mode: 'video' });
    expect(recorded(deps)[0]).toMatchObject({ outcome: 'completed', mode: 'video', reason: 'video not attached: replay timed out' });
  });
});

describe('processItem — dashboard stages', () => {
  const phases = (deps: ProcessorDeps) =>
    (deps.trackJob as ReturnType<typeof mock>).mock.calls.map((c) => c[2] as string | null);

  test('passes pipeline stages on, then deliver, then takes the item off', async () => {
    const deps = makeDeps({
      runPipeline: mock(async (_c: AppConfig, _ctx: unknown, options: { onStage?: (s: string) => void }) => {
        options.onStage?.('generate');
        options.onStage?.('deploy');
        return successResult;
      }) as unknown as ProcessorDeps['runPipeline'],
    });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(phases(deps)).toEqual(['generate', 'deploy', 'deliver', null]);
    expect((deps.trackJob as ReturnType<typeof mock>).mock.calls[0]![1]).toEqual({ itemId: 42, title: 'Demo merge rules', mode: 'script', product: 'banking' });
  });

  test('takes a failed item off too', async () => {
    const deps = makeDeps({ runPipeline: mock(async (): Promise<ScriptResult> => ({ status: 'failed', errorMessage: 'x' })) });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(phases(deps)).toEqual([null]);
  });

  test('dry runs show nothing', async () => {
    const deps = makeDeps();
    await processItem(mockConfig({ dryRun: true }), mockWorkItem(), deps);
    expect(deps.trackJob).not.toHaveBeenCalled();
  });
});

describe('processItem — product selection', () => {
  const calls = (fn: unknown) => (fn as ReturnType<typeof mock>).mock.calls;
  const itemAt = (areaPath: string | undefined) =>
    mockWorkItem({
      fields: {
        'System.Title': 'Demo merge rules',
        'System.Tags': 'create script',
        ...(areaPath === undefined ? {} : { 'System.AreaPath': areaPath }),
      },
    });

  test('passes the selected product to the pipeline, the ledger and the job', async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig(), itemAt('Continia Software\\Continia Banking\\Reconciliation'), deps);
    expect(result.processed).toBe(true);
    expect((calls(deps.runPipeline)[0]![1] as { productKey?: string }).productKey).toBe('banking');
    expect((calls(deps.recordRun)[0]![1] as { product?: string }).product).toBe('banking');
    expect((calls(deps.trackJob)[0]![1] as { product?: string }).product).toBe('banking');
  });

  test("an item under no product's area path fails as an attempt", async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig(), itemAt('Continia Software\\Somewhere Else'), deps);
    expect(result.processed).toBe(false);
    expect(deps.runPipeline).not.toHaveBeenCalled();
    expect(deps.fetchComments).not.toHaveBeenCalled();
    expect(deps.addComment).toHaveBeenCalledTimes(1);
    const comment = String(calls(deps.addComment)[0]![2]);
    expect(comment).toContain('Continia Software\\Somewhere Else');
    expect(comment).toContain('Continia Software\\Continia Banking');
    expect(deps.removeTag).toHaveBeenCalledWith(expect.anything(), 42, 'create script');
    expect(deps.recordRun).toHaveBeenCalledTimes(1);
    const run = calls(deps.recordRun)[0]![1] as { outcome: string; runCostUsd: number; product?: string };
    expect(run).toMatchObject({ outcome: 'failed', runCostUsd: 0 });
    expect(run.product).toBeUndefined();
  });

  test('an item without an area path fails the same way', async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig(), itemAt(undefined), deps);
    expect(result.processed).toBe(false);
    expect(result.error).toContain('no area path');
    expect(deps.runPipeline).not.toHaveBeenCalled();
    expect(deps.removeTag).toHaveBeenCalledTimes(1);
  });

  test('an item whose product repo is missing fails as an attempt', async () => {
    const deps = makeDeps({ repoExists: mock(() => false) });
    const result = await processItem(mockConfig(), itemAt('Continia Software\\Continia Banking'), deps);
    expect(result.processed).toBe(false);
    expect(deps.runPipeline).not.toHaveBeenCalled();
    const comment = String(calls(deps.addComment)[0]![2]);
    expect(comment).toContain('continia-banking');
    expect(comment).toContain('not available on the server');
    expect(deps.removeTag).toHaveBeenCalledTimes(1);
    expect((calls(deps.recordRun)[0]![1] as { product?: string }).product).toBe('banking');
  });

  test('a failed comment on a no-match item still removes the tag', async () => {
    const deps = makeDeps({ addComment: mock(async () => { throw new Error('ADO down'); }) });
    const result = await processItem(mockConfig(), itemAt('Elsewhere'), deps);
    expect(result.processed).toBe(false);
    expect(deps.removeTag).toHaveBeenCalledTimes(1);
  });

  test('options.productKey overrides the area path', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), itemAt(undefined), deps, { productKey: 'banking' });
    expect((calls(deps.runPipeline)[0]![1] as { productKey?: string }).productKey).toBe('banking');
  });

  test('an unknown options.productKey fails without removing the tag', async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig(), itemAt('Continia Software\\Continia Banking'), deps, { productKey: 'nope' });
    expect(result.processed).toBe(false);
    expect(result.error).toMatch(/unknown product "nope"/);
    expect(deps.runPipeline).not.toHaveBeenCalled();
    expect(deps.removeTag).not.toHaveBeenCalled();
    expect(deps.addComment).not.toHaveBeenCalled();
    expect(deps.recordRun).not.toHaveBeenCalled();
  });

  test('dry run with no match posts nothing', async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig({ dryRun: true }), itemAt('Elsewhere'), deps);
    expect(result.processed).toBe(false);
    expect(deps.addComment).not.toHaveBeenCalled();
    expect(deps.removeTag).not.toHaveBeenCalled();
    expect(deps.recordRun).not.toHaveBeenCalled();
    expect(deps.runPipeline).not.toHaveBeenCalled();
  });
});

describe('processItem — pull request source', () => {
  const calls = (fn: unknown) => (fn as ReturnType<typeof mock>).mock.calls;
  const pr: PrSource = {
    prId: 63104,
    sourceBranch: 'Userstory/RF/BankCodeLookup',
    targetBranch: 'main',
    headCommit: '1a2b3c4d5e6f7a8b',
  };
  const relations = [{ rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/x%2Fy%2F63104', attributes: { name: 'Pull Request' } }];
  const note = 'Other open PRs on this item were not used: 63000.';
  const prDeps = (overrides: Partial<ProcessorDeps> = {}) =>
    makeDeps({
      selectSource: mock(async () => ({ source: pr, notes: [note] })),
      runPipeline: mock(async (): Promise<ScriptResult> => ({ ...successResult, source: pr })),
      ...overrides,
    });

  test('an item without relations is fetched once and its relations are used', async () => {
    const fetched = mockWorkItem({ relations });
    const deps = makeDeps({ fetchItem: mock(async () => fetched) });
    await processItem(mockConfig(), mockWorkItem(), deps);
    expect(deps.fetchItem).toHaveBeenCalledTimes(1);
    expect(calls(deps.fetchItem)[0]![1]).toBe(42);
    expect(calls(deps.selectSource)[0]![2]).toBe(relations);
  });

  test('relations are not fetched when PR_BRANCH_DEMOS is off', async () => {
    const deps = makeDeps();
    const result = await processItem(mockConfig({ prBranchDemos: false }), mockWorkItem(), deps);
    expect(result.processed).toBe(true);
    expect(deps.fetchItem).not.toHaveBeenCalled();
  });

  test('relations are not fetched when the product has no adoRepository', async () => {
    const products = testProducts().map((p) => ({ ...p, adoRepository: undefined }));
    const deps = makeDeps();
    const result = await processItem(mockConfig({ products }), mockWorkItem(), deps);
    expect(result.processed).toBe(true);
    expect(deps.fetchItem).not.toHaveBeenCalled();
  });

  test('the files attached to the item reach the pipeline with their folder', async () => {
    const fetchFiles = mock(async (_config: unknown, _id: number, _relations: unknown, dir: string) => ({ dir, names: ['statement.xml'], notes: ['attachment "big.zip" was not used: it is larger than 10 MB'] }));
    const deps = makeDeps({ fetchFiles });
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect(fetchFiles.mock.calls[0]![1]).toBe(42);
    expect(fetchFiles.mock.calls[0]![2]).toBe(relations);
    const context = calls(deps.runPipeline)[0]![1] as { files?: { dir: string; names: string[] } };
    expect(context.files?.names).toEqual(['statement.xml']);
    expect(context.files?.dir).toBe(fetchFiles.mock.calls[0]![3]);
    expect(context.files?.dir.replace(/\\/g, '/')).toMatch(/\/42\/files$/);
  });

  test('an item without attached files has none in its context', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect((calls(deps.runPipeline)[0]![1] as { files?: unknown }).files).toBeUndefined();
  });

  test('an item with relations is not fetched again', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect(deps.fetchItem).not.toHaveBeenCalled();
    expect(calls(deps.selectSource)[0]![2]).toBe(relations);
  });

  test('passes the source to the pipeline', async () => {
    const deps = prDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect((calls(deps.runPipeline)[0]![1] as { source?: PrSource }).source).toEqual(pr);
  });

  test('a SourceError is a finished attempt with no pipeline run', async () => {
    const deps = makeDeps({
      selectSource: mock(async () => { throw new SourceError('could not read PR 63104 (HTTP 403): AZURE_DEVOPS_PAT needs the Code (Read) scope'); }),
    });
    const result = await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect(result.processed).toBe(false);
    expect(result.error).toContain('could not read PR 63104');
    expect(deps.runPipeline).not.toHaveBeenCalled();
    expect(deps.fetchComments).not.toHaveBeenCalled();
    expect(String(calls(deps.addComment)[0]![2])).toContain('could not read PR 63104 (HTTP 403)');
    expect(deps.removeTag).toHaveBeenCalledTimes(1);
    expect(calls(deps.recordRun)[0]![1]).toMatchObject({ outcome: 'failed', runCostUsd: 0, product: 'banking' });
  });

  test('a SourceError on a dry run posts nothing', async () => {
    const deps = makeDeps({ selectSource: mock(async () => { throw new SourceError('nope'); }) });
    const result = await processItem(mockConfig({ dryRun: true }), mockWorkItem({ relations }), deps);
    expect(result.processed).toBe(false);
    expect(deps.addComment).not.toHaveBeenCalled();
    expect(deps.removeTag).not.toHaveBeenCalled();
    expect(deps.recordRun).not.toHaveBeenCalled();
  });

  test('a failing fetchItem keeps the tag and records nothing', async () => {
    const deps = makeDeps({ fetchItem: mock(async () => { throw new Error('ADO 503'); }) });
    const result = await processItem(mockConfig(), mockWorkItem(), deps);
    expect(result.processed).toBe(false);
    expect(deps.removeTag).not.toHaveBeenCalled();
    expect(deps.recordRun).not.toHaveBeenCalled();
  });

  test('the success comment names the PR and carries the notes right after the first line', async () => {
    const deps = prDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    const lines = String(calls(deps.addComment)[0]![2]).split('\n');
    expect(lines[0]).toStartWith('<p>Recording environment ready for');
    expect(lines[1]).toContain('Built from PR 63104 (Userstory/RF/BankCodeLookup, commit 1a2b3c4d).');
    expect(lines[2]).toContain(note);
    expect(lines[3]).toBe('<ul>');
  });

  test('the comment of a completed PR names main and the PR', async () => {
    const merged = { ...pr, sourceBranch: 'main', mergeCommit: 'merge99' };
    const deps = prDeps({
      selectSource: mock(async () => ({ source: merged, notes: [] })),
      runPipeline: mock(async (): Promise<ScriptResult> => ({ status: 'failed', errorMessage: 'deploy broke', source: merged })),
    });
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect(String(calls(deps.addComment)[0]![2]).split('\n')[1]).toContain('Built from main, commit 1a2b3c4d (PR 63104 is completed).');
  });

  test('the comment of a source without a pull request names main and the commit', async () => {
    const plain: PrSource = { sourceBranch: 'main', targetBranch: 'main', headCommit: '1a2b3c4d99' };
    const deps = prDeps({
      selectSource: mock(async () => ({ source: plain, notes: [] })),
      runPipeline: mock(async (): Promise<ScriptResult> => ({ status: 'failed', errorMessage: 'deploy broke', source: plain })),
    });
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    expect(String(calls(deps.addComment)[0]![2]).split('\n')[1]).toBe('<p>Built from main, commit 1a2b3c4d.</p>');
  });

  test('the failure comment names the PR and carries the notes right after the first line', async () => {
    const deps = prDeps({
      runPipeline: mock(async (): Promise<ScriptResult> => ({ status: 'failed', errorMessage: 'deploy broke', source: pr })),
    });
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    const lines = String(calls(deps.addComment)[0]![2]).split('\n');
    expect(lines[0]).toBe('<p>Script generation failed for this work item:</p>');
    expect(lines[1]).toContain('Built from PR 63104 (Userstory/RF/BankCodeLookup, commit 1a2b3c4d).');
    expect(lines[2]).toContain(note);
    expect(lines[3]).toContain('<blockquote>');
  });

  test('a result that ran on main is not reported as built from the selected PR', async () => {
    const deps = prDeps({ runPipeline: mock(async (): Promise<ScriptResult> => ({ ...successResult })) });
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    const comment = String(calls(deps.addComment)[0]![2]);
    expect(comment).not.toContain('Built from PR');
  });

  test('notes alone are added when there is no source', async () => {
    const deps = makeDeps({ selectSource: mock(async () => ({ notes: ['PR 5 targets develop and was not used.'] })) });
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    const comment = String(calls(deps.addComment)[0]![2]);
    expect(comment).not.toContain('Built from PR');
    expect(comment.split('\n')[1]).toContain('PR 5 targets develop and was not used.');
  });

  test('the comment for main with no notes is byte-identical to today', async () => {
    const deps = makeDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), deps);
    const comment = String(calls(deps.addComment)[0]![2]);
    expect(comment).toBe([
      '<p>Recording environment ready for <strong>Merge Rules</strong>.</p>',
      '<ul>',
      '<li><strong>Environment:</strong> Demo Env (env-1)</li>',
      '<li><strong>URL:</strong> <a href="https://env.example.com">https://env.example.com</a></li>',
      '<li><strong>Username:</strong> admin</li>',
      '<li><strong>Password:</strong> p@ssw0rd</li>',
      '</ul>',
      '<p>The recording script is attached to this work item as <code>recording-script-42.md</code>.</p>',
      '<p><strong>Not what you expected?</strong> Add a comment that says what to change (the flow to show, the demo data you want), then re-add the tag. The next run revises this version and treats your comment as the top priority.</p>',
      `<p><em>Posted automatically by the create-scripts pipeline</em> <code>${BOT_COMMENT_MARKER}</code></p>`,
    ].join('\n'));
  });

  describe('demo seam lines', () => {
    const seamDeps = (demoSeam: NonNullable<ScriptResult['demoSeam']>, extra: Partial<ScriptResult> = {}) =>
      prDeps({ runPipeline: mock(async (): Promise<ScriptResult> => ({ ...successResult, source: pr, demoSeam, ...extra })) });
    const commentOf = async (deps: ProcessorDeps) => {
      await processItem(mockConfig(), mockWorkItem({ relations }), deps);
      return String(calls(deps.addComment)[0]![2]);
    };
    const proven = { services: ['Ponto'], recipes: ['ponto-assisted-setup'], status: 'proven' as const };

    test('the comment of a seam item says the answers are canned', async () => {
      const lines = (await commentOf(seamDeps(proven))).split('\n');
      expect(lines[1]).toContain('Built from PR 63104');
      expect(lines[2]).toBe(
        '<p>Built with the demo seam: answers from Ponto are canned (recipe ponto-assisted-setup, proven). Not for testing.</p>',
      );
      expect(lines[3]).toContain(note);
    });

    test('two services and two recipes are joined with commas', async () => {
      const comment = await commentOf(seamDeps({ services: ['Ponto', 'Danske Bank'], recipes: ['a', 'b'], status: 'derived' }));
      expect(comment).toContain('answers from Ponto, Danske Bank are canned (recipe a, b, derived)');
    });

    test('a seam item without a recipe', async () => {
      const comment = await commentOf(seamDeps({ services: ['Ponto'], recipes: [], status: 'derived' }));
      expect(comment).toContain('answers from Ponto are canned (no recipe, derived). Not for testing.');
    });

    test('a seam item without services', async () => {
      const comment = await commentOf(seamDeps({ services: [], recipes: ['r'], status: 'derived' }));
      expect(comment).toContain('answers from an outside service are canned (recipe r, derived).');
    });

    test('service and recipe names are escaped', async () => {
      const comment = await commentOf(seamDeps({ services: ['<b>'], recipes: ['a&b'], status: 'derived' }));
      expect(comment).toContain('answers from &lt;b&gt; are canned (recipe a&amp;b, derived)');
    });

    test('a seam item whose video failed gets the hint', async () => {
      const comment = await commentOf(seamDeps(proven, { video: { ok: false, error: 'dialog' } }));
      expect(comment).toContain('<p>Check the canned answers and seed data (recipe ponto-assisted-setup).</p>');
      expect(comment.indexOf('No video was attached')).toBeLessThan(comment.indexOf('Check the canned answers'));
    });

    test('the hint comes before the notes on the video', async () => {
      const comment = await commentOf(seamDeps(proven, { video: { ok: false, error: 'dialog', notes: ['n1'] } }));
      expect(comment.indexOf('Check the canned answers')).toBeLessThan(comment.indexOf('Notes on the video'));
    });

    test('the hint without recipes', async () => {
      const comment = await commentOf(seamDeps({ services: ['Ponto'], recipes: [], status: 'derived' }, { video: { ok: false, error: 'x' } }));
      expect(comment).toContain('<p>Check the canned answers and seed data.</p>');
    });

    test('a seam item whose video is fine gets no hint', async () => {
      const comment = await commentOf(seamDeps(proven, { video: { ok: true, path: '/out/42/demo.mp4' } }));
      expect(comment).not.toContain('Check the canned answers');
    });

    test('a failed seam item also says it was a seam build', async () => {
      const deps = prDeps({
        runPipeline: mock(async (): Promise<ScriptResult> => ({ status: 'failed', errorMessage: 'deploy broke', source: pr, demoSeam: proven })),
      });
      const lines = (await commentOf(deps)).split('\n');
      expect(lines[0]).toBe('<p>Script generation failed for this work item:</p>');
      expect(lines[2]).toContain('Built with the demo seam: answers from Ponto are canned');
    });

    test('an item without seam has neither line', async () => {
      const comment = await commentOf(prDeps({
        runPipeline: mock(async (): Promise<ScriptResult> => ({ ...successResult, source: pr, video: { ok: false, error: 'x' } })),
      }));
      expect(comment).not.toContain('demo seam');
      expect(comment).not.toContain('canned');
    });
  });

  test('the ledger line carries sourceRef for a PR run and none for main', async () => {
    const withPr = prDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), withPr);
    expect(calls(withPr.recordRun)[0]![1]).toMatchObject({ sourceRef: 'pr:63104@1a2b3c4d' });

    const onMain = makeDeps();
    await processItem(mockConfig(), mockWorkItem({ relations }), onMain);
    expect(calls(onMain.recordRun)[0]![1]).not.toHaveProperty('sourceRef');
  });

  test('the tracked job carries sourceRef for a PR item and none for main', async () => {
    // The job object is mutated after selection, so copy it at call time.
    const snapshots = (deps: ProcessorDeps) => (deps.trackJob as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const track = (seen: Record<string, unknown>[]) =>
      mock((_c: AppConfig, item: Record<string, unknown>) => { seen.push({ ...item }); }) as unknown as ProcessorDeps['trackJob'];

    const prSeen: Record<string, unknown>[] = [];
    const withPr = prDeps({ trackJob: track(prSeen) });
    await processItem(mockConfig(), mockWorkItem({ relations }), withPr);
    expect(snapshots(withPr).length).toBeGreaterThan(0);
    expect(prSeen[0]).toMatchObject({ sourceRef: 'pr:63104@1a2b3c4d' });

    const mainSeen: Record<string, unknown>[] = [];
    const onMain = makeDeps({ trackJob: track(mainSeen) });
    await processItem(mockConfig(), mockWorkItem({ relations }), onMain);
    expect(mainSeen[0]).not.toHaveProperty('sourceRef');
  });
});

describe('processItem — the video in further languages', () => {
  const item = (tags: string) => mockWorkItem({ fields: { ...mockWorkItem().fields, 'System.Tags': tags } });
  const english: ScriptResult = { ...successResult, video: { ok: true, path: '/out/42/demo.mp4' }, stages: [] };
  const danish: ScriptResult = {
    status: 'success', costUsd: 0.25, stages: [],
    env: { id: 'env-dk', name: 'Demo da-DK', url: 'https://dk.example.com', username: 'admin', password: 'pw-dk' },
    video: { ok: true, path: '/out/42/da-DK/demo.mp4', notes: ['"Setup" is shown in English.'] },
  };
  const runs = (first: ScriptResult, second: ScriptResult) =>
    mock(async (_c: AppConfig, _ctx: unknown, options: { variant?: { language: string } }) => (options.variant ? second : { ...first }));

  test('a language tag gives a second run and a second video, both in one comment', async () => {
    const deps = makeDeps({ runPipeline: runs(english, danish) });
    const outcome = await processItem(mockConfig(), item('create video; video da-DK'), deps);

    const calls = (deps.runPipeline as ReturnType<typeof mock>).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]![2]).toMatchObject({ mode: 'video', languages: ['da-DK'] });
    expect(calls[0]![2].variant).toBeUndefined();
    expect(calls[1]![2]).toMatchObject({ mode: 'video', variant: { language: 'da-DK' } });
    const uploads = (deps.uploadAttachment as ReturnType<typeof mock>).mock.calls.map((c) => c[1]);
    expect(uploads).toEqual(['recording-script-42.md', 'demo-video-42.mp4', 'demo-video-42-da-DK.mp4']);
    const html = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(html).toContain('demo-video-42.mp4');
    expect(html).toContain('demo-video-42-da-DK.mp4');
    expect(html).toContain('https://dk.example.com');
    expect(html).toContain('pw-dk');
    expect(html).toContain('Notes on the da-DK video:');
    expect(outcome).toMatchObject({ processed: true, costUsd: 0.75 });
    // The language tag is not the queue: only the video tag is removed.
    expect((deps.removeTag as ReturnType<typeof mock>).mock.calls.map((c) => c[2])).toEqual(['create video']);
  });

  test('a language that fails costs its video, not the item', async () => {
    const failed: ScriptResult = { status: 'failed', errorMessage: 'environment setup failed: timeout', costUsd: 0.1 };
    const deps = makeDeps({ runPipeline: runs(english, failed) });
    const outcome = await processItem(mockConfig(), item('create video; video da-DK'), deps);
    expect(outcome.processed).toBe(true);
    const html = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(html).toContain('demo-video-42.mp4');
    expect(html).toContain('<strong>No da-DK video was attached:</strong> environment setup failed: timeout');
  });

  test('when the first video failed, no other language is recorded', async () => {
    const noVideo: ScriptResult = { ...successResult, video: { ok: false, error: 'recording failed at step 4' } };
    const deps = makeDeps({ runPipeline: runs(noVideo, danish) });
    await processItem(mockConfig(), item('create video; video da-DK'), deps);
    expect(deps.runPipeline).toHaveBeenCalledTimes(1);
    const html = (deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2] as string;
    expect(html).toContain('<strong>No da-DK video was attached:</strong> not recorded: the first video failed');
  });

  test('a language the product has no localization for stops the item before anything is spent', async () => {
    const deps = makeDeps({ runPipeline: runs(english, danish) });
    const outcome = await processItem(mockConfig(), item('create video; video fi-FI'), deps);
    expect(deps.runPipeline).not.toHaveBeenCalled();
    expect(outcome.processed).toBe(false);
    expect(outcome.error).toContain('no video can be made in fi-FI');
    expect((deps.addComment as ReturnType<typeof mock>).mock.calls[0]![2]).toContain('fi-FI');
    expect(deps.removeTag).toHaveBeenCalledWith(expect.anything(), 42, 'create video');
  });

  test('a language tag without the video tag asks for nothing', async () => {
    const deps = makeDeps({ runPipeline: runs(successResult, danish) });
    await processItem(mockConfig(), item('create script; video da-DK'), deps);
    expect(deps.runPipeline).toHaveBeenCalledTimes(1);
    expect((deps.runPipeline as ReturnType<typeof mock>).mock.calls[0]![2].languages).toBeUndefined();
  });
});
