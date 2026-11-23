import { loadProfiles } from '../../src/products/profile.ts';
import type { ProductProfile } from '../../src/products/profile.ts';

/** The real product profiles, with the Banking repo at /repos/banking. */
export function testProducts(): ProductProfile[] {
  return loadProfiles('products', '/repos', { banking: '/repos/banking' });
}
