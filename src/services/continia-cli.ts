import type { AppConfig } from '../types/index.ts';

/**
 * Typed wrapper over `continia.exe --json` for the deterministic pipeline
 * stages (provision, activate, verify, credentials). Field names in the CLI's
 * JSON are read leniently: the wrapper accepts the known spellings and fails
 * with the raw keys listed when none match, so a CLI change is easy to spot.
 */

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type Exec = (
  cmd: string[],
  timeoutMs: number,
  env: Record<string, string | undefined>,
  cwd?: string,
) => Promise<ExecResult>;

export class ContiniaCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContiniaCliError';
  }
}

export interface EnvInfo {
  id: string;
  name: string;
  url: string;
  status: string;
}

export interface InstallResult {
  installed: boolean;
  alreadyPresent: boolean;
  reasonCode?: string;
}

export interface InstalledApp {
  name: string;
  publisher: string;
  version: string;
}

export interface EnvUser {
  username: string;
  password: string;
}

/** One row of `continia env profiles list --bc-version <v> --json`. */
export interface EnvProfile {
  id: string;
  bcVersion: string;
  localization: string;
  description: string;
  isEnabled: boolean;
}

/** One app's row of `continia deploy --json`. `code` is the field to branch on; `error` is free prose. */
export interface DeployAppResult {
  app: string;
  compiled: boolean;
  published: boolean;
  code?: string;
  error?: string;
}

export interface DeployAppOptions {
  cwd: string;
  /** Absolute path of the rule set the app is compiled with. */
  ruleset?: string;
  unpublishDependents?: boolean;
  timeoutMs?: number;
}

export interface ContiniaCli {
  listProfileVersions(): Promise<string[]>;
  listProfiles(bcVersion: string): Promise<EnvProfile[]>;
  createEnvironment(name: string, profileId: string): Promise<string>;
  startEnvironment(envId: string): Promise<void>;
  getEnvironment(envId: string): Promise<EnvInfo>;
  /** `version` asks for that exact app version; without it the CLI takes the best match for the environment. */
  installAppById(envId: string, appId: string, version?: string): Promise<InstallResult>;
  /** Install an app's direct dependencies on the env; `appDir` is relative to `cwd`. */
  installDependencies(envId: string, appDir: string, cwd: string): Promise<void>;
  /** Names of the apps `installDependencies` would install (dry run); `appDir` is relative to `cwd`. */
  previewDependencies(envId: string, appDir: string, cwd: string): Promise<string[]>;
  /** Download the symbol packages an app compiles against; `appDir` is relative to `cwd`. */
  downloadSymbols(envId: string, appDir: string, cwd: string): Promise<void>;
  /**
   * Compile one app from source and publish it. A failed deploy is a result (rows with
   * `compiled`/`published` false), not an error; only an exit without usable JSON throws.
   */
  deployApp(envId: string, appDirAbs: string, opts: DeployAppOptions): Promise<DeployAppResult[]>;
  listApps(envId: string): Promise<InstalledApp[]>;
  getUsers(envId: string): Promise<EnvUser[]>;
}

const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

const defaultExec: Exec = async (cmd, timeoutMs, env, cwd) => {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs, env, ...(cwd ? { cwd } : {}) });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

type Json = Record<string, unknown>;

function pickString(obj: Json, keys: string[], what: string): string {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.length > 0) return value;
    if (typeof value === 'number') return String(value);
  }
  throw new ContiniaCliError(
    `continia JSON has no ${what} (tried ${keys.join(', ')}; got keys ${Object.keys(obj).join(', ')})`,
  );
}

function optionalString(obj: Json, keys: string[]): string {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
  }
  return '';
}

/** Accept a bare array or an object wrapping one under a known key. */
function asArray(value: unknown, keys: string[]): Json[] {
  if (Array.isArray(value)) return value as Json[];
  if (value && typeof value === 'object') {
    for (const key of keys) {
      const inner = (value as Json)[key];
      if (Array.isArray(inner)) return inner as Json[];
    }
  }
  throw new ContiniaCliError(`expected a JSON array from continia (or an object with ${keys.join('/')})`);
}

function asObject(value: unknown): Json {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Json;
  throw new ContiniaCliError('expected a JSON object from continia');
}

function toDeployRow(row: Json): DeployAppResult {
  const code = optionalString(row, ['code']);
  const error = optionalString(row, ['error']);
  return {
    app: optionalString(row, ['app']) || '(unknown app)',
    compiled: row['compiled'] === true,
    published: row['published'] === true,
    ...(code ? { code } : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * DemoPortal faults that say nothing about the call or the code: an HTTP timeout inside the CLI, a 5xx
 * from the gateway, a dropped socket. Freshly booted environments answer this way for a while.
 * agent-tester's TRANSIENT_CLI_ERROR, except that a status code counts only as a number of its own:
 * 503 inside an environment id or a source position (`X.al(502,28)`) says nothing about the gateway.
 */
export const TRANSIENT_CLI_ERROR =
  /timed out|(?<![\w.,-])50[234](?![\w,-]|\.\d)|Service (Temporarily )?Unavailable|Bad Gateway|Gateway Time-?out|ECONNRESET|ETIMEDOUT|socket hang up/i;

/** Backoff for transient retries: long enough for a waking environment to start serving. */
export const TRANSIENT_RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000];

/** DemoPortal's catalogue sometimes times out on one app; a rerun skips the apps already installed. */
const DEPS_ATTEMPTS = 3;
const DEPS_RETRY_DELAY_MS = 15_000;

export function createContiniaCli(
  config: AppConfig,
  exec: Exec = defaultExec,
  opts: {
    retryDelayMs?: number;
    transientRetryDelaysMs?: readonly number[];
    /** Test overrides for the clock and the wait behind a deploy's deadline. */
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): ContiniaCli {
  const retryDelayMs = opts.retryDelayMs ?? DEPS_RETRY_DELAY_MS;
  const transientRetryDelaysMs = opts.transientRetryDelaysMs ?? TRANSIENT_RETRY_DELAYS_MS;
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));

  /**
   * Retries a call whose failure matched TRANSIENT_CLI_ERROR, or whose result `isTransientResult` calls
   * transient. Only around calls that are safe to repeat: a dry run, a symbol download and a
   * deploy that never got past symbol fetch. Ported from agent-tester's withTransientRetry.
   * With a `deadline` (clock time), no retry starts that the wait before it would carry past it:
   * the last failure stands instead.
   */
  async function withTransientRetry<T>(
    call: () => Promise<T>,
    isTransientResult?: (value: T) => boolean,
    deadline?: number,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let value: T | undefined;
      let error: unknown;
      try {
        value = await call();
        if (!isTransientResult?.(value)) return value;
      } catch (err) {
        if (!(err instanceof ContiniaCliError) || !TRANSIENT_CLI_ERROR.test(err.message)) throw err;
        error = err;
      }
      const delay = transientRetryDelaysMs[attempt];
      if (delay === undefined || (deadline !== undefined && now() + delay >= deadline)) {
        if (error !== undefined) throw error;
        return value as T;
      }
      await sleep(delay);
    }
  }

  /** Spawn one command and hand back the raw result, whatever the exit code. */
  async function spawnRaw(args: string[], json: boolean, cwd?: string, timeoutMs = COMMAND_TIMEOUT_MS): Promise<ExecResult> {
    const cmd = [
      config.continiaCliPath,
      // The method is pinned so a VS Code setting can't win. The token travels in the
      // environment (not argv, which shows in process listings).
      '--auth-method', config.continiaAuthMethod,
      ...args,
      ...(json ? ['--json'] : []),
    ];
    const env = config.continiaAuthMethod === 'api-token'
      ? { ...process.env, CONTINIA_API_TOKEN: config.continiaApiToken }
      : process.env;
    return exec(cmd, timeoutMs, env, cwd);
  }

  /** Run one command. `secret` keeps stdout out of error messages (passwords). */
  async function run(args: string[], opts: { json?: boolean; secret?: boolean; cwd?: string } = {}): Promise<unknown> {
    const json = opts.json ?? true;
    const label = `continia ${args.join(' ')}`;
    const result = await spawnRaw(args, json, opts.cwd);
    if (result.exitCode !== 0) {
      const detail = (result.stderr.trim() || (opts.secret ? '' : result.stdout.trim())).slice(0, 500);
      const hint = /\b401\b/.test(detail)
        ? config.continiaAuthMethod === 'api-token'
          ? ' (DemoPortal rejected the API token: renew CONTINIA_API_TOKEN, or switch to CONTINIA_AUTH_METHOD=azure-ad)'
          : ' (DemoPortal rejected the Azure AD session: run `continia auth login` in the container)'
        : '';
      throw new ContiniaCliError(`${label} exited ${result.exitCode}: ${detail}${hint}`);
    }
    if (!json) return undefined;
    try {
      return JSON.parse(result.stdout);
    } catch {
      const preview = opts.secret ? '' : `: ${result.stdout.slice(0, 200)}`;
      throw new ContiniaCliError(`${label} returned non-JSON output${preview}`);
    }
  }

  async function deployOnce(envId: string, appDirAbs: string, opts: DeployAppOptions): Promise<DeployAppResult[]> {
    // Naming one absolute app dir scopes the run to that app. Never --workspace-root (the
    // CLI joins the app path onto it) and never --with-deps (recompiles dependencies).
    // --allow-downgrade lets a branch build replace a higher baseline version.
    const args = [
      'deploy', envId, appDirAbs,
      ...(opts.ruleset ? ['--ruleset', opts.ruleset] : []),
      ...(opts.unpublishDependents ? ['--unpublish-dependents'] : []),
      '--allow-downgrade',
    ];
    const label = `continia ${args.join(' ')}`;
    // The CLI exits 1 on a failed deploy but still writes the failure JSON to stdout.
    const result = await spawnRaw(args, true, opts.cwd, opts.timeoutMs);
    let raw: unknown;
    try {
      raw = JSON.parse(result.stdout);
    } catch {
      const detail = (result.stderr.trim() || result.stdout.trim()).slice(0, 500);
      throw new ContiniaCliError(
        result.exitCode !== 0
          ? `${label} exited ${result.exitCode}: ${detail}`
          : `${label} returned non-JSON output: ${result.stdout.slice(0, 200)}`,
      );
    }
    if (Array.isArray(raw)) {
      return raw.map((row) => toDeployRow(asObject(row)));
    }
    // A run that never reached the per-app loop emits one error object instead of an array.
    const obj = asObject(raw);
    const nested = obj['error'] && typeof obj['error'] === 'object' ? (obj['error'] as Json) : undefined;
    const code = optionalString(nested ?? obj, ['code']);
    const message = nested
      ? optionalString(nested, ['message'])
      : optionalString(obj, ['error', 'message']);
    return [{
      app: appDirAbs,
      compiled: false,
      published: false,
      ...(code ? { code } : {}),
      error: message || result.stderr.trim() || 'deploy failed without a message',
    }];
  }

  function toEnvInfo(raw: unknown): EnvInfo {
    const obj = asObject(raw);
    return {
      id: pickString(obj, ['id', 'environmentId', 'envId'], 'environment id'),
      name: optionalString(obj, ['name', 'description', 'displayName']),
      url: optionalString(obj, ['url', 'webClientUrl', 'clientUrl', 'webClient']),
      status: optionalString(obj, ['status', 'state']),
    };
  }

  return {
    async listProfileVersions() {
      const raw = await run(['env', 'profiles', 'versions']);
      if (!Array.isArray(raw)) throw new ContiniaCliError('env profiles versions did not return an array');
      return raw.filter((v): v is string => typeof v === 'string');
    },

    async listProfiles(bcVersion) {
      const rows = asArray(await run(['env', 'profiles', 'list', '--bc-version', bcVersion]), ['profiles']);
      return rows.map((row) => ({
        id: pickString(row, ['id', 'profileId'], 'profile id'),
        bcVersion: optionalString(row, ['bcVersion']),
        localization: optionalString(row, ['localization']),
        description: optionalString(row, ['description', 'name']),
        isEnabled: row['isEnabled'] !== false,
      }));
    },

    async createEnvironment(name, profileId) {
      const raw = await run(['env', 'create', '--name', name, '--profile', profileId]);
      return toEnvInfo(raw).id;
    },

    async startEnvironment(envId) {
      await run(['env', 'start', envId], { json: false });
    },

    async getEnvironment(envId) {
      return toEnvInfo(await run(['env', 'get', envId]));
    },

    async installAppById(envId, appId, version) {
      const obj = asObject(await run(['deps', 'install-by-id', envId, appId, ...(version ? ['--app-version', version] : [])]));
      return {
        installed: obj['installed'] === true,
        alreadyPresent: obj['alreadyPresent'] === true,
        ...(typeof obj['reasonCode'] === 'string' ? { reasonCode: obj['reasonCode'] } : {}),
      };
    },

    async installDependencies(envId, appDir, cwd) {
      // The CLI finds apps relative to the current directory and rejects some absolute paths.
      for (let attempt = 1; ; attempt++) {
        try {
          await run(['deps', 'install', envId, appDir], { json: false, cwd });
          return;
        } catch (err) {
          if (attempt >= DEPS_ATTEMPTS || !/timed out/i.test(String(err))) throw err;
          await Bun.sleep(retryDelayMs);
        }
      }
    },

    async previewDependencies(envId, appDir, cwd) {
      const raw = await withTransientRetry(() => run(['deps', 'install', envId, appDir, '--dry-run'], { cwd }));
      const would = asObject(raw)['wouldInstall'];
      return Array.isArray(would) ? would.filter((n): n is string => typeof n === 'string') : [];
    },

    async downloadSymbols(envId, appDir, cwd) {
      await withTransientRetry(() => run(['deps', 'download', envId, appDir], { cwd }));
    },

    async deployApp(envId, appDirAbs, opts) {
      // A deploy whose only failures are symbol fetches the environment answered with a transient error
      // never compiled or published anything, so repeating it is safe. Any other red row is a real result.
      // `timeoutMs` is the budget for all attempts together: each one gets what is left of it.
      const deadline = opts.timeoutMs === undefined ? undefined : now() + opts.timeoutMs;
      return withTransientRetry(
        () => deployOnce(envId, appDirAbs, deadline === undefined ? opts : { ...opts, timeoutMs: Math.max(1, deadline - now()) }),
        (rows) => {
          const failed = rows.filter((r) => !(r.compiled && r.published));
          return (
            failed.length > 0 &&
            failed.every((r) => r.code === 'symbol-fetch-failed' && TRANSIENT_CLI_ERROR.test(String(r.error ?? '')))
          );
        },
        deadline,
      );
    },

    async listApps(envId) {
      const rows = asArray(await run(['env', 'apps', envId, '--all']), ['apps', 'items', 'value']);
      return rows.map((row) => ({
        name: optionalString(row, ['name', 'displayName']),
        publisher: optionalString(row, ['publisher']),
        version: optionalString(row, ['version']),
      }));
    },

    async getUsers(envId) {
      const rows = asArray(await run(['env', 'users', envId], { secret: true }), ['users', 'items', 'value']);
      return rows.map((row) => ({
        username: pickString(row, ['username', 'userName', 'name', 'user'], 'username'),
        password: optionalString(row, ['password', 'pwd']),
      }));
    },
  };
}

export interface WaitDeps {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const defaultWaitDeps: WaitDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

const FAILED_STATUSES = new Set(['failed', 'error', 'deleted']);
const STARTABLE_STATUSES = new Set(['draft', 'stopped']);

/**
 * Start the environment if it is not already starting, then poll until it is
 * Running. Throws on a failed status or when `timeoutMs` passes.
 */
export async function waitForRunning(
  cli: ContiniaCli,
  envId: string,
  timeoutMs: number,
  pollMs = 10_000,
  deps: WaitDeps = defaultWaitDeps,
): Promise<EnvInfo> {
  const deadline = deps.now() + timeoutMs;
  let started = false;
  for (;;) {
    const env = await cli.getEnvironment(envId);
    const status = env.status.toLowerCase();
    if (status === 'running') return env;
    if (FAILED_STATUSES.has(status)) {
      throw new ContiniaCliError(`environment ${envId} entered status ${env.status}`);
    }
    if (!started && STARTABLE_STATUSES.has(status)) {
      await cli.startEnvironment(envId);
      started = true;
    }
    if (deps.now() >= deadline) {
      throw new ContiniaCliError(
        `environment ${envId} not Running after ${Math.round(timeoutMs / 60_000)} min (last status ${env.status || 'unknown'})`,
      );
    }
    await deps.sleep(pollMs);
  }
}
