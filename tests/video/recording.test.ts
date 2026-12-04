import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { parse } from 'yaml';
import { tmpdir } from 'os';
import { join } from 'path';
import { decodeEntities, lintRecording, loadVideoInputs, narrateFromFilter, prepareRecording } from '../../src/video/recording.ts';
import type { Recording } from '../../src/video/recording.ts';

const good: Recording = {
  description: 'IBAN autofill',
  start: { profile: 'BUSINESS MANAGER' },
  steps: [
    { type: 'navigate', target: [{ page: 'Business Manager Role Center' }, { action: 'Bank Accounts' }] },
    { type: 'page-shown', source: { page: 'Bank Account List' }, runtimeId: 'bca' },
    { type: 'invoke', target: [{ page: 'Bank Account List', runtimeRef: 'bca' }, { action: 'Control_New' }], invokeType: 'New' },
    { type: 'page-shown', source: { page: 'Bank Account Card' }, runtimeId: 'bhi' },
    { type: 'input', target: [{ page: 'Bank Account Card', runtimeRef: 'bhi' }, { field: 'IBAN' }], value: 'NL85RABO0347427693' },
    { type: 'validate', target: [{ page: 'Bank Account Card', runtimeRef: 'bhi' }, { field: 'City' }], operation: '=', value: 'UTRECHT' },
  ],
};

describe('lintRecording', () => {
  test('accepts a recording in BC format', () => {
    expect(lintRecording(good)).toEqual([]);
  });

  test('rejects unknown step types and caption-only actions (V1 format)', () => {
    const v1: Recording = {
      description: 'x',
      steps: [{ type: 'action', caption: 'All Direct', target: [{ page: 'X' }] }, good.steps[5]!],
    };
    expect(lintRecording(v1)).toContain('step 0: unknown step type "action"');
  });

  test('accepts close-page, the step that closes a card before going back to its list', () => {
    const closing: Recording = {
      ...good,
      steps: [
        ...good.steps,
        { type: 'close-page', target: [{ page: 'Bank Account Card', runtimeRef: 'bhi' }] },
        { type: 'page-closed', source: { page: 'Bank Account Card' }, runtimeId: 'bhi' },
      ],
    };
    expect(lintRecording(closing)).toEqual([]);
  });

  test('requires a validate step', () => {
    expect(lintRecording({ ...good, steps: good.steps.slice(0, 5) })).toContain(
      'no validate step: the recording must prove the demo outcome',
    );
  });

  test('requires runtimeRef to match an earlier page-shown runtimeId', () => {
    const bad: Recording = {
      ...good,
      steps: [
        { type: 'invoke', target: [{ page: 'Bank Account List' }, { action: 'Control_New' }] },
        { type: 'input', target: [{ page: 'Bank Account Card', runtimeRef: 'zzz' }, { field: 'IBAN' }], value: 'x' },
        good.steps[5]!,
      ],
    };
    expect(lintRecording(bad)).toContain('step 1: runtimeRef "zzz" has no earlier page-shown runtimeId');
  });

  describe('prepare steps (played off camera before the video)', () => {
    const next = { type: 'invoke', target: [{ page: 'Wizard' }, { action: 'ActionNext' }] };

    test('accepted, and need no validate of their own', () => {
      expect(lintRecording({ ...good, prepare: [next] })).toEqual([]);
    });

    test('checked like steps, with their own label', () => {
      const problems = lintRecording({ ...good, prepare: [{ type: 'action' }, { type: 'input', target: [{ page: 'Wizard' }, { field: 'X' }] }] });
      expect(problems).toContain('prepare step 0: unknown step type "action"');
      expect(problems).toContain('prepare step 1: input step has no value');
    });

    test('a runtimeRef counts only inside its own list: prepare runs in another session', () => {
      const onCard = { type: 'invoke', target: [{ page: 'Bank Account Card', runtimeRef: 'bhi' }, { action: 'A' }] };
      expect(lintRecording({ ...good, prepare: [next, onCard] })).toContain('prepare step 1: runtimeRef "bhi" has no earlier page-shown runtimeId');
    });

    test('must be a list', () => {
      expect(lintRecording({ ...good, prepare: 1 as unknown as Recording['steps'] })).toContain('prepare must be a list of steps');
    });

    test('prepareRecording: the prepare steps as a recording from the same start page', () => {
      expect(prepareRecording(good)).toBeUndefined();
      expect(prepareRecording({ ...good, prepare: [] })).toBeUndefined();
      const prepare = prepareRecording({ ...good, prepare: [next] })!;
      expect(prepare.start).toEqual({ profile: 'BUSINESS MANAGER' });
      expect(prepare.steps).toEqual([next]);
    });
  });

  test('requires a value on input and validate steps', () => {
    const bad: Recording = {
      ...good,
      steps: [...good.steps.slice(0, 4), { type: 'input', target: [{ page: 'Bank Account Card', runtimeRef: 'bhi' }, { field: 'IBAN' }] }, good.steps[5]!],
    };
    expect(lintRecording(bad)).toContain('step 4: input step has no value');
  });

  describe('set-current-row', () => {
    // The same recording each time; only the row step (step 1) differs.
    const withRow = (targetRecord: unknown): Recording => ({
      ...good,
      steps: [
        good.steps[0]!,
        { type: 'set-current-row', target: [{ page: 'Bank Account List' }, { repeater: 'Control1' }], targetRecord },
        { type: 'validate', target: [{ page: 'Bank Account List' }, { field: 'No.' }], operation: '=', value: 'PONTO-NEW' },
      ],
    });

    test('a row pick by value is accepted', () => {
      expect(lintRecording(withRow({ where: { value: 'PONTO-NEW' } }))).toEqual([]);
    });

    test('a row pick by a numeric value is accepted', () => {
      expect(lintRecording(withRow({ where: { value: 10000 } }))).toEqual([]);
    });

    test('a row pick by count is accepted', () => {
      expect(lintRecording(withRow({ relative: -6 }))).toEqual([]);
    });

    test('a row pick with neither form is reported', () => {
      expect(lintRecording(withRow({}))).toContain('step 1: set-current-row needs targetRecord.relative or targetRecord.where.value');
      expect(lintRecording(withRow(undefined))).toContain('step 1: set-current-row needs targetRecord.relative or targetRecord.where.value');
    });

    test('a row pick with both forms is reported', () => {
      expect(lintRecording(withRow({ relative: 1, where: { value: 'PONTO-NEW' } }))).toContain(
        'step 1: set-current-row has both relative and where; use one',
      );
    });

    test('an empty value is reported', () => {
      expect(lintRecording(withRow({ where: { value: '' } }))).toContain('step 1: set-current-row needs targetRecord.relative or targetRecord.where.value');
      expect(lintRecording(withRow({ where: { value: '   ' } }))).toContain('step 1: set-current-row needs targetRecord.relative or targetRecord.where.value');
    });
  });
});

describe('narrateFromFilter', () => {
  const page = { page: 'Vendor Bank Account List', runtimeRef: 'b1' };
  const steps: Recording['steps'] = [
    { type: 'filter', target: [page], operation: 'add', column: { field: 'Code', scope: 'filter' } },
    { type: 'input', target: [page, { scope: 'filter', field: 'Code' }], value: 'OPERATING' },
    { type: 'invoke', target: [page, { field: 'Code' }], invokeType: 'Edit' },
    { type: 'page-shown', source: { page: 'Vendor Bank Account Card' }, runtimeId: 'c1' },
    { type: 'input', target: [{ page: 'Vendor Bank Account Card', runtimeRef: 'c1' }, { field: 'Name' }], value: 'x' },
    { type: 'input', target: [page, { scope: 'filter', field: 'Code' }], value: 'SAVINGS' },
    { type: 'invoke', target: [page, { field: 'Code' }], invokeType: 'Edit' },
  ];

  test('narration for opening a record starts when the list is filtered down to it', () => {
    expect(narrateFromFilter({ 2: 'Open the account.', 4: 'Enter the name.', 6: 'Open the second.' }, steps)).toEqual({
      0: 'Open the account.',
      4: 'Enter the name.',
      5: 'Open the second.',
    });
  });

  test('a filter step with its own narration keeps it, and the next narration stays', () => {
    const n = { 0: 'Find the account.', 2: 'Open it.' };
    expect(narrateFromFilter(n, steps)).toEqual(n);
  });

  test('narration on a step with no filter before it stays', () => {
    expect(narrateFromFilter({ 4: 'Enter the name.' }, steps)).toEqual({ 4: 'Enter the name.' });
  });
});

describe('loadVideoInputs', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'video-in-'));
    writeFileSync(join(dir, 'recording.yml'), 'description: d\nsteps:\n  - type: wait\n    time: 10\n');
    writeFileSync(join(dir, 'narration.yml'), 'steps:\n  0: Hello there.\n  "x": ignored\n');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('loads recording and narration, hints default to empty', () => {
    const inputs = loadVideoInputs(dir);
    expect(inputs.recording.steps).toHaveLength(1);
    expect(inputs.narration).toEqual({ 0: 'Hello there.' });
    expect(inputs.hints).toEqual({});
  });

  test('throws when recording.yml is missing', () => {
    expect(() => loadVideoInputs(join(dir, 'nope'))).toThrow('recording.yml');
  });
});

describe('recordings from BC\'s own recorder', () => {
  const real = parse(readFileSync(join(import.meta.dir, '..', '..', 'spikes', 'replay-video', 'recordings', 'real-banksapi-connect.yml'), 'utf-8')) as Recording;

  test('the recorded BANKSapi flow passes the structure lint', () => {
    expect(lintRecording(real)).toEqual([]);
  });

  test('a recording that does not end on a link out still needs a validate step', () => {
    expect(lintRecording({ description: 'd', steps: real.steps.slice(0, 3) })).toContain('no validate step: the recording must prove the demo outcome');
  });
});

describe('decodeEntities', () => {
  test('restores escaped caption markup', () => {
    expect(decodeEntities('Validate &lt;caption&gt;Code&lt;/caption&gt; &amp; more')).toBe('Validate <caption>Code</caption> & more');
  });

  test('loadVideoInputs decodes step descriptions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-'));
    writeFileSync(join(dir, 'recording.yml'), 'description: d\nsteps:\n  - type: validate\n    description: Validate &lt;caption&gt;Code&lt;/caption&gt;\n');
    expect(loadVideoInputs(dir).recording.steps[0]!.description).toBe('Validate <caption>Code</caption>');
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('lint of navigate steps', () => {
  const validate = { type: 'validate', target: [{ page: 'P', runtimeRef: 'p' }, { field: 'F' }], value: '1' };

  test('navigate to a page by name passes', () => {
    const rec: Recording = {
      description: 'd',
      steps: [{ type: 'navigate', target: [{ page: 'P' }] }, { type: 'page-shown', source: { page: 'P' }, runtimeId: 'p' }, validate],
    };
    expect(lintRecording(rec)).toEqual([]);
  });

  test('navigate while a modal page is open is reported; after its page-closed it is not', () => {
    const open = { type: 'page-shown', source: { page: 'Wizard' }, modal: true, runtimeId: 'w' };
    const nav = { type: 'navigate', target: [{ page: 'P' }] };
    const shown = { type: 'page-shown', source: { page: 'P' }, runtimeId: 'p' };
    expect(lintRecording({ description: 'd', steps: [open, nav, shown, validate] })).toEqual([
      'step 1: navigate while "Wizard" is open; a modal page must be closed first (its closing step, then its page-closed)',
    ]);
    const closed = { type: 'page-closed', source: { page: 'Wizard' }, runtimeId: 'w' };
    expect(lintRecording({ description: 'd', steps: [open, closed, nav, shown, validate] })).toEqual([]);
  });

  test('navigate without a page is reported', () => {
    const rec: Recording = { description: 'd', steps: [{ type: 'navigate', target: [{ action: 'Vendors' }] }, { ...validate, target: [{ page: 'P' }, { field: 'F' }] }] };
    expect(lintRecording(rec)).toEqual(['step 0: navigate needs target [{page: <page name>}]']);
  });
});
