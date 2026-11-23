import type { ProductProfile } from './profile.ts';

/** An area path as lowercase segments, ignoring empty ones (leading or trailing backslashes). */
function segments(areaPath: string): string[] {
  return areaPath
    .split('\\')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '');
}

/**
 * The product a work item belongs to: the profile with an area path that is the
 * item's area path or an ancestor of it. When several match, the deepest one
 * wins. Matching is by whole path segment, so `...\Banking2` is not under
 * `...\Banking`.
 */
export function selectProduct(products: ProductProfile[], areaPath: string): ProductProfile | undefined {
  const item = segments(areaPath);
  let best: { product: ProductProfile; depth: number } | undefined;
  for (const product of products) {
    for (const candidate of product.areaPaths) {
      const own = segments(candidate);
      if (own.length === 0 || own.length > item.length) continue;
      if (!own.every((part, i) => part === item[i])) continue;
      if (!best || own.length > best.depth) best = { product, depth: own.length };
    }
  }
  return best?.product;
}
