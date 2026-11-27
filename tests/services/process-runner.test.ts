import { describe, test, expect } from 'bun:test';
import { runProcess, spawnCommand } from '../../src/services/process-runner.ts';

describe('runProcess timeout', () => {
  test('kills a hanging process and reports timedOut', async () => {
    const started = Date.now();
    const result = await runProcess(['bun', '-e', 'setTimeout(() => {}, 60000)'], process.cwd(), undefined, 300);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test('fast process is not marked timedOut', async () => {
    const result = await runProcess(['bun', '-e', 'console.log("hi")'], process.cwd(), undefined, 30_000);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.trim()).toBe('hi');
    expect(result.exitCode).toBe(0);
  });
});

describe('process group', () => {
  test('wraps the command in setsid on POSIX so a timeout can kill grandchildren', () => {
    expect(spawnCommand(['pwsh', '-File', 'x.ps1'], 'linux')).toEqual(['setsid', 'pwsh', '-File', 'x.ps1']);
    expect(spawnCommand(['powershell', '-File', 'x.ps1'], 'win32')).toEqual(['powershell', '-File', 'x.ps1']);
  });

  test('a hanging grandchild holding the pipes does not block the timeout', async () => {
    const script = "Bun.spawn(['bun', '-e', 'setTimeout(() => {}, 60000)'], { stdout: 'inherit', stderr: 'inherit' }); setTimeout(() => {}, 60000)";
    const started = Date.now();
    const result = await runProcess(['bun', '-e', script], process.cwd(), undefined, 500);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);
});

describe('runProcess onLine', () => {
  test('streams stdout and stderr lines and still returns the full output', async () => {
    const lines: string[] = [];
    const result = await runProcess(
      ['bun', '-e', 'console.log("a"); console.error("b"); process.stdout.write("c")'],
      process.cwd(), undefined, 30_000, (l) => lines.push(l),
    );
    expect(lines.sort()).toEqual(['a', 'b', 'c']);
    expect(result.stdout).toBe('a\nc');
    expect(result.stderr.trim()).toBe('b');
  });

  test('without onLine nothing changes', async () => {
    const result = await runProcess(['bun', '-e', 'console.log("hi")'], process.cwd(), undefined, 30_000);
    expect(result.stdout.trim()).toBe('hi');
  });
});

