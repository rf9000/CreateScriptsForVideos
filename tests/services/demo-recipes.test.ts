import { describe, test, expect } from 'bun:test';
import { loadRecipes, recipeOpenedBy, seamStatus } from '../../src/services/demo-recipes.ts';
import type { Recipe, RecipeIo } from '../../src/services/demo-recipes.ts';

function r(name: string, status: 'proven' | 'derived', startPages: string[] = ['P']): Recipe {
  return { name, status, services: ['S'], startPages, recorderRules: '' };
}

function io(files: Record<string, string>): RecipeIo {
  return {
    list: () => Object.keys(files),
    read: (path) => files[path.split(/[\\/]/).pop()!]!,
  };
}

describe('demo recipes', () => {
  test('reads the Ponto recipe from disk', () => {
    const ponto = loadRecipes().find((x) => x.name === 'ponto-assisted-setup')!;
    expect(ponto.status).toBe('proven');
    expect(ponto.services).toEqual(['Ponto']);
    expect(ponto.startPages).toEqual(['Set up Ponto']);
    expect(ponto.recorderRules).toContain('Next');
  });

  test('the Ponto recipe tells the recorder to pick the bank account by value', () => {
    const ponto = loadRecipes().find((r) => r.name === 'ponto-assisted-setup')!;
    expect(ponto.recorderRules).toContain('PONTO-NEW');
    expect(ponto.recorderRules).toMatch(/by value/i);
  });

  test('status is proven only when every named recipe exists and is proven', () => {
    expect(seamStatus(['a'], [r('a', 'proven')])).toBe('proven');
    expect(seamStatus(['a', 'b'], [r('a', 'proven'), r('b', 'derived')])).toBe('derived');
    expect(seamStatus(['missing'], [r('a', 'proven')])).toBe('derived');
    expect(seamStatus([], [r('a', 'proven')])).toBe('derived');
  });

  test('finds the recipe whose start page the script names, in any case', () => {
    expect(recipeOpenedBy('Choose **set up ponto** and ...', [r('a', 'proven', ['Set up Ponto'])])?.page).toBe('Set up Ponto');
    expect(recipeOpenedBy('Open the Bank Account Card.', [r('a', 'proven', ['Set up Ponto'])])).toBeUndefined();
  });

  test('a recipe file with a status other than proven or derived is rejected, naming the file', () => {
    expect(() => loadRecipes('x', io({ 'bad.md': '---\nname: bad\nstatus: done\nservices: [A]\nstartPages: [P]\n---\n' }))).toThrow(/bad\.md/);
  });

  test('a recipe with an empty start page, service or name is rejected, naming the file', () => {
    const file = (name: string, services: string, pages: string) =>
      io({ 'empty.md': `---\nname: ${name}\nstatus: proven\nservices: ${services}\nstartPages: ${pages}\n---\n` });
    expect(() => loadRecipes('x', file('a', '[A]', '[""]'))).toThrow(/empty\.md/);
    expect(() => loadRecipes('x', file('a', '[""]', '[P]'))).toThrow(/empty\.md/);
    expect(() => loadRecipes('x', file('""', '[A]', '[P]'))).toThrow(/empty\.md/);
  });

  test('a recipe file without front matter is rejected, naming the file', () => {
    expect(() => loadRecipes('x', io({ 'none.md': '# no front matter\n' }))).toThrow(/none\.md/);
  });

  test('a README.md in the recipes folder is not a recipe', () => {
    const recipe = '---\nname: a\nstatus: derived\nservices: [A]\nstartPages: [P]\n---\n';
    const recipes = loadRecipes('x', io({ 'README.md': '# Recipes\n', 'a.md': recipe, 'Readme.md': 'notes\n' }));
    expect(recipes.map((x) => x.name)).toEqual(['a']);
  });

  test('recorderRules stops at the next heading and unknown keys are ignored', () => {
    const text = '---\nname: a\nstatus: derived\nproven: free text\nservices: [A]\nstartPages: [P]\n---\n## Recorder rules\n\nPress Next.\n\n## Variants\n\nOther.\n';
    expect(loadRecipes('x', io({ 'a.md': text }))[0]!.recorderRules).toBe('Press Next.');
  });
});
