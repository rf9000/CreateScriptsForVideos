import { describe, test, expect } from 'bun:test';
import { createControlHandler, startControlServer } from '../../src/server/control.ts';
import type { DemoPortalSession, SignInLogin } from '../../src/services/demoportal-auth.ts';

function fakeSession(): DemoPortalSession {
  const login: SignInLogin = {
    state: 'waiting', userCode: 'ABC123', verificationUri: 'https://microsoft.com/devicelogin',
    startedBy: '', startedAt: 'now', endedAt: null, account: null, error: null,
  };
  let started = false;
  const session: DemoPortalSession = {
    status: () => ({ needed: true, reason: 'not signed in', checkedAt: null, login: started ? login : null }),
    peek: async () => {},
    ensure: async () => false,
    startLogin: async (by) => {
      started = true;
      login.startedBy = by;
      return session.status();
    },
  };
  return session;
}

const body = async (res: Response) => (await res.json()) as any;

describe('control API', () => {
  test('GET /status carries the sign-in state', async () => {
    const handler = createControlHandler({ demoPortal: fakeSession() });
    const res = await handler(new Request('http://x/status'));
    expect(res.status).toBe(200);
    expect((await body(res)).signIn).toEqual({ needed: true, reason: 'not signed in', checkedAt: null, login: null });
  });

  test('without a session (api-token) /status has signIn null and POST /signin answers 409', async () => {
    const handler = createControlHandler({});
    expect((await body(await handler(new Request('http://x/status')))).signIn).toBeNull();
    const res = await handler(new Request('http://x/signin', { method: 'POST' }));
    expect(res.status).toBe(409);
    expect((await body(res)).error).toContain('api-token');
  });

  test('POST /signin starts the sign-in as the dashboard user and returns the code', async () => {
    const handler = createControlHandler({ demoPortal: fakeSession() });
    const res = await handler(new Request('http://x/signin', { method: 'POST', headers: { 'x-remote-user': 'someone@example.com' } }));
    expect(res.status).toBe(200);
    expect((await body(res)).signIn.login).toMatchObject({ userCode: 'ABC123', startedBy: 'someone@example.com' });
    expect((await body(await handler(new Request('http://x/status')))).signIn.login).toMatchObject({ state: 'waiting' });
  });

  test('POST /signin without X-Remote-User records "unknown"', async () => {
    const handler = createControlHandler({ demoPortal: fakeSession() });
    const res = await handler(new Request('http://x/signin', { method: 'POST' }));
    expect((await body(res)).signIn.login.startedBy).toBe('unknown');
  });

  test('other paths and methods answer 404', async () => {
    const handler = createControlHandler({ demoPortal: fakeSession() });
    expect((await handler(new Request('http://x/queue', { method: 'POST' }))).status).toBe(404);
    expect((await handler(new Request('http://x/signin'))).status).toBe(404);
  });

  test('a throwing session answers 500 with the message, not a crash', async () => {
    const session = fakeSession();
    session.startLogin = async () => { throw new Error('spawn failed'); };
    const res = await createControlHandler({ demoPortal: session })(new Request('http://x/signin', { method: 'POST' }));
    expect(res.status).toBe(500);
    expect((await body(res)).error).toBe('spawn failed');
  });

  test('startControlServer serves the handler on a free port', async () => {
    const server = startControlServer(0, createControlHandler({}), '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/status`);
      expect(await res.json()).toEqual({ signIn: null });
    } finally {
      server.stop();
    }
  });
});
