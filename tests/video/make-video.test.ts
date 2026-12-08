import { describe, test, expect, mock } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { lostBeforeAnyChange, makeVideo } from '../../src/video/make-video.ts';
import type { MakeVideoDeps } from '../../src/video/make-video.ts';
import { testConfig } from '../helpers/config.ts';

function itemDir(recording: string, narration?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'item-'));
  writeFileSync(join(dir, 'recording.yml'), recording);
  if (narration) writeFileSync(join(dir, 'narration.yml'), narration);
  return dir;
}

const goodRecording = `description: d
steps:
  - type: page-shown
    source: { page: P }
    runtimeId: a
  - type: validate
    target: [{ page: P, runtimeRef: a }, { field: F }]
    operation: "="
    value: "1"
`;

function deps(overrides: Partial<MakeVideoDeps> = {}): MakeVideoDeps {
  return {
    generateClips: mock(async () => [{ stepIndex: 0, audioPath: 'a.mp3', durationMs: 3000, text: 'Hi' }]),
    recordDemo: mock(async () => ({ ok: true, videoPath: '/v/x.webm', timing: { trimStartMs: 0, steps: [] }, steps: [] })),
    writeSubtitles: mock(() => '/v/demo.ass'),
    composeVideo: mock(() => ({ ok: true, videoPath: '/v/demo.mp4' })),
    ...overrides,
  };
}

const input = (dir: string, apiKey = 'sk') => ({
  itemDir: dir, url: 'https://bc/', user: 'u', password: 'p', config: testConfig({ openaiApiKey: apiKey }),
});

describe('makeVideo', () => {
  test('gives the recorder the stored numbers of the recording as written', async () => {
    const storedNumbers = mock((_rec: unknown, _dirs: string[]) => new Map([[3, 10]]));
    const d = deps({ storedNumbers });
    await makeVideo({ ...input(itemDir(goodRecording, 'steps:\n  0: Hi\n')), symbolDirs: ['/pkg'] }, d);
    expect(storedNumbers.mock.calls[0]![1]).toEqual(['/pkg']);
    const recArgs = (d.recordDemo as ReturnType<typeof mock>).mock.calls[0]![0] as { storedNumbers?: Map<number, number> };
    expect(recArgs.storedNumbers?.get(3)).toBe(10);
  });

  test('narrates, records with clip-length holds, composes', async () => {
    const d = deps();
    const r = await makeVideo(input(itemDir(goodRecording, 'steps:\n  0: Hi\n')), d);
    expect(r).toMatchObject({ ok: true, videoPath: '/v/demo.mp4' });
    const recArgs = (d.recordDemo as ReturnType<typeof mock>).mock.calls[0]![0] as { holds: Map<number, number> };
    expect(recArgs.holds.get(0)).toBe(3000);
  });

  test('a lint failure stops before any browser or TTS work', async () => {
    const d = deps();
    const r = await makeVideo(input(itemDir('description: d\nsteps:\n  - type: action\n    caption: X\n')), d);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('unknown step type "action"');
    expect(d.recordDemo).not.toHaveBeenCalled();
    expect(d.generateClips).not.toHaveBeenCalled();
  });

  test('missing OpenAI key: skipped with a reason', async () => {
    const d = deps({ generateClips: mock(async () => { throw new Error('OPENAI_API_KEY is not set; narration needs it'); }) });
    const r = await makeVideo(input(itemDir(goodRecording, 'steps:\n  0: Hi\n'), ''), d);
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toContain('OPENAI_API_KEY');
    expect(d.recordDemo).not.toHaveBeenCalled();
  });

  test('a failed recording step is reported and nothing is composed', async () => {
    const d = deps({
      recordDemo: mock(async () => ({ ok: false, failedStep: 4, error: "Field 'IBAN' was not found.", videoPath: '/v/x.webm', timing: { trimStartMs: 0, steps: [] }, steps: [] })),
    });
    const r = await makeVideo(input(itemDir(goodRecording)), d);
    expect(r).toMatchObject({ ok: false, failedStep: 4 });
    expect(r.error).toContain("step 4: Field 'IBAN' was not found.");
    expect(d.composeVideo).not.toHaveBeenCalled();
  });

  test('no narration file: records with default holds, no subtitles', async () => {
    const d = deps({ generateClips: mock(async () => []) });
    const r = await makeVideo(input(itemDir(goodRecording)), d);
    expect(r.ok).toBe(true);
    expect(d.writeSubtitles).not.toHaveBeenCalled();
  });
});

describe('a recording that lost its connection', () => {
  const lost = { ok: false, failedStep: 0, error: 'recorder: Error: evaluate: Error: Connection disconnected', timing: { trimStartMs: 0, steps: [] }, steps: [] };
  const fine = { ok: true, videoPath: '/v/x.webm', timing: { trimStartMs: 0, steps: [] }, steps: [] };

  test('on the first step it is recorded again, once', async () => {
    let calls = 0;
    const d = deps({ recordDemo: mock(async () => (++calls === 1 ? lost : fine)) });
    const r = await makeVideo(input(itemDir(goodRecording)), d);
    expect(r.ok).toBe(true);
    expect(d.recordDemo).toHaveBeenCalledTimes(2);
  });

  test('twice in a row fails the video after the second try', async () => {
    const d = deps({ recordDemo: mock(async () => lost) });
    const r = await makeVideo(input(itemDir(goodRecording)), d);
    expect(r).toMatchObject({ ok: false, failedStep: 0 });
    expect(d.recordDemo).toHaveBeenCalledTimes(2);
  });

  test('only a connection failure before any change counts', () => {
    expect(lostBeforeAnyChange(lost)).toBe(true);
    expect(lostBeforeAnyChange({ ok: false, error: 'recorder: Error: timed out waiting for BC to become idle' })).toBe(true);
    // A later step: pages and data are no longer at the start.
    expect(lostBeforeAnyChange({ ...lost, failedStep: 3 })).toBe(false);
    // The demo itself failed; a second try would fail the same way.
    expect(lostBeforeAnyChange({ ok: false, failedStep: 0, error: "Field 'IBAN' was not found." })).toBe(false);
    expect(lostBeforeAnyChange(fine)).toBe(false);
  });
});
