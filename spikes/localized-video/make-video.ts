/**
 * Spike: the whole video of an item folder in one language, on a running environment: narration,
 * recording and composition, as the pipeline's video step does it.
 *
 *   BC_PASSWORD=... bun spikes/localized-video/make-video.ts <item dir> <url> <user> <language> <symbol dir ...>
 */
import { loadConfig } from '../../src/config/index.ts';
import { makeVideo } from '../../src/video/make-video.ts';

const [itemDir, url, user, language, ...symbolDirs] = process.argv.slice(2);
const password = process.env['BC_PASSWORD'];
if (!itemDir || !url || !user || !language || !password) throw new Error('usage: BC_PASSWORD=... make-video.ts <item dir> <url> <user> <language> <symbol dir ...>');

const config = loadConfig(process.env, { requireAdo: false });
config.videoLocale = language;
const result = await makeVideo({ itemDir, url, user, password, config, symbolDirs });
console.log(JSON.stringify({ ok: result.ok, videoPath: result.videoPath, error: result.error, failedStep: result.failedStep }, null, 2));
