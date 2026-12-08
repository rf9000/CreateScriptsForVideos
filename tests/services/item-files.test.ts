import { describe, test, expect } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { attachedFiles, fetchItemFiles, inputFiles, MAX_INPUT_FILE_BYTES, MAX_INPUT_FILES } from '../../src/services/item-files.ts';
import { buildBrief, filesBlock } from '../../src/services/pipeline.ts';
import type { AppConfig, WorkItemRelation } from '../../src/types/index.ts';

const file = (name: string, size?: number, url = `https://dev.azure.com/org/_apis/wit/attachments/${name}`): WorkItemRelation => ({
  rel: 'AttachedFile', url, attributes: { name, ...(size !== undefined ? { resourceSize: size } : {}) },
});
const config = {} as AppConfig;
const bytes = (text: string) => new TextEncoder().encode(text);

describe('attachedFiles', () => {
  test('only attachments with a name are files', () => {
    const relations: WorkItemRelation[] = [
      { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/1', attributes: { name: 'Pull Request' } },
      file('statement.xml', 1200),
      { rel: 'AttachedFile', url: 'https://x/1', attributes: {} },
    ];
    expect(attachedFiles(relations)).toEqual([{ name: 'statement.xml', url: 'https://dev.azure.com/org/_apis/wit/attachments/statement.xml', size: 1200 }]);
    expect(attachedFiles(undefined)).toEqual([]);
  });
});

describe('inputFiles', () => {
  test('what the pipeline attached itself is never an input', () => {
    const { take, notes } = inputFiles(attachedFiles([file('recording-script-90247.md'), file('demo-video-90247.mp4'), file('demo-video-90247-da-DK.mp4'), file('statement.xml')]));
    expect(take.map((f) => f.name)).toEqual(['statement.xml']);
    expect(notes).toEqual([]);
  });

  test('a file that is too large or has an unsafe name is left out with a note', () => {
    const { take, notes } = inputFiles(attachedFiles([file('big.zip', MAX_INPUT_FILE_BYTES + 1), file('a/b.xml'), file('ok.csv', 10)]));
    expect(take.map((f) => f.name)).toEqual(['ok.csv']);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/"big\.zip" was not used: it is larger than 10 MB/);
    expect(notes[1]).toMatch(/"a\/b\.xml" was not used: its name cannot be a file name/);
  });

  test('of two files with one name the later one is taken', () => {
    const { take } = inputFiles(attachedFiles([file('s.xml', 1, 'https://x/old'), file('other.xml'), file('S.xml', 2, 'https://x/new')]));
    expect(take.map((f) => f.url)).toEqual(['https://dev.azure.com/org/_apis/wit/attachments/other.xml', 'https://x/new']);
  });

  test('only the newest files are kept when there are very many', () => {
    const many = Array.from({ length: MAX_INPUT_FILES + 2 }, (_, i) => file(`f${i}.txt`));
    const { take, notes } = inputFiles(attachedFiles(many));
    expect(take).toHaveLength(MAX_INPUT_FILES);
    expect(take[0]!.name).toBe('f2.txt');
    expect(notes[0]).toMatch(/only the newest 20 of 22/);
  });
});

describe('fetchItemFiles', () => {
  test('writes the files into the folder, which is emptied first', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'item-files-')), 'files');
    mkdirSync(dir);
    writeFileSync(join(dir, 'old.xml'), 'old');
    const result = await fetchItemFiles(config, [file('statement.xml'), file('demo-video-1.mp4')], dir, async (_c, url) => bytes(`content of ${url.split('/').pop()}`));
    expect(result).toEqual({ dir, names: ['statement.xml'], notes: [] });
    expect(readdirSync(dir)).toEqual(['statement.xml']);
    expect(readFileSync(join(dir, 'statement.xml'), 'utf-8')).toBe('content of statement.xml');
  });

  test('a file that cannot be downloaded is a note, the others are kept', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'item-files-')), 'files');
    const result = await fetchItemFiles(config, [file('a.xml'), file('b.xml')], dir, async (_c, url) => {
      if (url.endsWith('a.xml')) throw new Error('Azure DevOps API error 404 on an attachment');
      return bytes('b');
    });
    expect(result.names).toEqual(['b.xml']);
    expect(result.notes).toEqual(['attachment "a.xml" could not be downloaded: Azure DevOps API error 404 on an attachment']);
  });

  test('no attachments, no folder', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'item-files-')), 'files');
    expect(await fetchItemFiles(config, [], dir, async () => bytes(''))).toEqual({ dir, names: [], notes: [] });
    expect(existsSync(dir)).toBe(false);
  });
});

describe('the brief names the attached files', () => {
  const context = { itemId: 1, itemTitle: 't', itemType: 'User Story', itemDescription: 'd', comments: [] };

  test('with files: their folder, their names and how they are used', () => {
    const brief = buildBrief({ ...context, files: { dir: '/out/1/files', names: ['statement.xml'] } });
    expect(brief).toContain('## Files attached to the work item');
    expect(brief).toContain('Folder: /out/1/files');
    expect(brief).toContain('- statement.xml');
    expect(brief).toContain('upload');
  });

  test('without files the brief says nothing about them', () => {
    expect(buildBrief(context)).not.toContain('Files attached');
    expect(filesBlock({ dir: '/x', names: [] })).toBeUndefined();
  });
});
