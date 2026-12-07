/**
 * Spike: play a recording on a running environment and report each step. No narration, no
 * composition: only "does the recorder get through on this client". With a language, the
 * recording's enum and option values are first put in that language from the packages given.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/replay.ts <item dir with recording.yml> <url> <user> <out dir> [language] [symbol dir ...]
 */
import { loadVideoInputs, lintRecording } from '../../src/video/recording.ts';
import { recordDemo } from '../../src/video/recorder.ts';
import { localizeFromPackages } from '../../src/video/localize.ts';

const [itemDir, url, user, outDir, language, ...symbolDirs] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!itemDir || !url || !user || !outDir || !password) throw new Error('usage: BC_PASSWORD=... replay.ts <item dir> <url> <user> <out dir> [language] [symbol dir ...]');

const { recording: authored, hints: authoredHints } = loadVideoInputs(itemDir);
const problems = lintRecording(authored);
if (problems.length) throw new Error(`not replayable: ${problems.join('; ')}`);
const localized = language ? localizeFromPackages(authored, symbolDirs, language) : undefined;
const recording = localized?.recording ?? authored;
const changes = localized?.changes ?? [];
const hints = localized?.hints ?? authoredHints;
console.log(`hints: ${JSON.stringify(hints)}`);
for (const c of changes) console.log(`localized: step ${c.step} "${c.field}" "${c.from}" -> "${c.to}"`);
const result = await recordDemo({ recording, hints, holds: new Map(), url, user, password, outDir, headed: false, ...(language ? { language } : {}) });
console.log(JSON.stringify({ ok: result.ok, failedStep: result.failedStep, error: result.error, videoPath: result.videoPath }, null, 2));
for (const s of result.steps ?? []) console.log(JSON.stringify(s).slice(0, 400));
