/**
 * Spike: one narration clip in a given locale with the pipeline's own text-to-speech, to judge the
 * voice by ear. Reads OPENAI_API_KEY from the environment (.env).
 *
 *   bun spikes/localized-video/voice-sample.ts <locale> <out dir> "<text>"
 */
import { generateClips } from '../../src/video/narration.ts';

const [locale, outDir, text] = process.argv.slice(2);
if (!locale || !outDir || !text) throw new Error('usage: voice-sample.ts <locale> <out dir> "<text>"');
const clips = await generateClips({ 0: text }, outDir, { apiKey: process.env['OPENAI_API_KEY'] ?? '', locale });
for (const c of clips) console.log(`${c.audioPath}  ${c.durationMs} ms`);
