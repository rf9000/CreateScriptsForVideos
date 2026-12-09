import { describe, test, expect } from 'bun:test';
import type { Page } from 'playwright';
import { MIN_PAGE_OPEN_MS, pageClosedBy, pauseAfterStep, playPrepare, sameValue, sliceFor, stageSafely, waitAtEnd, waitBeforeClose, waitBeforeStep } from '../../src/video/recorder.ts';
import type { PrepareLog } from '../../src/video/recorder.ts';
import { errorText, startUrl, wizardMove } from '../../src/video/bc-session.ts';
import type { Recording } from '../../src/video/recording.ts';

const rec: Recording = {
  name: 'n',
  description: 'd',
  start: { profile: 'BUSINESS MANAGER' },
  steps: [{ type: 'navigate' }, { type: 'page-shown', runtimeId: 'a' }],
};

describe('sliceFor', () => {
  test('only the first slice carries start (later slices must not navigate back)', () => {
    expect(sliceFor(rec, 0).start).toEqual({ profile: 'BUSINESS MANAGER' });
    expect(sliceFor(rec, 1).start).toBeUndefined();
    expect(sliceFor(rec, 1).steps).toEqual([{ type: 'page-shown', runtimeId: 'a' }]);
  });
});

describe('playPrepare', () => {
  const page = {} as Page;
  const prepare: Recording = { description: 'd — prepare', start: { profile: 'BUSINESS MANAGER' }, steps: [{ type: 'invoke' }, { type: 'page-shown' }, { type: 'invoke' }] };

  test('plays each step as its own slice; only the first carries start', async () => {
    const played: Recording[] = [];
    const log: PrepareLog = { steps: 3, played: 0, ms: 0 };
    await playPrepare(page, prepare, log, async (_page, slice) => {
      played.push(slice);
      return {};
    });
    expect(played.map((s) => s.steps[0]!.type)).toEqual(['invoke', 'page-shown', 'invoke']);
    expect(played.map((s) => s.start !== undefined)).toEqual([true, false, false]);
    expect(log.played).toBe(3);
    expect(log.error).toBeUndefined();
  });

  test('a failing step stops the rest and is noted, never thrown: the video is still recorded', async () => {
    const log: PrepareLog = { steps: 3, played: 0, ms: 0 };
    let calls = 0;
    await playPrepare(page, prepare, log, async () => (++calls === 2 ? { error: { message: 'no such page' } } : {}));
    expect(calls).toBe(2);
    expect(log.played).toBe(1);
    expect(log.error).toBe('prepare step 1: no such page');

    const thrown: PrepareLog = { steps: 3, played: 0, ms: 0 };
    await playPrepare(page, prepare, thrown, async () => {
      throw new Error('BC never idle');
    });
    expect(thrown.played).toBe(0);
    expect(thrown.error).toContain('prepare step 0: recorder: Error: BC never idle');
  });
});

describe('narration pacing', () => {
  test('a narrated step waits only until the previous narration has finished (plus a breath)', () => {
    expect(waitBeforeStep(true, 10_000, 12_000)).toBe(2_400);
    expect(waitBeforeStep(true, 15_000, 12_000)).toBe(0);
  });

  test('unnarrated steps never wait: they play under the running voice', () => {
    expect(waitBeforeStep(false, 10_000, 12_000)).toBe(0);
  });

  test('after a step only a short pause for the eye; invisible steps none', () => {
    expect(pauseAfterStep('input')).toBe(700);
    expect(pauseAfterStep('invoke')).toBe(700);
    expect(pauseAfterStep('page-shown')).toBe(0);
    expect(pauseAfterStep('validate')).toBe(0);
  });

  test('the video ends after the last narration plus a short tail', () => {
    expect(waitAtEnd(20_000, 23_000)).toBe(4_500);
    expect(waitAtEnd(30_000, 23_000)).toBe(1_500);
  });
});

describe('errorText', () => {
  test('normalizes BC error shapes', () => {
    expect(errorText(undefined)).toBeUndefined();
    expect(errorText('boom')).toBe('boom');
    expect(errorText({ message: "Field 'X' was not found." })).toBe("Field 'X' was not found.");
  });
});

describe('stageSafely', () => {
  test('a staging error is noted and swallowed: staging is cosmetic', async () => {
    const notes: string[] = [];
    const result = await stageSafely(async () => {
      throw new Error('locator.click: Timeout 30000ms exceeded');
    }, notes);
    expect(result).toBeUndefined();
    expect(notes).toEqual(['staging failed: locator.click: Timeout 30000ms exceeded']);
  });

  test('passes the result through when staging works', async () => {
    const notes: string[] = [];
    expect(await stageSafely(async () => 42, notes)).toBe(42);
    expect(notes).toEqual([]);
  });
});

describe('startUrl', () => {
  test('adds profile and the start page as a deep link (BC does not navigate to start.page itself)', () => {
    expect(startUrl('https://bc/env-1', 'BUSINESS MANAGER', 371)).toBe('https://bc/env-1?profile=BUSINESS%20MANAGER&page=371');
  });
  test('no page id: Role Center', () => {
    expect(startUrl('https://bc/env-1/', 'BUSINESS MANAGER')).toBe('https://bc/env-1/?profile=BUSINESS%20MANAGER');
  });
  test('re-applied to the URL the login redirect landed on, keeping its own query', () => {
    expect(startUrl('https://bc/env-1/?tenant=default&profile=OTHER', 'BUSINESS MANAGER', 71553588))
      .toBe('https://bc/env-1/?tenant=default&profile=BUSINESS%20MANAGER&page=71553588');
  });
});

describe('wizardMove', () => {
  test('Finish wins when enabled, else Next, else stuck', () => {
    expect(wizardMove({ finish: true, next: true })).toBe('finish');
    expect(wizardMove({ finish: false, next: true })).toBe('next');
    expect(wizardMove({ finish: false, next: false })).toBe('stuck');
  });
});

describe('sameValue', () => {
  test('matches BC formatting of the typed value', () => {
    expect(sameValue('50.00', '50')).toBe(true);
    expect(sameValue('1,250.00', 1250)).toBe(true);
    expect(sameValue('Fixed Amount', 'fixed amount')).toBe(true);
  });
  test('flags a value that did not stick', () => {
    expect(sameValue('0', '50')).toBe(false);
    expect(sameValue('', '50')).toBe(false);
  });
  test('a code with a leading zero is text: a dropped first digit is not the same value', () => {
    expect(sameValue('21000021', '021000021')).toBe(false);
    expect(sameValue('021000021', '021000021')).toBe(true);
    expect(sameValue('0.50', '0.5')).toBe(true);
  });
});

describe('a page stays on screen before it closes', () => {
  const steps: Recording['steps'] = [
    { type: 'invoke', target: [{ page: 'Wizard', runtimeRef: 'p2' }, { action: 'ChangeProvider' }] },
    { type: 'page-shown', source: { page: 'Picker' }, modal: true, runtimeId: 'p3' },
    { type: 'validate', target: [{ page: 'Picker', runtimeRef: 'p3' }, { repeater: 'General' }, { field: 'Code' }], operation: '=', value: 'ECB' },
    { type: 'invoke', target: [{ page: 'Picker', runtimeRef: 'p3' }, { action: 'Choose' }] },
    { type: 'page-closed', source: { page: 'Picker' }, runtimeId: 'p3' },
    { type: 'invoke', target: [{ page: 'Wizard', runtimeRef: 'p2' }, { action: 'Preview' }] },
    { type: 'page-shown', source: { page: 'Rates' }, modal: false, runtimeId: 'p4' },
    { type: 'close-page', target: [{ page: 'Rates', runtimeRef: 'p4' }] },
  ];

  test('pageClosedBy names the page of the page-closed marker that follows the step', () => {
    expect(pageClosedBy(steps, 3)).toBe('p3');
  });

  test('a step that opens a page, a passive step and a step with no marker close nothing', () => {
    expect(pageClosedBy(steps, 0)).toBeUndefined();
    expect(pageClosedBy(steps, 2)).toBeUndefined();
    expect(pageClosedBy(steps, 5)).toBeUndefined();
  });

  test('a close-page step names its page even when the marker is missing', () => {
    expect(pageClosedBy(steps, 7)).toBe('p4');
  });

  test('waitBeforeClose holds for the rest of the minimum time, and not at all for a page open long enough', () => {
    expect(waitBeforeClose(10_000, 10_400)).toBe(MIN_PAGE_OPEN_MS - 400);
    expect(waitBeforeClose(10_000, 10_000 + MIN_PAGE_OPEN_MS)).toBe(0);
    expect(waitBeforeClose(10_000, 60_000)).toBe(0);
    expect(waitBeforeClose(undefined, 10_400)).toBe(0);
  });
});

describe('an input step on a field that cannot be edited', () => {
  test("the engine's answer is recognized; another failure is not", async () => {
    const { READ_ONLY_INPUT } = await import('../../src/video/recorder.ts');
    expect(READ_ONLY_INPUT.test('Cannot input value into field because it is read-only.')).toBe(true);
    expect(READ_ONLY_INPUT.test("Was expecting 'A' but got 'B'.")).toBe(false);
  });
});
