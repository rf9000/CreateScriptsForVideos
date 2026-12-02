import { describe, test, expect, mock } from 'bun:test';
import { createContiniaCli, waitForRunning, ContiniaCliError, TRANSIENT_CLI_ERROR, TRANSIENT_RETRY_DELAYS_MS } from '../../src/services/continia-cli.ts';
import type { ContiniaCli, EnvInfo, Exec, ExecResult } from '../../src/services/continia-cli.ts';
import { testConfig } from '../helpers/config.ts';

function execReturning(...results: Array<Partial<ExecResult>>) {
  let i = 0;
  return mock<Exec>(async () => {
    const r = results[Math.min(i++, results.length - 1)]!;
    return { exitCode: 0, stdout: '', stderr: '', ...r };
  });
}

describe('createContiniaCli', () => {
  test('passes the token via the environment, pins api-token auth, and appends --json', async () => {
    const exec = execReturning({ stdout: '{"id":"env-1"}' });
    const cli = createContiniaCli(testConfig({ continiaCliPath: '/opt/continia' }), exec);
    const id = await cli.createEnvironment('Demo #1', 'prof-1');
    expect(id).toBe('env-1');
    expect(exec.mock.calls[0]![0]).toEqual([
      '/opt/continia', '--auth-method', 'api-token',
      'env', 'create', '--name', 'Demo #1', '--profile', 'prof-1', '--json',
    ]);
    expect(exec.mock.calls[0]![2]['CONTINIA_API_TOKEN']).toBe('cont-token');
    expect(exec.mock.calls[0]![0]).not.toContain('cont-token');
  });

  test('azure-ad: pins the method and passes no token', async () => {
    const exec = execReturning({ stdout: '{"id":"env-1","status":"Running"}' });
    await createContiniaCli(testConfig({ continiaApiToken: 'stale', continiaAuthMethod: 'azure-ad' }), exec).getEnvironment('env-1');
    expect(exec.mock.calls[0]![0].slice(1, 3)).toEqual(['--auth-method', 'azure-ad']);
    expect(exec.mock.calls[0]![2]['CONTINIA_API_TOKEN']).toBe(process.env['CONTINIA_API_TOKEN']);
  });

  test('a 401 says which credential to renew', async () => {
    const exec = execReturning({ exitCode: 1, stderr: 'Error: GET https://x/profiles/bc_versions.json failed: 401' });
    const token = await createContiniaCli(testConfig(), exec).listProfileVersions().catch((e) => String(e));
    expect(token).toContain('renew CONTINIA_API_TOKEN');
    const ad = await createContiniaCli(testConfig({ continiaAuthMethod: 'azure-ad' }), exec).listProfileVersions().catch((e) => String(e));
    expect(ad).toContain('run `continia auth login`');
  });

  test('env start runs without --json', async () => {
    const exec = execReturning({ stdout: 'started' });
    await createContiniaCli(testConfig(), exec).startEnvironment('env-1');
    expect(exec.mock.calls[0]![0]).toEqual(['continia', '--auth-method', 'api-token', 'env', 'start', 'env-1']);
  });

  test('reads environment fields under alternative names', async () => {
    const exec = execReturning({
      stdout: '{"environmentId":"e9","description":"Demo","webClientUrl":"https://bc","state":"Draft"}',
    });
    const env = await createContiniaCli(testConfig(), exec).getEnvironment('e9');
    expect(env).toEqual({ id: 'e9', name: 'Demo', url: 'https://bc', status: 'Draft' });
  });

  test('names the keys it saw when a required field is missing', async () => {
    const exec = execReturning({ stdout: '{"foo":1}' });
    await expect(createContiniaCli(testConfig(), exec).getEnvironment('x')).rejects.toThrow(
      /environment id.*got keys foo/,
    );
  });

  test('throws with stderr on a non-zero exit', async () => {
    const exec = execReturning({ exitCode: 2, stderr: 'Error: 401' });
    await expect(createContiniaCli(testConfig(), exec).listApps('e1')).rejects.toThrow(
      'continia env apps e1 --all exited 2: Error: 401',
    );
  });

  test('never echoes stdout of env users in errors', async () => {
    const exec = execReturning({ exitCode: 0, stdout: 'password=hunter2 not json' });
    const err = await createContiniaCli(testConfig(), exec).getUsers('e1').catch((e) => e);
    expect(err).toBeInstanceOf(ContiniaCliError);
    expect(String(err)).not.toContain('hunter2');
  });

  test('install-by-id asks for an exact version when one is given', async () => {
    const exec = execReturning({ stdout: '{"installed":true}' });
    await createContiniaCli(testConfig(), exec).installAppById('e1', 'app', '30.0.0.0');
    expect(exec.mock.calls[0]![0].slice(-7)).toEqual(['deps', 'install-by-id', 'e1', 'app', '--app-version', '30.0.0.0', '--json']);
  });

  test('parses install-by-id results', async () => {
    const exec = execReturning({ stdout: '{"installed":false,"reasonCode":"not-found"}' });
    const result = await createContiniaCli(testConfig(), exec).installAppById('e1', 'app');
    expect(result).toEqual({ installed: false, alreadyPresent: false, reasonCode: 'not-found' });
  });

  test('listApps asks BC for all apps (DemoPortal omits dev-published PTEs)', async () => {
    const exec = execReturning({ stdout: '[]' });
    await createContiniaCli(testConfig(), exec).listApps('e1');
    expect(exec.mock.calls[0]![0]).toEqual(['continia', '--auth-method', 'api-token', 'env', 'apps', 'e1', '--all', '--json']);
  });

  test('accepts wrapped arrays for apps and users', async () => {
    const exec = execReturning(
      { stdout: '{"apps":[{"name":"Continia Demo Data - X","publisher":"P","version":"1.0.0.0"}]}' },
      { stdout: '[{"userName":"ADMIN","password":"pw"}]' },
    );
    const cli = createContiniaCli(testConfig(), exec);
    expect(await cli.listApps('e1')).toEqual([
      { name: 'Continia Demo Data - X', publisher: 'P', version: '1.0.0.0' },
    ]);
    expect(await cli.getUsers('e1')).toEqual([{ username: 'ADMIN', password: 'pw' }]);
  });
});

describe('profiles', () => {
  test('parses versions and profile rows as the CLI returns them', async () => {
    const exec = execReturning(
      { stdout: '["28.5.0.0","29.0.0.0"]' },
      {
        stdout: JSON.stringify([
          { id: 'p1', bcVersion: '29.0.0.0', buildVersion: 'x', localization: 'dk', description: 'DK Business Central 29.0', platform: 'y', isEnabled: true },
          { id: 'p2', bcVersion: '29.0.0.0', localization: 'base', description: 'BASE', isEnabled: false },
        ]),
      },
    );
    const cli = createContiniaCli(testConfig(), exec);
    expect(await cli.listProfileVersions()).toEqual(['28.5.0.0', '29.0.0.0']);
    expect(await cli.listProfiles('29.0.0.0')).toEqual([
      { id: 'p1', bcVersion: '29.0.0.0', localization: 'dk', description: 'DK Business Central 29.0', isEnabled: true },
      { id: 'p2', bcVersion: '29.0.0.0', localization: 'base', description: 'BASE', isEnabled: false },
    ]);
    expect(exec.mock.calls[1]![0]).toContain('--bc-version');
  });
});

describe('waitForRunning', () => {
  function fakeCli(statuses: string[]): ContiniaCli & { startEnvironment: ReturnType<typeof mock> } {
    let i = 0;
    return {
      listProfileVersions: mock(async () => []),
      listProfiles: mock(async () => []),
      createEnvironment: mock(async () => 'e1'),
      startEnvironment: mock(async () => {}),
      getEnvironment: mock(async (): Promise<EnvInfo> => ({
        id: 'e1', name: 'n', url: 'u', status: statuses[Math.min(i++, statuses.length - 1)]!,
      })),
      installAppById: mock(async () => ({ installed: true, alreadyPresent: false })),
      installDependencies: mock(async () => {}),
      previewDependencies: mock(async () => []),
      downloadSymbols: mock(async () => {}),
      deployApp: mock(async () => []),
      listApps: mock(async () => []),
      getUsers: mock(async () => []),
    };
  }

  function clock() {
    let t = 0;
    return { sleep: mock(async (ms: number) => { t += ms; }), now: () => t };
  }

  test('starts a Draft environment once and returns when Running', async () => {
    const cli = fakeCli(['Draft', 'Starting', 'Starting', 'Running']);
    const env = await waitForRunning(cli, 'e1', 60_000, 1_000, clock());
    expect(env.status).toBe('Running');
    expect(cli.startEnvironment).toHaveBeenCalledTimes(1);
  });

  test('does not start an environment that is already starting', async () => {
    const cli = fakeCli(['Creating', 'Running']);
    await waitForRunning(cli, 'e1', 60_000, 1_000, clock());
    expect(cli.startEnvironment).not.toHaveBeenCalled();
  });

  test('throws on a failed status', async () => {
    const cli = fakeCli(['Failed']);
    await expect(waitForRunning(cli, 'e1', 60_000, 1_000, clock())).rejects.toThrow('status Failed');
  });

  test('throws after the timeout', async () => {
    const cli = fakeCli(['Creating']);
    await expect(waitForRunning(cli, 'e1', 5_000, 1_000, clock())).rejects.toThrow(
      'not Running after 0 min (last status Creating)',
    );
  });
});

describe('installDependencies', () => {
  test('runs deps install from the given folder with the app folder relative to it', async () => {
    const exec = execReturning({ stdout: 'done' });
    await createContiniaCli(testConfig(), exec).installDependencies('e1', 'banking-w1', '/repos/banking');
    expect(exec.mock.calls[0]![0]).toEqual(['continia', '--auth-method', 'api-token', 'deps', 'install', 'e1', 'banking-w1']);
    expect(exec.mock.calls[0]![3]).toBe('/repos/banking');
  });
});

describe('building from source', () => {
  const head = ['continia', '--auth-method', 'api-token'];

  test('previewDependencies runs a dry run and returns the app names', async () => {
    const exec = execReturning({ stdout: '{"skipped":[],"wouldInstall":["Base A","Base B",7]}' });
    const names = await createContiniaCli(testConfig(), exec).previewDependencies('e1', 'banking-w1', '/repos/banking');
    expect(names).toEqual(['Base A', 'Base B']);
    expect(exec.mock.calls[0]![0]).toEqual([...head, 'deps', 'install', 'e1', 'banking-w1', '--dry-run', '--json']);
    expect(exec.mock.calls[0]![3]).toBe('/repos/banking');
  });

  test('previewDependencies returns nothing when the dry run lists nothing', async () => {
    const exec = execReturning({ stdout: '{"skipped":[]}' });
    expect(await createContiniaCli(testConfig(), exec).previewDependencies('e1', 'a', '/r')).toEqual([]);
  });

  test('downloadSymbols runs deps download from the given folder', async () => {
    const exec = execReturning({ stdout: '{}' });
    await createContiniaCli(testConfig(), exec).downloadSymbols('e1', 'banking-w1', '/repos/banking');
    expect(exec.mock.calls[0]![0]).toEqual([...head, 'deps', 'download', 'e1', 'banking-w1', '--json']);
    expect(exec.mock.calls[0]![3]).toBe('/repos/banking');
  });

  test('deployApp passes the absolute app dir, the ruleset and the flags, never workspace-root or with-deps', async () => {
    const exec = execReturning({ stdout: '[{"app":"A","compiled":true,"published":true}]' });
    // A fixed clock: the timeout handed on is the time left to the deadline.
    const rows = await createContiniaCli(testConfig(), exec, { now: () => 0 }).deployApp('e1', '/wt/app', {
      cwd: '/wt', ruleset: '/wt/.cli-ruleset.json', unpublishDependents: true, timeoutMs: 1234,
    });
    expect(rows).toEqual([{ app: 'A', compiled: true, published: true }]);
    const argv = exec.mock.calls[0]![0];
    expect(argv).toEqual([
      ...head, 'deploy', 'e1', '/wt/app', '--ruleset', '/wt/.cli-ruleset.json',
      '--unpublish-dependents', '--allow-downgrade', '--json',
    ]);
    expect(argv).not.toContain('--workspace-root');
    expect(argv).not.toContain('--with-deps');
    expect(exec.mock.calls[0]![1]).toBe(1234);
    expect(exec.mock.calls[0]![3]).toBe('/wt');
  });

  test('deployApp without options adds only the downgrade flag', async () => {
    const exec = execReturning({ stdout: '[]' });
    await createContiniaCli(testConfig(), exec).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(exec.mock.calls[0]![0]).toEqual([...head, 'deploy', 'e1', '/wt/app', '--allow-downgrade', '--json']);
  });

  test('deployApp returns the rows of a failed deploy (exit 1 with a JSON array)', async () => {
    const exec = execReturning({
      exitCode: 1,
      stdout: '[{"app":"A","compiled":false,"published":false,"code":"compile-failed","error":"AL0118"}]',
    });
    const rows = await createContiniaCli(testConfig(), exec).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(rows).toEqual([{ app: 'A', compiled: false, published: false, code: 'compile-failed', error: 'AL0118' }]);
  });

  test('deployApp turns a single error object into one failed row', async () => {
    const exec = execReturning({ exitCode: 1, stdout: '{"code":"symbol-fetch-failed","error":"x"}' });
    const rows = await createContiniaCli(testConfig(), exec).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(rows).toEqual([{ app: '/wt/app', compiled: false, published: false, code: 'symbol-fetch-failed', error: 'x' }]);
  });

  test('deployApp reads the nested run-level error shape too', async () => {
    const exec = execReturning({ exitCode: 1, stdout: '{"success":false,"error":{"code":"no-app","message":"No app.json"}}' });
    const rows = await createContiniaCli(testConfig(), exec).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(rows).toEqual([{ app: '/wt/app', compiled: false, published: false, code: 'no-app', error: 'No app.json' }]);
  });

  test('deployApp throws when the exit is non-zero and stdout has no JSON', async () => {
    const exec = execReturning({ exitCode: 1, stdout: 'boom', stderr: 'crashed' });
    const err = await createContiniaCli(testConfig(), exec).deployApp('e1', '/wt/app', { cwd: '/wt' }).catch((e) => e);
    expect(err).toBeInstanceOf(ContiniaCliError);
    expect(String(err)).toContain('exited 1');
    expect(String(err)).toContain('crashed');
  });

  test('deployApp throws when a zero exit has no usable JSON', async () => {
    const exec = execReturning({ stdout: 'not json' });
    await expect(createContiniaCli(testConfig(), exec).deployApp('e1', '/wt/app', { cwd: '/wt' })).rejects.toThrow(ContiniaCliError);
  });
});

describe('transient retries on a fresh environment', () => {
  const unavailable = { exitCode: 1, stderr: 'GET https://x/symbols failed: 503 Service Temporarily Unavailable' };
  const fast = { transientRetryDelaysMs: [0, 0, 0] };
  const deployOk = { stdout: '[{"app":"A","compiled":true,"published":true}]' };

  test('previewDependencies succeeds on the second attempt', async () => {
    const exec = execReturning(unavailable, { stdout: '{"wouldInstall":["X"]}' });
    expect(await createContiniaCli(testConfig(), exec, fast).previewDependencies('e1', 'a', '/r')).toEqual(['X']);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('downloadSymbols succeeds on the second attempt', async () => {
    const exec = execReturning({ exitCode: 1, stderr: 'request timed out after 120000ms' }, { stdout: '{}' });
    await createContiniaCli(testConfig(), exec, fast).downloadSymbols('e1', 'a', '/r');
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('deployApp repeats a deploy whose only failures are transient symbol fetches', async () => {
    const exec = execReturning(
      { exitCode: 1, stdout: '[{"app":"A","compiled":false,"published":false,"code":"symbol-fetch-failed","error":"503 Service Unavailable"}]' },
      deployOk,
    );
    const rows = await createContiniaCli(testConfig(), exec, fast).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(rows).toEqual([{ app: 'A', compiled: true, published: true }]);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('deployApp repeats a transient error thrown before any JSON', async () => {
    const exec = execReturning({ exitCode: 1, stdout: '', stderr: 'Bad Gateway' }, deployOk);
    await createContiniaCli(testConfig(), exec, fast).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('a non-transient failure is not retried', async () => {
    const compileFailed = execReturning({
      exitCode: 1,
      stdout: '[{"app":"A","compiled":false,"published":false,"code":"compile-failed","error":"AL0118 at 503"}]',
    });
    const rows = await createContiniaCli(testConfig(), compileFailed, fast).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(rows[0]!.code).toBe('compile-failed');
    expect(compileFailed).toHaveBeenCalledTimes(1);

    const notFound = execReturning({ exitCode: 1, stderr: 'app not found' });
    await expect(createContiniaCli(testConfig(), notFound, fast).downloadSymbols('e1', 'a', '/r')).rejects.toThrow('app not found');
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  test('attempts are capped: one plus one per delay, then the last failure stands', async () => {
    const exec = execReturning(unavailable);
    await expect(createContiniaCli(testConfig(), exec, fast).previewDependencies('e1', 'a', '/r')).rejects.toThrow('503');
    expect(exec).toHaveBeenCalledTimes(4);

    const rowsExec = execReturning({
      exitCode: 1,
      stdout: '[{"app":"A","compiled":false,"published":false,"code":"symbol-fetch-failed","error":"timed out"}]',
    });
    const rows = await createContiniaCli(testConfig(), rowsExec, fast).deployApp('e1', '/wt/app', { cwd: '/wt' });
    expect(rows[0]!.code).toBe('symbol-fetch-failed');
    expect(rowsExec).toHaveBeenCalledTimes(4);
  });

  test('a status code is transient only as a number of its own, not inside an id or a source position', () => {
    for (const text of ['503 Service Temporarily Unavailable', 'HTTP 502', 'status code 504.', 'failed (503)', 'request timed out']) {
      expect(TRANSIENT_CLI_ERROR.test(text)).toBe(true);
    }
    for (const text of [
      'environment 4deb5031-2979-4c92-845e-af5045024015 is not running',
      'X.al(502,28): error AL0132: no definition',
      'X.al(12,503): error AL0132: no definition',
      'took 15023 ms',
    ]) {
      expect(TRANSIENT_CLI_ERROR.test(text)).toBe(false);
    }
  });

  test('an error that only names an environment id with 503 in it is not retried', async () => {
    const exec = execReturning({ exitCode: 1, stderr: 'environment a5031e02-0000-4000-8000-000000000000 not found' });
    await expect(createContiniaCli(testConfig(), exec, fast).downloadSymbols('e1', 'a', '/r')).rejects.toThrow('not found');
    expect(exec).toHaveBeenCalledTimes(1);
  });

  test('deployApp spends its timeout once: a retry gets what is left, and none starts past the deadline', async () => {
    let clock = 0;
    const timeouts: number[] = [];
    const exec = mock(async (_cmd: string[], timeoutMs: number) => {
      timeouts.push(timeoutMs);
      clock += 50_000;
      return {
        exitCode: 1,
        stdout: '[{"app":"A","compiled":false,"published":false,"code":"symbol-fetch-failed","error":"503 Service Unavailable"}]',
        stderr: '',
      };
    });
    const slept: number[] = [];
    const cli = createContiniaCli(testConfig(), exec, {
      now: () => clock,
      sleep: async (ms: number) => {
        slept.push(ms);
        clock += ms;
      },
    });
    const rows = await cli.deployApp('e1', '/wt/app', { cwd: '/wt', timeoutMs: 100_000 });
    expect(rows[0]!.code).toBe('symbol-fetch-failed');
    expect(timeouts).toEqual([100_000, 20_000]);
    expect(slept).toEqual([30_000]);
  });

  test('the default backoff is agent-tester\'s', () => {
    expect(TRANSIENT_RETRY_DELAYS_MS).toEqual([30_000, 60_000, 120_000]);
  });
});

describe('installDependencies retries', () => {
  const timeout = { exitCode: 1, stderr: 'Error installing Continia Banking - Import | Request to https://x/apps.json timed out after 120000ms' };

  test('retries a catalogue timeout and succeeds', async () => {
    const exec = execReturning(timeout, { stdout: 'done' });
    await createContiniaCli(testConfig(), exec, { retryDelayMs: 0 }).installDependencies('e1', 'banking-w1', '/r');
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('gives up after three timeouts', async () => {
    const exec = execReturning(timeout);
    await expect(createContiniaCli(testConfig(), exec, { retryDelayMs: 0 }).installDependencies('e1', 'banking-w1', '/r')).rejects.toThrow('timed out');
    expect(exec).toHaveBeenCalledTimes(3);
  });

  test('does not retry other errors', async () => {
    const exec = execReturning({ exitCode: 1, stderr: 'app not found' });
    await expect(createContiniaCli(testConfig(), exec, { retryDelayMs: 0 }).installDependencies('e1', 'banking-w1', '/r')).rejects.toThrow('app not found');
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
