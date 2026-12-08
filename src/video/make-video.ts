import { join } from 'path';
import type { AppConfig } from '../types/index.ts';
import { lintRecording, loadVideoInputs, uploadedFiles } from './recording.ts';
import { missingFiles } from './recording-check.ts';
import { recordDemo } from './recorder.ts';
import type { RecordResult } from './recorder.ts';
import { generateClips } from './narration.ts';
import { composeVideo, writeSubtitles } from './compose.ts';
import { localizeFromPackages, storedNumbersFromPackages } from './localize.ts';

export type VideoResult = { ok: boolean; videoPath?: string; error?: string; failedStep?: number; steps?: RecordResult['steps'] };

export type MakeVideoDeps = {
  generateClips: typeof generateClips;
  recordDemo: typeof recordDemo;
  writeSubtitles: typeof writeSubtitles;
  composeVideo: typeof composeVideo;
  /** Absent: the recording is played as written. */
  localize?: typeof localizeFromPackages;
  storedNumbers?: typeof storedNumbersFromPackages;
};

const defaultDeps: MakeVideoDeps = { generateClips, recordDemo, writeSubtitles, composeVideo, localize: localizeFromPackages, storedNumbers: storedNumbersFromPackages };

/**
 * Failures of the connection to Business Central, not of the demo: the web client's socket closed
 * ("Connection disconnected" rejects every pending request) or the client never became idle. Seen
 * right after the demo apps were published (item 83383: step 0 hung for 136 s, and played in 1.8 s
 * on the next try).
 */
const TRANSPORT_FAILURE = /Connection (disconnected|closed)|Connection to the server was closed|Web socket connection|timed out waiting for BC to become idle/i;

/**
 * True when a recording failed on the connection before it could have changed anything: while
 * opening the session, or on its first step. Only then is it safe to record again from the start;
 * after a later step the pages and data are no longer what the recording expects.
 */
export function lostBeforeAnyChange(rec: Pick<RecordResult, 'ok' | 'failedStep' | 'error'>): boolean {
  if (rec.ok || rec.error === undefined) return false;
  return (rec.failedStep === undefined || rec.failedStep === 0) && TRANSPORT_FAILURE.test(rec.error);
}

/**
 * Narrate, record and compose the demo for one item folder. Never throws.
 *
 * `symbolDirs`: the packages of the environment the video is recorded on. With them, a video in
 * another language than the recording's gets its enum and option values in that language.
 */
export async function makeVideo(
  input: { itemDir: string; url: string; user: string; password: string; config: AppConfig; symbolDirs?: string[] },
  deps: MakeVideoDeps = defaultDeps,
): Promise<VideoResult> {
  try {
    const { recording: authored, hints: authoredHints, narration } = loadVideoInputs(input.itemDir, input.config.videoLocale);
    const problems = lintRecording(authored);
    problems.push(...missingFiles(input.itemDir, uploadedFiles(authored)));
    if (problems.length) return { ok: false, error: `recording.yml is not replayable: ${problems.join('; ')}` };
    const language = input.config.videoLocale;
    const localized = input.symbolDirs && deps.localize ? deps.localize(authored, input.symbolDirs, language) : undefined;
    const recording = localized?.recording ?? authored;
    const changes = localized?.changes ?? [];
    const hints = localized?.hints ?? authoredHints;
    // From the recording as written: the numbers do not depend on the language.
    const storedNumbers = input.symbolDirs && deps.storedNumbers ? deps.storedNumbers(authored, input.symbolDirs) : undefined;
    for (const c of changes) console.log(`  ${language}: ${c.list === 'prepare' ? 'prepare ' : ''}step ${c.step} "${c.field}" takes "${c.to}" for "${c.from}"`);

    // Keep only narration for steps that exist.
    const valid = Object.fromEntries(Object.entries(narration).filter(([k]) => Number(k) < recording.steps.length));
    const clips = await deps.generateClips(valid, input.itemDir, {
      apiKey: input.config.openaiApiKey,
      locale: input.config.videoLocale,
    });
    const holds = new Map(clips.map((c) => [c.stepIndex, c.durationMs]));

    const record = () => deps.recordDemo({
      recording, hints, holds,
      ...(localized ? { language } : {}),
      ...(storedNumbers?.size ? { storedNumbers } : {}),
      url: input.url, user: input.user, password: input.password,
      outDir: join(input.itemDir, 'video'),
      headed: input.config.videoHeaded,
    });
    let rec = await record();
    if (lostBeforeAnyChange(rec)) {
      console.log(`  Recording lost its connection to Business Central before the first step finished (${rec.error}); recording again`);
      rec = await record();
    }
    if (!rec.ok || !rec.videoPath) {
      const where = rec.failedStep !== undefined ? `step ${rec.failedStep}: ` : '';
      return { ok: false, failedStep: rec.failedStep, error: `recording failed at ${where}${rec.error ?? 'no video'}`, steps: rec.steps };
    }

    const subtitlePath = clips.length ? deps.writeSubtitles(clips, rec.timing, join(input.itemDir, 'video', 'demo.ass')) : undefined;
    const composed = deps.composeVideo({
      videoPath: rec.videoPath, clips, timing: rec.timing, subtitlePath,
      outputPath: join(input.itemDir, 'demo.mp4'),
    });
    if (!composed.ok) return { ok: false, error: composed.error, steps: rec.steps };
    return { ok: true, videoPath: composed.videoPath, steps: rec.steps };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
