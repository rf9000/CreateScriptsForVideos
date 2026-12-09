import { join, resolve } from 'path';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { describe, test, expect, mock } from 'bun:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { runPipeline, buildBrief, itemPaths, seedVariant, ACTIVATION_APP_ID, generateOutputSchema } from '../../src/services/pipeline.ts';
import type { PipelineDeps, PipelineState, WorkItemContext } from '../../src/services/pipeline.ts';
import type { ContiniaCli } from '../../src/services/continia-cli.ts';
import type { ProductSource } from '../../src/services/product-source.ts';
import type { PrSource } from '../../src/services/source-ref.ts';
import { SourceError } from '../../src/services/source-ref.ts';
import { DemoSeamError } from '../../src/services/demo-seam.ts';
import type { Recipe } from '../../src/services/demo-recipes.ts';
import type { BranchPublishArgs, BranchPublishDeps, BranchPublishResult } from '../../src/services/branch-publish.ts';
import type { AppConfig } from '../../src/types/index.ts';
import type { QueryFn } from '../../src/services/agent-stage.ts';
import { testConfig } from '../helpers/config.ts';
import { testProducts } from '../helpers/products.ts';
import type { ProductProfile } from '../../src/products/profile.ts';

const context: WorkItemContext = {
  itemId: 42,
  itemTitle: 'Demo merge rules',
  itemType: 'Product Backlog Item',
  itemDescription: 'Show how to create a merge rule.',
  comments: ['Use DK localization'],
};

const outputs: Record<string, unknown> = {
  generate: {
    status: 'success', feature: 'Merge Rules', needsBankingDemo: true,
    assumptions: ['happy path'], gaps: ['gen gap'],
    demoSeam: false, services: [], recipes: [],
  },
  validate: { status: 'passed', blockers: [], warnings: ['val warning'] },
  deploy: { status: 'success', gaps: [] },
  recording: { status: 'success', notes: [] },
  localize: { status: 'success', notes: [] },
};

/** Query fake that answers each stage from `byStage`, keyed by the stage prompt name. */
function stageQuery(byStage: Record<string, unknown>, cost = 1) {
  return mock<QueryFn>(({ options }) => {
    const append = (options.systemPrompt as { append: string }).append;
    const stage = ['generate', 'validate', 'deploy', 'recording', 'localize'].find((s) => append.includes(`<${s}>`))!;
    return (async function* () {
      yield {
        type: 'result', subtype: 'success', is_error: false, result: '',
        structured_output: byStage[stage], total_cost_usd: cost, num_turns: 2, errors: [],
      } as unknown as SDKMessage;
    })();
  });
}

function fakeCli(overrides: Partial<ContiniaCli> = {}): { [K in keyof ContiniaCli]: ReturnType<typeof mock> } {
  return {
    listProfileVersions: mock(async () => ['28.5.0.0', '29.0.0.0', '30.0.0.0']),
    listProfiles: mock(async (v: string) => [
      { id: `base-${v}`, bcVersion: v, localization: 'base', description: `BASE ${v}`, isEnabled: true },
      { id: `dk-${v}`, bcVersion: v, localization: 'dk', description: `DK ${v}`, isEnabled: true },
    ]),
    createEnvironment: mock(async () => 'env-1'),
    startEnvironment: mock(async () => {}),
    getEnvironment: mock(async () => ({ id: 'env-1', name: 'Demo #42', url: 'https://bc/env-1', status: 'Running' })),
    installAppById: mock(async () => ({ installed: true, alreadyPresent: false })),
    installDependencies: mock(async () => {}),
    previewDependencies: mock(async () => []),
    downloadSymbols: mock(async () => {}),
    deployApp: mock(async () => []),
    listApps: mock(async () => [{ name: 'Continia Banking Internal Access', publisher: 'P', version: '1' }]),
    getUsers: mock(async () => [{ username: 'ADMIN', password: 'pw' }]),
    ...overrides,
  } as { [K in keyof ContiniaCli]: ReturnType<typeof mock> };
}

/** Absolute path of the fake PR worktree. */
const WORKTREE = resolve('/state/work/42/repo');
const CHANGED = ['base-application/src/MergeRule.Codeunit.al'];

function fakeProductSource() {
  return {
    checkout: mock(async (_p: ProductProfile, _id: number, _s: PrSource) => WORKTREE),
    changedFiles: mock(async (_p: ProductProfile, _id: number, _s: PrSource) => CHANGED),
    restore: mock(async (_p: ProductProfile, _id: number, _s: PrSource) => {}),
    release: mock(async (_p: ProductProfile, _id: number) => {}),
    sweep: mock(async () => {}),
  };
}

const SEAM_FILE = 'base-application/Communication/Decoupled HTTP/HttpClient.Codeunit.al';
const MAIN_SOURCE: PrSource = { sourceBranch: 'main', targetBranch: 'main', headCommit: 'main0123456789' };
const PONTO_RECIPE: Recipe = {
  name: 'ponto-assisted-setup',
  status: 'proven',
  services: ['Ponto'],
  startPages: ['Set up Ponto'],
  recorderRules: 'Do not click Cancel while the consent page loads.',
};

function makeDeps(opts: { cli?: ReturnType<typeof fakeCli>; query?: ReturnType<typeof stageQuery>; saved?: PipelineState } = {}) {
  const store = new Map<string, PipelineState>();
  const cli = opts.cli ?? fakeCli();
  const query = opts.query ?? stageQuery(outputs);
  const source = fakeProductSource();
  const deps = {
    stageDeps: { query, readPrompt: (name: string) => `<${name}>` },
    cli: () => cli as unknown as ContiniaCli,
    productSource: mock((_config: AppConfig) => source as ProductSource),
    publishBranchApps: mock(
      async (_deps: BranchPublishDeps, _args: BranchPublishArgs): Promise<BranchPublishResult> => ({ ok: true, apps: ['base-application'] }),
    ),
    waitForRunning: mock(async () => ({ id: 'env-1', name: 'n', url: 'u', status: 'Running' })),
    loadState: mock(() => opts.saved),
    saveState: mock((path: string, state: PipelineState) => {
      store.set(path, structuredClone(state));
    }),
    clearState: mock(() => {}),
    fileExists: mock(() => true),
    readAppName: mock(() => 'Continia Banking Internal Access'),
    enforcePteIdentity: mock((_ptePath: string, _identity: unknown): string[] => []),
    enforcePteActivation: mock((_ptePath: string, _profile: unknown): string[] => []),
    alignActivationApp: mock(async (_cli: unknown, _envId: string, _ptePath: string): Promise<string | undefined> => '29.0.0.0'),
    makeVideo: mock(async () => ({ ok: true, videoPath: '/out/42/demo.mp4' }) as { ok: boolean; videoPath?: string; error?: string }),
    checkRecording: mock((_itemDir: string, _ptePath: string): string[] => []),
    checkLocalizedNarration: mock((_itemDir: string, _language: string): string[] => []),
    seedVariant: mock((_from: unknown, _to: unknown): void => {}),
    discoverApps: mock((_repoPath: string) => [
      { dir: 'base-application', name: 'Continia Banking', dependencies: [], dependencyIds: {}, application: '29.0.0.0', platform: '29.0.0.0' },
      { dir: 'banking-dk', name: 'Continia Banking DK', dependencies: [], dependencyIds: {}, id: 'dk-app-id', application: '29.0.0.0' },
      { dir: 'banking-w1', name: 'Continia Banking W1', dependencies: [], dependencyIds: {}, id: 'w1-app-id', application: '29.0.0.0' },
    ]),
    applyDemoSeam: mock((_product: ProductProfile, _worktree: string): string => SEAM_FILE),
    seamObjects: mock((_product: ProductProfile): string[] => [
      'codeunit 72918823 "CTS-CB Demo Http Response"',
      'codeunit 72918824 "CTS-CB Demo Http Seam"',
    ]),
    loadRecipes: mock((): Recipe[] => [PONTO_RECIPE]),
    mainSource: mock(async (_config: AppConfig, _product: ProductProfile): Promise<PrSource> => MAIN_SOURCE),
    readScript: mock((_path: string): string => '# Recording script\n\nOpen Bank Accounts.'),
  } satisfies PipelineDeps;
  return { deps, cli, query, store, source };
}

describe('buildBrief', () => {
  test('a source without a pull request is named as the main branch', () => {
    expect(buildBrief(context, { sourceBranch: 'main', targetBranch: 'main', headCommit: 'abcdef1234' }))
      .toContain('Source: branch main, commit abcdef12.');
  });

  test('a completed PR is named with main as the source', () => {
    const merged: PrSource = { prId: 63104, sourceBranch: 'main', targetBranch: 'main', headCommit: '0123456789', mergeCommit: 'merge99' };
    expect(buildBrief(context, merged)).toContain(
      'Source: branch main, commit 01234567, which holds completed pull request 63104. The feature is expected in this code; report it as a gap when it is not.',
    );
  });

  test('includes id, type, title, description and comments', () => {
    const brief = buildBrief(context);
    for (const part of ['#42', 'Product Backlog Item', 'Demo merge rules', 'Show how', 'Use DK localization']) {
      expect(brief).toContain(part);
    }
  });

  test('omits empty sections', () => {
    const brief = buildBrief({ ...context, itemDescription: '', comments: [] });
    expect(brief).not.toContain('## Description');
    expect(brief).not.toContain('## Comments');
    expect(brief).not.toContain('## Feedback');
  });

  test('puts feedback last, in order, marked as the priority', () => {
    const brief = buildBrief({ ...context, feedback: ['Use 3 bank accounts', 'Actually use 2'] });
    const at = brief.indexOf('## Feedback on the previous run');
    expect(at).toBeGreaterThan(brief.indexOf('## Comments'));
    expect(brief).toContain('take priority');
    expect(brief.indexOf('Use 3 bank accounts')).toBeLessThan(brief.indexOf('Actually use 2'));
    expect(brief.indexOf('Use 3 bank accounts')).toBeGreaterThan(at);
  });
});

describe('runPipeline — re-run after a retag', () => {
  test('points generate, and only generate, at the previous output', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    const prompts = query.mock.calls.map((c) => String(c[0].prompt));
    expect(prompts[0]).toContain('## Previous version');
    expect(prompts[1]).not.toContain('## Previous version');
  });

  test('no previous-version note on a first run', async () => {
    const { deps, query } = makeDeps();
    // Nothing on disk until generate has run.
    deps.fileExists.mockImplementation(() => query.mock.calls.length > 0);
    await runPipeline(testConfig(), context, {}, deps);
    expect(String(query.mock.calls[0]![0].prompt)).not.toContain('## Previous version');
  });

  test('no previous-version note on resume', async () => {
    const { deps, query } = makeDeps({ saved: {} });
    await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(String(query.mock.calls[0]![0].prompt)).not.toContain('## Previous version');
  });
});

describe('runPipeline', () => {
  test('runs every step and returns success with env details and summed cost', async () => {
    const { deps, cli, query } = makeDeps();
    const result = await runPipeline(testConfig(), context, {}, deps);

    expect(result.status).toBe('success');
    expect(result.feature).toBe('Merge Rules');
    expect(result.env).toEqual({
      id: 'env-1', name: 'Demo #42', url: 'https://bc/env-1', username: 'ADMIN', password: 'pw',
    });
    expect(result.assumptions).toEqual(['happy path']);
    expect(result.gaps).toEqual(['gen gap', 'val warning']);
    expect(result.costUsd).toBe(3);
    expect(result.stages?.map((s) => s.stage)).toEqual(['generate', 'validate', 'deploy']);
    expect(result.scriptPath).toBe(itemPaths(testConfig(), 42).scriptPath);
    expect(result.ptePath).toMatch(/42[\\/]pte$/);

    expect(query).toHaveBeenCalledTimes(3);
    expect(cli.createEnvironment).toHaveBeenCalledWith('Demo #42 Demo merge rules', 'profile-1');
    expect(cli.installAppById).toHaveBeenCalledWith('env-1', ACTIVATION_APP_ID);
    expect(deps.clearState).toHaveBeenCalled();
  });

  test('tells the deploy stage the env id and whether to publish banking-demo', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    const deployPrompt = query.mock.calls[2]![0].prompt;
    expect(deployPrompt).toContain('Environment id: env-1');
    expect(deployPrompt).toContain('Publish banking-demo first: yes');
  });

  test('derives the lowest satisfying profile in the configured localization', async () => {
    const { deps, cli } = makeDeps();
    const result = await runPipeline(testConfig({ envProfileId: '', envLocalization: 'dk' }), context, {}, deps);
    expect(result.status).toBe('success');
    expect(cli.listProfiles).toHaveBeenCalledWith('29.0.0.0');
    expect(cli.createEnvironment).toHaveBeenCalledWith('Demo #42 Demo merge rules', 'dk-29.0.0.0');
  });

  test('a pinned profile skips derivation', async () => {
    const { deps, cli } = makeDeps();
    await runPipeline(testConfig({ envProfileId: 'pinned' }), context, {}, deps);
    expect(cli.listProfileVersions).not.toHaveBeenCalled();
    expect(cli.createEnvironment).toHaveBeenCalledWith(expect.any(String), 'pinned');
  });

  test('fails before spending anything when no profile matches', async () => {
    const { deps, query } = makeDeps();
    const result = await runPipeline(testConfig({ envProfileId: '', envLocalization: 'zz' }), context, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain("no enabled 'zz' profile");
    expect(query).not.toHaveBeenCalled();
  });

  test('fails when continia-banking declares no BC version and nothing is pinned', async () => {
    const { deps, query } = makeDeps();
    deps.discoverApps.mockImplementation(() => []);
    const result = await runPipeline(testConfig({ envProfileId: '' }), context, {}, deps);
    expect(result.errorMessage).toContain('CONTINIA_ENV_PROFILE_ID');
    expect(query).not.toHaveBeenCalled();
  });

  test('tells the deploy stage which country app to install', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig({ envLocalization: 'dk' }), context, {}, deps);
    expect(query.mock.calls[2]![0].prompt).toMatch(/Country app for localization 'dk': .*banking-dk/);
  });

  test('stops when generate fails and does not provision', async () => {
    const query = stageQuery({ ...outputs, generate: { ...(outputs.generate as object), status: 'failed', errorMessage: 'no such feature' } });
    const { deps, cli } = makeDeps({ query });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result).toMatchObject({ status: 'failed', errorMessage: 'no such feature' });
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('fails when generate did not write the script', async () => {
    const { deps } = makeDeps();
    deps.fileExists.mockImplementation(() => false);
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toContain('recording script not written');
  });

  test('stops on validation blockers', async () => {
    const query = stageQuery({ ...outputs, validate: { status: 'blocked', blockers: ['missing bank account'], warnings: [] } });
    const { deps, cli } = makeDeps({ query });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toBe('demo data validation blocked: missing bank account');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('reports the running environment when activation fails', async () => {
    const cli = fakeCli({ installAppById: mock(async () => ({ installed: false, alreadyPresent: false, reasonCode: 'not-found' })) });
    const { deps } = makeDeps({ cli });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toBe('activation app install failed (not-found)');
    expect(result.env?.id).toBe('env-1');
    expect(result.env?.password).toBe('pw');
  });

  test('reports the environment when deploy fails', async () => {
    const query = stageQuery({ ...outputs, deploy: { status: 'failed', gaps: [], errorMessage: 'AL0185' } });
    const { deps } = makeDeps({ query });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result).toMatchObject({ status: 'failed', errorMessage: 'AL0185' });
    expect(result.env?.id).toBe('env-1');
  });

  test('the activation app is matched to the environment before the deploy agent starts', async () => {
    const query = stageQuery(outputs);
    const { deps } = makeDeps({ query });
    await runPipeline(testConfig(), context, {}, deps);
    expect(deps.alignActivationApp.mock.calls[0]!.slice(1)).toEqual(['env-1', itemPaths(testConfig(), 42).ptePath]);
    // generate, validate, deploy: the deploy agent is the third session.
    expect(deps.alignActivationApp.mock.invocationCallOrder[0]!).toBeLessThan(query.mock.invocationCallOrder[2]!);
    expect(deps.alignActivationApp.mock.invocationCallOrder[0]!).toBeGreaterThan(query.mock.invocationCallOrder[1]!);
  });

  test('an activation app that cannot be matched fails the item before the deploy agent', async () => {
    const query = stageQuery(outputs);
    const { deps } = makeDeps({ query });
    deps.alignActivationApp = mock(async () => { throw new Error('activation app 30.0.0.0 install failed (not-found)'); });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result).toMatchObject({ status: 'failed', errorMessage: 'activation app setup failed: activation app 30.0.0.0 install failed (not-found)' });
    expect(query).toHaveBeenCalledTimes(2);
  });

  test('fails when the PTE is not installed after deploy', async () => {
    const cli = fakeCli({ listApps: mock(async () => []) });
    const { deps } = makeDeps({ cli });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toContain('"Continia Banking Internal Access" is not installed');
  });

  test('environment errors become failures with the env attached', async () => {
    const { deps } = makeDeps();
    deps.waitForRunning.mockImplementation(async () => {
      throw new Error('not Running after 15 min');
    });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toBe('environment setup failed: not Running after 15 min');
    expect(result.env?.id).toBe('env-1');
  });

  test('saved state never contains credentials', async () => {
    const { deps, store } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    const saved = JSON.stringify([...store.values()]);
    expect(saved).toContain('env-1');
    expect(saved).not.toContain('pw');
  });

  test('video mode: a recording stage after deploy, a symbol check, then the video', async () => {
    const { deps, query } = makeDeps();
    const result = await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    const appendOf = (i: number) => (query.mock.calls[i]![0].options.systemPrompt as { append: string }).append;
    expect(appendOf(0)).not.toContain('<generate-video>');
    expect(query).toHaveBeenCalledTimes(4);
    expect(appendOf(3)).toContain('<recording>');
    const paths = itemPaths(testConfig(), 42);
    const recordingPrompt = query.mock.calls[3]![0].prompt;
    expect(recordingPrompt).toContain(`recording-check "${join(paths.scriptPath, '..')}" "${paths.ptePath}"`);
    expect(recordingPrompt).toContain(`symbols "${paths.ptePath}" "<page name>"`);
    expect(deps.checkRecording).toHaveBeenCalledWith(join(paths.scriptPath, '..'), paths.ptePath);
    expect(deps.makeVideo).toHaveBeenCalledTimes(1);
    const videoInput = (deps.makeVideo.mock.calls[0] as unknown[])[0] as { url: string; user: string };
    expect(videoInput.url).toBe('https://bc/env-1');
    expect(videoInput.user).toBe('ADMIN');
    expect(result.status).toBe('success');
    expect(result.video).toEqual({ ok: true, path: '/out/42/demo.mp4' });
  });

  test('a video in another language: the narration is put in it after the recording stage, then recorded', async () => {
    const notes = ['Page X shows "Setup" in English'];
    const { deps, query, store } = makeDeps({ query: stageQuery({ ...outputs, localize: { status: 'success', notes } }) });
    const config = { ...testConfig(), videoLocale: 'da-DK' };
    const result = await runPipeline(config, context, { mode: 'video' }, deps);
    const appendOf = (i: number) => (query.mock.calls[i]![0].options.systemPrompt as { append: string }).append;
    expect(query).toHaveBeenCalledTimes(5);
    expect(appendOf(3)).toContain('<recording>');
    expect(appendOf(4)).toContain('<localize>');
    const paths = itemPaths(config, 42);
    const itemDir = join(paths.scriptPath, '..');
    const prompt = query.mock.calls[4]![0].prompt;
    expect(prompt).toContain('- Language: da-DK');
    expect(prompt).toContain(`- Write: ${join(itemDir, 'narration.da-DK.yml')}`);
    expect(prompt).toContain(`symbols "${paths.ptePath}" "<page name>" --language da-DK`);
    expect(deps.checkLocalizedNarration).toHaveBeenCalledWith(itemDir, 'da-DK');
    expect(deps.makeVideo).toHaveBeenCalledTimes(1);
    expect(result.video).toEqual({ ok: true, path: '/out/42/demo.mp4', notes });
    expect([...store.values()].pop()!.narrationLanguages).toEqual(['da-DK']);
  });

  test('a narration that does not speak at the same steps is not recorded', async () => {
    const { deps } = makeDeps();
    deps.checkLocalizedNarration.mockImplementation(() => ['narration.da-DK.yml has no text for step(s) 2']);
    const result = await runPipeline({ ...testConfig(), videoLocale: 'da-DK' }, context, { mode: 'video' }, deps);
    expect(deps.makeVideo).not.toHaveBeenCalled();
    expect(result.video).toEqual({ ok: false, error: 'narration.da-DK.yml failed the check: narration.da-DK.yml has no text for step(s) 2' });
  });

  test('a recording that fails the symbol check is not recorded', async () => {
    const { deps } = makeDeps();
    deps.checkRecording.mockImplementation(() => ['step 0: action "BankAccounts" is not on page "X"']);
    const result = await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    expect(deps.makeVideo).not.toHaveBeenCalled();
    expect(result.status).toBe('success');
    expect(result.video).toEqual({
      ok: false,
      error: 'recording.yml failed the check: step 0: action "BankAccounts" is not on page "X"',
    });
  });

  test('script mode never runs the recording stage', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    expect(query).toHaveBeenCalledTimes(3);
    expect(deps.checkRecording).not.toHaveBeenCalled();
  });

  test('script mode never makes a video', async () => {
    const { deps, query } = makeDeps();
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect((query.mock.calls[0]![0].options.systemPrompt as { append: string }).append).not.toContain('<generate-video>');
    expect(deps.makeVideo).not.toHaveBeenCalled();
    expect(result.video).toBeUndefined();
  });

  test('what the recording agent notes about the video reaches the result and is saved for a resume', async () => {
    const notes = ['Part 4 (the setup wizard) is not in the video: its error dialog cannot be replayed.'];
    const { deps, store } = makeDeps({ query: stageQuery({ ...outputs, recording: { status: 'success', notes } }) });
    const result = await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    expect(result.video).toEqual({ ok: true, path: '/out/42/demo.mp4', notes });
    expect([...store.values()].pop()!.recordingNotes).toEqual(notes);
  });

  test('the notes stay with a video that failed', async () => {
    const notes = ['Part 5 is left out.'];
    const { deps } = makeDeps({ query: stageQuery({ ...outputs, recording: { status: 'success', notes } }) });
    deps.makeVideo.mockImplementation(async () => ({ ok: false, error: 'recording failed at step 4: dialog' }));
    const result = await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    expect(result.video).toEqual({ ok: false, error: 'recording failed at step 4: dialog', notes });
  });

  test('a failed video keeps the item a success and carries the reason', async () => {
    const { deps } = makeDeps();
    deps.makeVideo.mockImplementation(async () => ({ ok: false, error: 'recording failed at step 4: dialog' }));
    const result = await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    expect(result.status).toBe('success');
    expect(result.video).toEqual({ ok: false, error: 'recording failed at step 4: dialog' });
  });

  test('video mode is saved so a resume keeps it', async () => {
    const { deps, store } = makeDeps();
    await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    const saved = [...store.values()].pop()!;
    expect(saved.mode).toBe('video');
    expect(saved.videoAttempted).toBe(true);
  });

  test('resume without a mode uses the saved one; a second recording warns about reused data', async () => {
    const saved: PipelineState = {
      mode: 'video',
      videoAttempted: true,
      generate: outputs.generate as PipelineState['generate'],
      validate: outputs.validate as PipelineState['validate'],
      envId: 'env-1',
      activated: true,
      deployGaps: [],
    };
    const { deps } = makeDeps({ saved });
    const result = await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(deps.makeVideo).toHaveBeenCalledTimes(1);
    expect(result.gaps).toContain(
      'video: re-recorded on an environment an earlier recording already used; the demo data may not be in its starting state',
    );
  });

  test('resume skips the steps already done', async () => {
    const saved: PipelineState = {
      generate: outputs.generate as PipelineState['generate'],
      validate: outputs.validate as PipelineState['validate'],
      envId: 'env-1',
      activated: true,
    };
    const { deps, cli, query } = makeDeps({ saved });
    const result = await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(query).toHaveBeenCalledTimes(1);
    expect(cli.createEnvironment).not.toHaveBeenCalled();
    // Activation is done; only the country app (a step this state predates) is installed.
    expect(cli.installAppById.mock.calls.map((c) => c[1])).toEqual(['w1-app-id']);
    expect(deps.clearState).not.toHaveBeenCalled();
  });
});

describe('runPipeline — stage events for the dashboard', () => {
  test('reports each step as it starts, in run order', async () => {
    const { deps } = makeDeps();
    const seen: string[] = [];
    await runPipeline(testConfig(), context, { onStage: (s) => seen.push(s) }, deps);
    expect(seen).toEqual(['profile', 'generate', 'validate', 'provision', 'activate', 'deploy', 'verify']);
  });

  test('a video item also reports recording and video', async () => {
    const { deps } = makeDeps();
    const seen: string[] = [];
    await runPipeline(testConfig(), context, { mode: 'video', onStage: (s) => seen.push(s) }, deps);
    expect(seen.slice(-3)).toEqual(['verify', 'recording', 'video']);
  });
});

describe('runPipeline — PTE identity', () => {
  test('gives the PTE the Internal Access identity before validate, on a resume too', async () => {
    const { deps, query } = makeDeps({ saved: { generate: outputs.generate, validate: outputs.validate, profileId: 'profile-1' } as PipelineState });
    await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(deps.enforcePteIdentity.mock.calls[0]![0]).toBe(itemPaths(testConfig(), 42).ptePath);
    expect(query).toHaveBeenCalledTimes(1); // deploy only
  });

  test('an unreadable app.json fails before any environment is made', async () => {
    const { deps, cli } = makeDeps();
    deps.enforcePteIdentity.mockImplementation(() => { throw new Error('Unexpected token'); });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toContain('PTE check failed: Unexpected token');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });
});

describe('runPipeline — country app', () => {
  test('installs the country app and its dependencies before deploy, after the activation app', async () => {
    const { deps, cli, query } = makeDeps();
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.status).toBe('success');
    expect(cli.installAppById.mock.calls.map((c) => c[1])).toEqual([ACTIVATION_APP_ID, 'w1-app-id']);
    expect(cli.installDependencies.mock.calls[0]!.slice(0, 2)).toEqual(['env-1', 'banking-w1']);
    const deployCall = query.mock.invocationCallOrder[2]!;
    expect(cli.installAppById.mock.invocationCallOrder[1]!).toBeLessThan(deployCall);
    expect(cli.installDependencies.mock.invocationCallOrder[0]!).toBeLessThan(cli.installAppById.mock.invocationCallOrder[1]!);
  });

  test('the PTE gets its activation before validate', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    expect(deps.enforcePteActivation.mock.calls[0]![0]).toBe(itemPaths(testConfig(), 42).ptePath);
    expect(deps.enforcePteActivation.mock.invocationCallOrder[0]!).toBeLessThan(query.mock.invocationCallOrder[1]!);
  });

  test('uses the localization\'s country app', async () => {
    const { deps, cli } = makeDeps();
    await runPipeline(testConfig({ envLocalization: 'dk' }), context, {}, deps);
    expect(cli.installAppById.mock.calls.at(-1)![1]).toBe('dk-app-id');
  });

  test('a failed install fails the item with the app name and reason', async () => {
    const cli = fakeCli({
      installAppById: mock(async (_env: string, id: string) =>
        (id === 'w1-app-id' ? { installed: false, alreadyPresent: false, reasonCode: 'not-found' } : { installed: true, alreadyPresent: false })),
    });
    const { deps } = makeDeps({ cli });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toBe('country app "Continia Banking W1" install failed (not-found)');
  });

  test('a resume after it was installed does not install it again', async () => {
    const { deps, cli } = makeDeps({ saved: { generate: outputs.generate, validate: outputs.validate, profileId: 'profile-1', envId: 'env-1', activated: true, deployGaps: [], countryAppInstalled: true } as PipelineState });
    await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(cli.installAppById).not.toHaveBeenCalled();
  });
});

describe('runPipeline — continia credentials in prompts', () => {
  test('stage prompts never pin api-token, so the configured method applies', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig({ continiaAuthMethod: 'azure-ad' }), context, {}, deps);
    for (const call of query.mock.calls) {
      expect(String(call[0].prompt)).not.toContain('--auth-method api-token');
      expect(String(call[0].prompt)).toContain('already signed in');
    }
  });
});

describe('runPipeline — product profile', () => {
  const banking = testProducts().find((p) => p.key === 'banking')!;
  const statePath = itemPaths(testConfig(), 42).statePath;
  /** A second product next to Banking, built from it. */
  const withProduct = (extra: Partial<ProductProfile>) =>
    testConfig({ products: [banking, { ...banking, areaPaths: ['Other'], ...extra }] });
  const dc = { key: 'dc', name: 'Continia Document Capture', dataAppIdentity: undefined };

  test('a fresh run saves the product key', async () => {
    const { deps, store } = makeDeps();
    await runPipeline(testConfig(), { ...context, productKey: 'banking' }, {}, deps);
    expect(store.get(statePath)!.productKey).toBe('banking');
  });

  test('a run without a product key is a Banking run', async () => {
    const { deps, store } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    expect(store.get(statePath)!.productKey).toBe('banking');
  });

  test('resume keeps the saved product', async () => {
    const { deps, store } = makeDeps({ saved: { productKey: 'banking' } });
    const result = await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(store.get(statePath)!.productKey).toBe('banking');
  });

  test('a state file without productKey resumes as Banking', async () => {
    const saved = { generate: outputs.generate, validate: outputs.validate, profileId: 'profile-1', envId: 'env-1', activated: true } as PipelineState;
    const { deps, store, cli } = makeDeps({ saved });
    const result = await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
    expect(deps.enforcePteIdentity.mock.calls[0]![1]).toEqual(banking.dataAppIdentity);
    expect(deps.enforcePteActivation.mock.calls[0]![1]).toMatchObject({ shortName: 'Banking', productCode: 'CBA' });
    expect(store.get(statePath)!.productKey).toBe('banking');
  });

  test('resume with a different product than the saved one fails', async () => {
    const { deps, query } = makeDeps({ saved: { productKey: 'banking' } });
    const result = await runPipeline(withProduct({ key: 'dc' }), { ...context, productKey: 'dc' }, { resume: true }, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/was started as banking/);
    expect(query).not.toHaveBeenCalled();
  });

  test('an unknown product key fails before generate', async () => {
    const { deps, query } = makeDeps();
    const result = await runPipeline(testConfig(), { ...context, productKey: 'nope' }, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('unknown product "nope"');
    expect(query).not.toHaveBeenCalled();
  });

  test('a product without dataAppIdentity is rejected before generate', async () => {
    const { deps, query, cli } = makeDeps();
    const result = await runPipeline(withProduct(dc), { ...context, productKey: 'dc' }, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/public-only mode/);
    expect(query).not.toHaveBeenCalled();
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('a product with requires is rejected before generate', async () => {
    const { deps, query } = makeDeps();
    const result = await runPipeline(withProduct({ key: 'dn', requires: [['dc', 'do']] }), { ...context, productKey: 'dn' }, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/required products/);
    expect(query).not.toHaveBeenCalled();
  });

  test('the agent stages get the product repo, and only it, as a read directory', async () => {
    const { deps, query } = makeDeps();
    const other = { key: 'other', repoPath: '/repos/other-product' };
    await runPipeline(withProduct(other), context, {}, deps);
    expect(query.mock.calls.length).toBe(3);
    for (const call of query.mock.calls) {
      const dirs = call[0].options.additionalDirectories as string[];
      expect(dirs[0]).toBe(banking.repoPath);
      expect(dirs).not.toContain('/repos/other-product');
    }
  });

  test('reads the repo, the country pattern and the paths block from the selected product', async () => {
    const { deps, query, cli } = makeDeps();
    const other = {
      key: 'other', repoDir: 'Other Product - Extensions', repoPath: '/repos/Other Product - Extensions',
      localizationAppPattern: '{CC}', fallbackLocalization: undefined,
    };
    deps.discoverApps.mockImplementation(() => [
      { dir: 'Cloud', name: 'Other', dependencies: [], dependencyIds: {}, id: 'main-id', application: '29.0.0.0' },
      { dir: 'DK', name: 'Other DK', dependencies: [], dependencyIds: {}, id: 'other-dk-id', application: '29.0.0.0' },
    ]);
    await runPipeline(withProduct(other), { ...context, productKey: 'other' }, {}, deps);
    expect(deps.discoverApps).toHaveBeenCalledWith('/repos/Other Product - Extensions');
    expect(String(query.mock.calls[0]![0].prompt)).toContain('- Other Product - Extensions repo (read-only): ');
    expect((query.mock.calls[0]![0].options.additionalDirectories as string[])[0]).toBe('/repos/Other Product - Extensions');
    // 'base' has no country app here and the product has no fallback: nothing but the activation app is installed.
    expect(cli.installAppById.mock.calls.map((c) => c[1])).toEqual([ACTIVATION_APP_ID]);
  });

  test("Banking's paths block is unchanged", async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, {}, deps);
    expect(String(query.mock.calls[0]![0].prompt)).toContain(`- continia-banking repo (read-only): ${banking.repoPath}`);
  });
});

describe('runPipeline — state files from before product profiles', () => {
  test('a state file without productKey cannot resume as another product', async () => {
    const banking = testProducts().find((p) => p.key === 'banking')!;
    const config = testConfig({ products: [banking, { ...banking, key: 'dc', areaPaths: ['Other'] }] });
    const saved = { generate: outputs.generate, validate: outputs.validate, profileId: 'profile-1', envId: 'env-1' } as PipelineState;
    const { deps, query, cli } = makeDeps({ saved });
    const result = await runPipeline(config, { ...context, productKey: 'dc' }, { resume: true }, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toMatch(/was started as banking/);
    expect(query).not.toHaveBeenCalled();
    expect(cli.installAppById).not.toHaveBeenCalled();
  });

  test('resume with no state file at all takes the product of the item', async () => {
    const banking = testProducts().find((p) => p.key === 'banking')!;
    const config = testConfig({ products: [banking, { ...banking, key: 'dc', areaPaths: ['Other'] }] });
    const { deps, store } = makeDeps();
    const result = await runPipeline(config, { ...context, productKey: 'dc' }, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(store.get(itemPaths(config, 42).statePath)!.productKey).toBe('dc');
  });
});

describe('runPipeline — pull request source', () => {
  const pr: PrSource = { prId: 63104, sourceBranch: 'feature/merge-rules', targetBranch: 'main', headCommit: '0123456789abcdef0123' };
  const withPr: WorkItemContext = { ...context, source: pr };
  const banking = testProducts().find((p) => p.key === 'banking')!;

  /** Every CLI call in call order, as [method, ...args]. */
  function cliCalls(cli: ReturnType<typeof fakeCli>): unknown[][] {
    const calls: Array<{ order: number; call: unknown[] }> = [];
    for (const [name, fn] of Object.entries(cli)) {
      fn.mock.calls.forEach((args, i) => calls.push({ order: fn.mock.invocationCallOrder[i]!, call: [name, ...args] }));
    }
    return calls.sort((a, b) => a.order - b.order).map((c) => c.call);
  }

  test('without a source the run is exactly today\'s run', async () => {
    const { deps, cli, source } = makeDeps();
    const seen: string[] = [];
    const result = await runPipeline(testConfig(), context, { onStage: (s) => seen.push(s) }, deps);
    expect(result.status).toBe('success');
    expect(seen).toEqual(['profile', 'generate', 'validate', 'provision', 'activate', 'deploy', 'verify']);
    expect(cliCalls(cli)).toEqual([
      ['createEnvironment', 'Demo #42 Demo merge rules', 'profile-1'],
      ['installAppById', 'env-1', ACTIVATION_APP_ID],
      ['installDependencies', 'env-1', 'banking-w1', resolve(banking.repoPath)],
      ['installAppById', 'env-1', 'w1-app-id'],
      ['listApps', 'env-1'],
      ['getEnvironment', 'env-1'],
      ['getUsers', 'env-1'],
    ]);
    expect(deps.productSource).not.toHaveBeenCalled();
    expect(source.checkout).not.toHaveBeenCalled();
    expect(deps.publishBranchApps).not.toHaveBeenCalled();
    expect(result.source).toBeUndefined();
  });

  test('with a source: checks out, runs on the worktree and publishes the PR before deploy', async () => {
    const { deps, cli, query, source, store } = makeDeps();
    const seen: string[] = [];
    const result = await runPipeline(testConfig(), withPr, { onStage: (s) => seen.push(s) }, deps);

    expect(result.status).toBe('success');
    expect(result.source).toEqual(pr);
    expect(seen).toEqual(['profile', 'generate', 'validate', 'provision', 'activate', 'branch', 'deploy', 'verify']);
    expect(source.checkout.mock.calls[0]!.slice(1)).toEqual([42, pr]);
    expect(deps.discoverApps).toHaveBeenCalledWith(WORKTREE);

    expect(query).toHaveBeenCalledTimes(3);
    for (const call of query.mock.calls) {
      expect((call[0].options.additionalDirectories as string[])[0]).toBe(WORKTREE);
      expect(String(call[0].prompt)).toContain(`- continia-banking repo (read-only): ${WORKTREE}`);
      expect(String(call[0].prompt)).toContain(
        'Source: pull request 63104, branch feature/merge-rules, commit 01234567. The feature is expected in this code; report it as a gap when it is not.',
      );
    }

    // Only the activation app goes on before the branch stage: plain deps install would put catalogue
    // builds of the product's own apps on, which Business Central then refuses to replace.
    expect(cliCalls(cli).slice(0, 2)).toEqual([
      ['createEnvironment', 'Demo #42 Demo merge rules', 'profile-1'],
      ['installAppById', 'env-1', ACTIVATION_APP_ID],
    ]);
    expect(cli.installAppById.mock.calls.map((c) => c[1])).toEqual([ACTIVATION_APP_ID]);
    expect(cli.installDependencies).not.toHaveBeenCalled();
    expect(cli.installAppById.mock.invocationCallOrder[0]!).toBeLessThan(deps.publishBranchApps.mock.invocationCallOrder[0]!);

    expect(deps.publishBranchApps).toHaveBeenCalledTimes(1);
    const args = deps.publishBranchApps.mock.calls[0]![1];
    expect(args).toMatchObject({
      envId: 'env-1', repoPath: WORKTREE, localization: 'base', changedFiles: CHANGED, timeoutMs: 45 * 60_000,
    });
    expect(args.unpublishDependents).toBeUndefined();
    expect(args.apps.map((a) => a.dir)).toEqual(['base-application', 'banking-dk', 'banking-w1']);
    expect(source.restore.mock.invocationCallOrder[0]!).toBeLessThan(source.changedFiles.mock.invocationCallOrder[0]!);
    expect(source.restore.mock.invocationCallOrder[0]!).toBeLessThan(deps.publishBranchApps.mock.invocationCallOrder[0]!);
    expect(deps.publishBranchApps.mock.invocationCallOrder[0]!).toBeLessThan(query.mock.invocationCallOrder[2]!);

    const saved = [...store.values()].pop()!;
    expect(saved.source).toEqual(pr);
    expect(saved.branchPublished).toBe(true);
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('a failed branch publish fails the item with the app and reason, and releases once', async () => {
    const { deps, query, source } = makeDeps();
    deps.publishBranchApps.mockImplementation(async () => ({ ok: false, reason: 'compile-failed: 1 error(s): AL0118', app: 'import' }));
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('publishing PR 63104 failed at import: compile-failed: 1 error(s): AL0118');
    expect(result.source).toEqual(pr);
    expect(result.env?.id).toBe('env-1');
    expect(query).toHaveBeenCalledTimes(2); // deploy never ran
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('a failed branch publish without an app names no app', async () => {
    const { deps } = makeDeps();
    deps.publishBranchApps.mockImplementation(async () => ({ ok: false, reason: 'no deployable apps' }));
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result.errorMessage).toBe('publishing PR 63104 failed: no deployable apps');
  });

  test('an agent stage that throws still releases the worktree once', async () => {
    const query = mock<QueryFn>(() => {
      throw new Error('sdk exploded');
    });
    const { deps, source } = makeDeps({ query });
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result.status).toBe('failed');
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('an error that escapes the run still releases the worktree once', async () => {
    const { deps, source } = makeDeps();
    deps.saveState.mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(runPipeline(testConfig(), withPr, {}, deps)).rejects.toThrow('disk full');
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('a failed checkout fails the item before any agent stage', async () => {
    const { deps, query, source, cli } = makeDeps();
    source.checkout.mockImplementation(async () => {
      throw new Error('git fetch failed: not found');
    });
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result).toMatchObject({ status: 'failed', errorMessage: 'checkout of PR 63104 failed: git fetch failed: not found', source: pr });
    expect(query).not.toHaveBeenCalled();
    expect(cli.createEnvironment).not.toHaveBeenCalled();
    expect(deps.discoverApps).not.toHaveBeenCalled();
    // A checkout that failed half way (after the fetch or the owner marker) is cleaned up too.
    expect(source.release).toHaveBeenCalledTimes(1);
    expect(source.release.mock.calls[0]![1]).toBe(42);
  });

  const done = {
    productKey: 'banking',
    generate: outputs.generate,
    validate: outputs.validate,
    profileId: 'profile-1',
    envId: 'env-1',
    activated: true,
  } as PipelineState;

  test('resume after the branch was published checks out the saved commit and does not publish again', async () => {
    const { deps, source } = makeDeps({ saved: { ...done, source: pr, branchPublished: true } });
    const seen: string[] = [];
    const result = await runPipeline(testConfig(), context, { resume: true, onStage: (s) => seen.push(s) }, deps);
    expect(result.status).toBe('success');
    expect(source.checkout.mock.calls[0]![2]).toEqual(pr);
    expect(deps.publishBranchApps).not.toHaveBeenCalled();
    expect(seen).not.toContain('branch');
    expect(result.source).toEqual(pr);
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('resume uses the saved source, not the item\'s current one', async () => {
    const other: PrSource = { prId: 70000, sourceBranch: 'feature/other', targetBranch: 'main', headCommit: 'fedcba9876543210' };
    const { deps, source } = makeDeps({ saved: { ...done, source: pr } });
    const result = await runPipeline(testConfig(), { ...context, source: other }, { resume: true }, deps);
    expect(source.checkout.mock.calls[0]![2]).toEqual(pr);
    expect(deps.publishBranchApps).toHaveBeenCalledTimes(1);
    expect(result.source).toEqual(pr);
  });

  test('resume of a state file without a source runs on main', async () => {
    const { deps, source } = makeDeps({ saved: { ...done } });
    const result = await runPipeline(testConfig(), withPr, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(deps.productSource).not.toHaveBeenCalled();
    expect(source.checkout).not.toHaveBeenCalled();
    expect(deps.publishBranchApps).not.toHaveBeenCalled();
    expect(result.source).toBeUndefined();
  });
});

describe('runPipeline — demo seam', () => {
  const pr: PrSource = { prId: 63104, sourceBranch: 'feature/ponto', targetBranch: 'main', headCommit: '0123456789abcdef0123' };
  const withPr: WorkItemContext = { ...context, source: pr };
  const banking = testProducts().find((p) => p.key === 'banking')!;
  const seamGenerate = {
    ...(outputs.generate as object),
    demoSeam: true,
    services: ['Ponto'],
    recipes: ['ponto-assisted-setup'],
  };
  const seamQuery = (generate: unknown = seamGenerate) => stageQuery({ ...outputs, generate });

  /** The prompt the given stage got. */
  function promptOf(query: ReturnType<typeof stageQuery>, stage: string): string {
    const call = query.mock.calls.find((c) =>
      (c[0].options.systemPrompt as { append: string }).append.includes(`<${stage}>`),
    );
    return String(call?.[0].prompt);
  }

  test('a fresh seam item without a pull request names its source in the later prompts, as a resume does', async () => {
    const query = seamQuery();
    const { deps } = makeDeps({ query });
    await runPipeline(testConfig(), context, {}, deps);
    expect(promptOf(query, 'validate')).toContain('Source: branch main, commit main0123.');
    expect(promptOf(query, 'deploy')).toContain('Source: branch main, commit main0123.');
    expect(promptOf(query, 'generate')).not.toContain('Source: branch main');
  });

  test('a script that cannot be read fails the item', async () => {
    const { deps, cli } = makeDeps();
    deps.readScript.mockImplementation(() => {
      throw new Error('ENOENT: no such file');
    });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('recording script could not be read: ENOENT: no such file');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('a seam item on a product without a demo seam fails right after generate', async () => {
    const { demoSeam: _seam, ...noSeam } = banking;
    const config = testConfig({ products: [noSeam] });
    const { deps, cli, query } = makeDeps({ query: seamQuery() });
    const result = await runPipeline(config, context, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('demo seam could not be applied: product "banking" has no demo seam');
    expect(deps.mainSource).not.toHaveBeenCalled();
    expect(cli.createEnvironment).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  test('an early failure of a resumed seam item still reports the recipe status', async () => {
    const saved: PipelineState = { productKey: 'banking', generate: seamGenerate as PipelineState['generate'] };
    const { deps } = makeDeps({ saved });
    // The earliest failure after the state is loaded: a product other than the saved one.
    const result = await runPipeline(testConfig(), { ...context, productKey: 'dc' }, { resume: true }, deps);
    expect(result.status).toBe('failed');
    expect(result.demoSeam).toEqual({ services: ['Ponto'], recipes: ['ponto-assisted-setup'], status: 'proven' });
  });

  test('recipes that cannot be read on an early failure leave the status derived', async () => {
    const saved: PipelineState = { productKey: 'banking', generate: seamGenerate as PipelineState['generate'] };
    const { deps } = makeDeps({ saved });
    deps.loadRecipes.mockImplementation(() => {
      throw new Error('broken');
    });
    const result = await runPipeline(testConfig(), { ...context, productKey: 'dc' }, { resume: true }, deps);
    expect(result.status).toBe('failed');
    expect(result.demoSeam?.status).toBe('derived');
  });

  test('a seam item with a pull request: seam is applied after restore and before the publish', async () => {
    const { deps, source } = makeDeps({ query: seamQuery() });
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result.status).toBe('success');
    expect(deps.applyDemoSeam).toHaveBeenCalledTimes(1);
    expect(deps.applyDemoSeam.mock.calls[0]![1]).toBe(WORKTREE);
    expect(source.restore.mock.invocationCallOrder[0]!).toBeLessThan(deps.applyDemoSeam.mock.invocationCallOrder[0]!);
    expect(deps.applyDemoSeam.mock.invocationCallOrder[0]!).toBeLessThan(deps.publishBranchApps.mock.invocationCallOrder[0]!);
    expect(deps.publishBranchApps.mock.calls[0]![1].changedFiles).toEqual([...CHANGED, SEAM_FILE]);
    expect(deps.mainSource).not.toHaveBeenCalled();
  });

  test('a seam item without a pull request is checked out from the newest main after generate', async () => {
    const query = seamQuery();
    const { deps, source, store } = makeDeps({ query });
    const seen: string[] = [];
    const result = await runPipeline(testConfig(), context, { onStage: (s) => seen.push(s) }, deps);

    expect(result.status).toBe('success');
    expect(deps.mainSource).toHaveBeenCalledTimes(1);
    expect(deps.mainSource.mock.invocationCallOrder[0]!).toBeGreaterThan(query.mock.invocationCallOrder[0]!);
    expect(deps.mainSource.mock.invocationCallOrder[0]!).toBeLessThan(query.mock.invocationCallOrder[1]!);
    expect(source.checkout).toHaveBeenCalledTimes(1);
    expect(source.checkout.mock.calls[0]!.slice(1)).toEqual([42, MAIN_SOURCE]);
    expect(deps.discoverApps.mock.calls.map((c) => c[0])).toEqual([banking.repoPath, WORKTREE]);
    expect(seen).toEqual(['profile', 'generate', 'validate', 'provision', 'activate', 'branch', 'deploy', 'verify']);

    // Validate and deploy work on the worktree.
    expect(promptOf(query, 'validate')).toContain(`- continia-banking repo (read-only): ${WORKTREE}`);
    expect((query.mock.calls[2]![0].options.additionalDirectories as string[])[0]).toBe(WORKTREE);
    expect(deps.publishBranchApps.mock.calls[0]![1]).toMatchObject({ repoPath: WORKTREE, changedFiles: [...CHANGED, SEAM_FILE] });

    expect([...store.values()].pop()!.source?.headCommit).toBe('main0123456789');
    expect(result.source).toEqual(MAIN_SOURCE);
    expect(result.source?.prId).toBeUndefined();
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('resume of a seam item without a pull request builds the saved commit', async () => {
    const saved: PipelineState = {
      productKey: 'banking',
      generate: seamGenerate as PipelineState['generate'],
      source: { sourceBranch: 'main', targetBranch: 'main', headCommit: 'old' },
    };
    const { deps, source } = makeDeps({ query: seamQuery(), saved });
    const result = await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(deps.mainSource).not.toHaveBeenCalled();
    expect(source.checkout).toHaveBeenCalledTimes(1);
    expect(source.checkout.mock.calls[0]![2].headCommit).toBe('old');
    expect(deps.applyDemoSeam).toHaveBeenCalledTimes(1);
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('a seam item fails before provisioning when it cannot be built from source', async () => {
    const { deps, cli, source } = makeDeps({ query: seamQuery() });
    deps.mainSource.mockImplementation(async () => {
      throw new SourceError('the demo seam needs a build from source, and PR_BRANCH_DEMOS is false');
    });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('the demo seam needs a build from source, and PR_BRANCH_DEMOS is false');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
    expect(source.checkout).not.toHaveBeenCalled();
    expect(source.release).not.toHaveBeenCalled();
  });

  test('a failed late checkout fails the item and releases once', async () => {
    const { deps, cli, source } = makeDeps({ query: seamQuery() });
    source.checkout.mockImplementation(async () => {
      throw new Error('git fetch failed');
    });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.errorMessage).toBe('checkout of main failed: git fetch failed');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('a seam that cannot be applied fails the item', async () => {
    const { deps, source } = makeDeps({ query: seamQuery() });
    deps.applyDemoSeam.mockImplementation(() => {
      throw new DemoSeamError('procedure Head not found');
    });
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('demo seam could not be applied: procedure Head not found');
    expect(deps.publishBranchApps).not.toHaveBeenCalled();
    expect(source.release).toHaveBeenCalledTimes(1);
  });

  test('the script opens a recipe start page while demoSeam is false: the item fails after generate', async () => {
    const { deps, query } = makeDeps();
    deps.readScript.mockImplementation(() => '3. In the Banking Setup, choose Set up Ponto to start the wizard.');
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('the script opens Set up Ponto, which needs the demo seam (recipe ponto-assisted-setup)');
    expect(deps.readScript).toHaveBeenCalledWith(itemPaths(testConfig(), 42).scriptPath);
    expect(query).toHaveBeenCalledTimes(1);
    expect(promptOf(query, 'validate')).toBe('undefined');
  });

  test('recipes that cannot be read fail the item before generate runs', async () => {
    const { deps, cli, query } = makeDeps();
    deps.loadRecipes.mockImplementation(() => {
      throw new Error('recipe x.md: front matter missing');
    });
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('demo recipes could not be read: recipe x.md: front matter missing');
    expect(query).not.toHaveBeenCalled();
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('the generate output must state demoSeam, services and recipes', () => {
    const { demoSeam: _s, ...noSeam } = outputs.generate as Record<string, unknown>;
    expect(generateOutputSchema.safeParse(noSeam).success).toBe(false);
    const { services: _v, ...noServices } = outputs.generate as Record<string, unknown>;
    expect(generateOutputSchema.safeParse(noServices).success).toBe(false);
    const { recipes: _r, ...noRecipes } = outputs.generate as Record<string, unknown>;
    expect(generateOutputSchema.safeParse(noRecipes).success).toBe(false);
    expect(generateOutputSchema.safeParse(outputs.generate).success).toBe(true);
  });

  test('the validate brief of a seam item says the seam codeunits come with the build', async () => {
    const query = seamQuery();
    const { deps } = makeDeps({ query });
    await runPipeline(testConfig(), withPr, {}, deps);
    const validate = promptOf(query, 'validate');
    expect(validate).toContain('codeunit 72918824 "CTS-CB Demo Http Seam"');
    expect(validate).toContain('codeunit 72918823 "CTS-CB Demo Http Response"');
    expect(validate).toContain('Their absence from the checkout is not a finding');
    expect(validate).toContain('.claude/skills/demo-external-services/SKILL.md');
    expect(deps.seamObjects.mock.calls[0]![0].key).toBe('banking');
  });

  test('seam files that cannot be read fail the item before validate', async () => {
    const query = seamQuery();
    const { deps, cli } = makeDeps({ query });
    deps.seamObjects.mockImplementation(() => {
      throw new Error('ENOENT: config/demo-seam/banking');
    });
    const result = await runPipeline(testConfig(), withPr, {}, deps);
    expect(result.errorMessage).toBe('demo seam could not be applied: ENOENT: config/demo-seam/banking');
    expect(promptOf(query, 'validate')).toBe('undefined');
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('a seam item without a recipe gets the generic recorder rule', async () => {
    const query = seamQuery({ ...seamGenerate, recipes: [] });
    const { deps } = makeDeps({ query });
    const result = await runPipeline(testConfig(), withPr, { mode: 'video' }, deps);
    expect(result.status).toBe('success');
    const recording = promptOf(query, 'recording');
    expect(recording).toContain('## Recorder rules (demo seam)');
    expect(recording).toContain('The answers of Ponto are canned.');
    expect(recording).not.toContain(PONTO_RECIPE.recorderRules);
  });

  test('a seam item with a recipe gets the generic recorder rule and the recipe rules', async () => {
    const query = seamQuery();
    const { deps } = makeDeps({ query });
    await runPipeline(testConfig(), withPr, { mode: 'video' }, deps);
    const recording = promptOf(query, 'recording');
    expect(recording).toContain('The answers of Ponto are canned.');
    expect(recording).toContain(`### ponto-assisted-setup\n${PONTO_RECIPE.recorderRules}`);
    expect(recording.indexOf('The answers of Ponto are canned.')).toBeLessThan(recording.indexOf(PONTO_RECIPE.recorderRules));
  });

  test('an item without seam gets no recorder rules section', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    expect(promptOf(query, 'recording')).not.toContain('## Recorder rules (demo seam)');
  });

  test('an item without seam is untouched', async () => {
    const { deps, cli, query } = makeDeps();
    const result = await runPipeline(testConfig(), context, {}, deps);
    expect(result.status).toBe('success');
    expect(deps.applyDemoSeam).not.toHaveBeenCalled();
    expect(deps.seamObjects).not.toHaveBeenCalled();
    expect(deps.mainSource).not.toHaveBeenCalled();
    expect(deps.productSource).not.toHaveBeenCalled();
    expect(result.demoSeam).toBeUndefined();
    expect(cli.createEnvironment).toHaveBeenCalledWith('Demo #42 Demo merge rules', 'profile-1');
    expect(promptOf(query, 'validate')).not.toContain('## Demo seam');
  });

  test('the environment of a seam item is named with the suffix', async () => {
    for (const itemTitle of ['Ponto onboarding', 'x'.repeat(100)]) {
      const { deps, cli } = makeDeps({ query: seamQuery() });
      await runPipeline(testConfig(), { ...withPr, itemTitle }, {}, deps);
      const name = String(cli.createEnvironment.mock.calls[0]![0]);
      expect(name.endsWith(' (demo seam)')).toBe(true);
      expect(name.length).toBeLessThanOrEqual(60);
      expect(name.startsWith('Demo #42 ')).toBe(true);
    }
  });

  test('the result carries the seam status', async () => {
    const proven = makeDeps({ query: seamQuery() });
    const result = await runPipeline(testConfig(), withPr, {}, proven.deps);
    expect(result.demoSeam).toEqual({ services: ['Ponto'], recipes: ['ponto-assisted-setup'], status: 'proven' });

    const derived = makeDeps({ query: seamQuery({ ...seamGenerate, recipes: ['nope'] }) });
    const other = await runPipeline(testConfig(), withPr, {}, derived.deps);
    expect(other.demoSeam).toEqual({ services: ['Ponto'], recipes: ['nope'], status: 'derived' });
  });

  test('validate and recording briefs of a seam item name the recipes', async () => {
    const query = seamQuery();
    const { deps } = makeDeps({ query });
    const result = await runPipeline(testConfig(), withPr, { mode: 'video' }, deps);
    expect(result.status).toBe('success');
    const validate = promptOf(query, 'validate');
    expect(validate).toContain('## Demo seam');
    expect(validate).toContain('ponto-assisted-setup');
    expect(validate).toContain('Ponto');
    const recording = promptOf(query, 'recording');
    expect(recording).toContain('## Recorder rules (demo seam)');
    expect(recording).toContain(PONTO_RECIPE.recorderRules);
  });

  test('a state file from before this change resumes as an item without seam', async () => {
    const { demoSeam: _s, services: _v, recipes: _r, ...legacyGenerate } = outputs.generate as Record<string, unknown>;
    const saved = {
      productKey: 'banking',
      generate: legacyGenerate,
      validate: outputs.validate,
      profileId: 'profile-1',
      envId: 'env-1',
      activated: true,
    } as PipelineState;
    const { deps } = makeDeps({ saved });
    const result = await runPipeline(testConfig(), context, { resume: true }, deps);
    expect(result.status).toBe('success');
    expect(deps.applyDemoSeam).not.toHaveBeenCalled();
    expect(deps.mainSource).not.toHaveBeenCalled();
    expect(deps.productSource).not.toHaveBeenCalled();
    expect(result.demoSeam).toBeUndefined();
  });
});

describe('runPipeline — the video again in another language', () => {
  const first: PipelineState = {
    generate: outputs.generate, validate: outputs.validate, profileId: 'base-29.0.0.0', envId: 'env-1',
    activated: true, recordingChecked: true, recordingNotes: ['Part 4 is left out.'], videoAttempted: true, mode: 'video',
  } as PipelineState;

  test('takes over script, PTE and recording, and gets an environment and a video of its own', async () => {
    const { deps, query, cli, store } = makeDeps({ saved: first });
    const config = testConfig();
    const result = await runPipeline(config, context, { variant: { language: 'da-DK' } }, deps);

    const own = itemPaths(config, 42, 'da-DK');
    expect(deps.seedVariant).toHaveBeenCalledWith(itemPaths(config, 42), own);
    // No script, no check and no recording of its own: deploy, then the narration, then the video.
    const stages = query.mock.calls.map((c) => (c[0].options.systemPrompt as { append: string }).append);
    expect(stages.map((s) => ['generate', 'validate', 'deploy', 'recording', 'localize'].find((n) => s.includes(`<${n}>`)))).toEqual(['deploy', 'localize']);
    expect(deps.checkRecording).not.toHaveBeenCalled();
    // The environment is the language's localization, named with the language.
    expect(cli.createEnvironment.mock.calls[0]![1]).toBe('dk-29.0.0.0');
    expect(cli.createEnvironment.mock.calls[0]![0]).toContain('da-DK');
    const video = (deps.makeVideo.mock.calls[0] as unknown[])[0] as { itemDir: string; config: AppConfig; symbolDirs: string[] };
    expect(video.itemDir).toBe(join(own.scriptPath, '..'));
    expect(video.config.videoLocale).toBe('da-DK');
    expect(video.symbolDirs[0]).toContain(join('42', 'da-DK', 'pte'));
    expect(result.status).toBe('success');
    expect(result.video?.ok).toBe(true);
    expect(result.scriptPath).toBe(own.scriptPath);
    // Its state is its own file; the first run's state is not written.
    expect([...store.keys()]).toEqual([own.statePath]);
    expect(store.get(own.statePath)!.narrationLanguages).toEqual(['da-DK']);
  });

  test('a pinned profile is for the configured localization only', async () => {
    const { deps, cli } = makeDeps({ saved: first });
    await runPipeline({ ...testConfig(), envProfileId: 'pinned' }, context, { variant: { language: 'da-DK' } }, deps);
    expect(cli.createEnvironment.mock.calls[0]![1]).toBe('dk-29.0.0.0');
  });

  test('without a checked recording of the first run there is nothing to record again', async () => {
    const { deps, cli } = makeDeps({ saved: { generate: outputs.generate } as PipelineState });
    const result = await runPipeline(testConfig(), context, { variant: { language: 'da-DK' } }, deps);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('no da-DK video');
    expect(deps.seedVariant).not.toHaveBeenCalled();
    expect(cli.createEnvironment).not.toHaveBeenCalled();
  });

  test('the first run tells its agent stages that other localizations follow', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, { mode: 'video', languages: ['da-DK'] }, deps);
    const prompts = query.mock.calls.map((c) => c[0].prompt as string);
    expect(prompts[0]).toContain('## The same demo is recorded on other localizations');
    expect(prompts[0]).toContain('dk (da-DK)');
    expect(prompts[1]).toContain('dk (da-DK)');
  });

  test('no further language, no such block', async () => {
    const { deps, query } = makeDeps();
    await runPipeline(testConfig(), context, { mode: 'video' }, deps);
    expect(query.mock.calls[0]![0].prompt).not.toContain('other localizations');
  });
});

describe('itemPaths', () => {
  test('a language has its own folder below the item folder', () => {
    const config = testConfig();
    const item = itemPaths(config, 42);
    const danish = itemPaths(config, 42, 'da-DK');
    expect(danish.scriptPath).toBe(join(item.scriptPath, '..', 'da-DK', 'recording-script.md'));
    expect(danish.statePath).toBe(join(item.statePath, '..', 'da-DK', 'pipeline-state.json'));
    expect(danish.ptePath).toBe(join(item.ptePath, '..', 'da-DK', 'pte'));
  });
});

describe('seedVariant', () => {
  test('copies script, recording, narration and the PTE, and leaves the symbol packages behind', () => {
    const root = mkdtempSync(join(tmpdir(), 'seed-'));
    const from = { scriptPath: join(root, '42', 'recording-script.md'), ptePath: join(root, '42', 'pte'), statePath: join(root, '42', 'pipeline-state.json') };
    const to = { scriptPath: join(root, '42', 'da-DK', 'recording-script.md'), ptePath: join(root, '42', 'da-DK', 'pte'), statePath: join(root, '42', 'da-DK', 'pipeline-state.json') };
    mkdirSync(join(from.ptePath, '.alpackages'), { recursive: true });
    mkdirSync(join(from.ptePath, 'src'), { recursive: true });
    writeFileSync(from.scriptPath, '# script');
    writeFileSync(from.statePath, '{}');
    writeFileSync(join(root, '42', 'recording.yml'), 'steps: []');
    writeFileSync(join(root, '42', 'narration.yml'), 'steps: {}');
    writeFileSync(join(root, '42', 'demo.mp4'), 'video');
    writeFileSync(join(from.ptePath, 'app.json'), '{}');
    writeFileSync(join(from.ptePath, 'src', 'Install.Codeunit.al'), 'codeunit');
    writeFileSync(join(from.ptePath, '.alpackages', 'Microsoft_Base Application.app'), 'w1 symbols');
    // What an earlier attempt left in the language's folder goes.
    mkdirSync(join(to.ptePath, '.alpackages'), { recursive: true });
    writeFileSync(join(to.ptePath, '.alpackages', 'stale.app'), 'old');

    seedVariant(from, to);

    const dir = join(root, '42', 'da-DK');
    // `.continia` makes the language's folder a workspace root of its own for the continia CLI:
    // its symbol packages must not land in the first run's PTE.
    expect(readdirSync(dir).sort()).toEqual(['.continia', 'narration.yml', 'pte', 'recording-script.md', 'recording.yml']);
    expect(readdirSync(to.ptePath).sort()).toEqual(['app.json', 'src']);
    expect(readFileSync(join(to.ptePath, 'src', 'Install.Codeunit.al'), 'utf-8')).toBe('codeunit');
    // The first run's own files are untouched.
    expect(readdirSync(join(from.ptePath, '.alpackages'))).toEqual(['Microsoft_Base Application.app']);
    rmSync(root, { recursive: true, force: true });
  });
});
