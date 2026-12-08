import { describe, test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { lintRecording, uploadStepOf, uploadedFiles } from '../../src/video/recording.ts';
import type { Recording, RecordingStep } from '../../src/video/recording.ts';
import { missingFiles } from '../../src/video/recording-check.ts';

const ask: RecordingStep = { type: 'invoke', target: [{ page: 'P' }, { action: 'Import' }] };
const give: RecordingStep = { type: 'invoke', target: [{ upload: 'statement.xml' }] };
const check: RecordingStep = { type: 'validate', target: [{ page: 'P' }, { field: 'F' }], value: 'x' };
const rec = (...steps: RecordingStep[]): Recording => ({ description: 'd', steps });

describe('an upload step', () => {
  test('names the file it gives', () => {
    expect(uploadStepOf(give)).toEqual({ file: 'statement.xml' });
    expect(uploadStepOf(ask)).toBeUndefined();
    expect(uploadedFiles(rec(ask, give, check))).toEqual(['statement.xml']);
  });

  test('right after the step that asks for the file is fine', () => {
    expect(lintRecording(rec(ask, give, check))).toEqual([]);
  });

  test('another shape is rejected', () => {
    const shape = /an upload step is `type: invoke` with target \[\{upload: <file name>\}\]/;
    expect(lintRecording(rec(ask, { type: 'input', target: [{ upload: 'a.xml' }], value: 'x' }, check))[0]).toMatch(shape);
    expect(lintRecording(rec(ask, { type: 'invoke', target: [{ page: 'P' }, { upload: 'a.xml' }] }, check))[0]).toMatch(shape);
    expect(lintRecording(rec(ask, { type: 'invoke', target: [{ upload: '' }] }, check))[0]).toMatch(shape);
    expect(lintRecording(rec(ask, { type: 'invoke', target: [{ upload: 'a.xml', runtimeRef: 'b' }] }, check))[0]).toMatch(/no page and no runtimeRef/);
  });

  test('a file name with a folder is rejected', () => {
    for (const file of ['files/a.xml', '..\\a.xml', '/etc/passwd', '..']) {
      const problems = lintRecording(rec(ask, { type: 'invoke', target: [{ upload: file }] }, check));
      expect(problems[0], file).toMatch(/file name without a folder/);
      expect(uploadStepOf({ type: 'invoke', target: [{ upload: file }] }), file).toBeUndefined();
    }
  });

  test('it must follow the step that asks', () => {
    const after = /comes right after the invoke step that asks for the file/;
    expect(lintRecording(rec(give, check))[0]).toMatch(after);
    expect(lintRecording(rec(ask, check, give))[0]).toMatch(after);
    expect(lintRecording(rec(ask, give, give, check))[0]).toMatch(after);
  });

  test('it is not allowed in the prepare steps', () => {
    const problems = lintRecording({ description: 'd', prepare: [ask, give], steps: [check] });
    expect(problems).toEqual(['prepare step 1: a file cannot be given in the prepare steps']);
  });
});

describe('missingFiles', () => {
  test('a file in the item\'s files folder is found, another is named once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'upload-'));
    mkdirSync(join(dir, 'files'));
    writeFileSync(join(dir, 'files', 'statement.xml'), '<x/>');
    expect(missingFiles(dir, ['statement.xml'])).toEqual([]);
    const problems = missingFiles(dir, ['other.xml', 'statement.xml', 'other.xml']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/"other\.xml" is not in the item's files folder/);
  });
});
