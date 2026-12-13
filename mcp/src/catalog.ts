/**
 * The food catalogue the app searches: generic foods (AFCD, FNDDS), bundled into the Worker, and Open Food Facts
 * products from the public food index. Public data only, so one copy serves every request an isolate handles.
 */

import { CombinedCatalog } from "../../src/food/combined-catalog";
import type { FoodCatalog } from "../../src/food/catalog";
import { StaticFoodCatalog } from "../../src/food/static-catalog";

/** Workers' fetch takes no `cache` mode but "no-store"; the index's files are small and change daily, so it is dropped. */
export function workerFetch(fetchImpl: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (input, init) => {
    if (!init || !("cache" in init)) return fetchImpl(input, init);
    const { cache: _cache, ...rest } = init;
    return fetchImpl(input, rest);
  };
}

const GENERICS_URL = "https://generics.invalid/generics.json";

/**
 * The catalogue, with the generic foods served from `generics` (the parsed src/food/data/generics.json) rather than
 * fetched, since only the app's own site hosts that file.
 */
export function makeCatalog(opts: { indexUrl: string; generics: unknown; home?: string; fetchImpl?: typeof fetch }): FoodCatalog {
  const net = workerFetch(opts.fetchImpl);
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === GENERICS_URL) return Promise.resolve(Response.json(opts.generics));
    return net(input, init);
  };
  const products = new StaticFoodCatalog(opts.indexUrl, fetchImpl, opts.home);
  const catalog = new CombinedCatalog(GENERICS_URL, products, "https://github.com/Froussios/fitbit-nutrition-portal", fetchImpl, opts.home);
  void catalog.load().catch(() => undefined);
  return catalog;
}
