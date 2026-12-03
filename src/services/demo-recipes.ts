import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export const RECIPES_DIR = '.claude/skills/demo-external-services/recipes';

export interface Recipe {
  name: string;
  status: 'proven' | 'derived';
  services: string[];
  startPages: string[];
  recorderRules: string;
}

export interface RecipeIo {
  list(dir: string): string[];
  read(path: string): string;
}

const defaultIo: RecipeIo = {
  list: (dir) => readdirSync(dir),
  read: (path) => readFileSync(path, 'utf8'),
};

const frontMatterSchema = z.object({
  name: z.string().min(1),
  status: z.enum(['proven', 'derived']),
  services: z.array(z.string().min(1)),
  startPages: z.array(z.string().min(1)).min(1),
});

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function parseRecipe(file: string, text: string): Recipe {
  const match = FRONT_MATTER.exec(text);
  if (!match) throw new Error(`recipe ${file}: front matter missing`);
  let front: z.infer<typeof frontMatterSchema>;
  try {
    front = frontMatterSchema.parse(parse(match[1]!));
  } catch (err) {
    throw new Error(`recipe ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { ...front, recorderRules: recorderRulesOf(match[2]!) };
}

function recorderRulesOf(body: string): string {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '## Recorder rules');
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

/** Every recipe file in the folder (any .md but README.md). A file with broken front matter throws, naming the file. */
export function loadRecipes(dir: string = RECIPES_DIR, io: RecipeIo = defaultIo): Recipe[] {
  return io
    .list(dir)
    .filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md')
    .sort()
    .map((f) => parseRecipe(f, io.read(join(dir, f))));
}

/** 'proven' only when names is non-empty, every name has a file, and every file is proven. */
export function seamStatus(names: string[], recipes: Recipe[]): 'proven' | 'derived' {
  if (names.length === 0) return 'derived';
  const proven = names.every((n) => recipes.find((r) => r.name === n)?.status === 'proven');
  return proven ? 'proven' : 'derived';
}

/** The first recipe whose start page the script text names (case-insensitive), with that page. */
export function recipeOpenedBy(script: string, recipes: Recipe[]): { recipe: Recipe; page: string } | undefined {
  const text = script.toLowerCase();
  for (const recipe of recipes) {
    const page = recipe.startPages.find((p) => text.includes(p.toLowerCase()));
    if (page) return { recipe, page };
  }
  return undefined;
}
