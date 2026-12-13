/**
 * The food catalogue the app searches: generic foods (AFCD, FNDDS), bundled into the Worker, and Open Food Facts
 * products from the public food index.
 *
 * Workers don't reliably let one request wait on a promise or I/O another request started, so each request gets its
 * own catalogue. Only the generic foods' index is shared: it is built from the bundled file with no I/O, so sharing
 * it is safe and spares rebuilding it on every request.
 */

import { CombinedCatalog } from "../../src/food/combined-catalog";
import type { FoodCatalog } from "../../src/food/catalog";
import { GenericIndex } from "../../src/food/generic-search";
import { GENERICS_FORMAT, type GenericsFile } from "../../src/food/generics-format";
import { StaticFoodCatalog } from "../../src/food/static-catalog";

/** Workers' fetch takes no `cache` mode but "no-store"; the index's files are small and change daily, so it is dropped. */
export function workerFetch(fetchImpl: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (input, init) => {
    if (!init || !("cache" in init)) return fetchImpl(input, init);
    const { cache: _cache, ...rest } = init;
    return fetchImpl(input, rest);
  };
}

/** Never fetched: the generic foods are given to the catalogue already indexed. */
const GENERICS_URL = "https://generics.invalid/generics.json";
const LICENCE_URL = "https://github.com/Froussios/fitbit-nutrition-portal";

/** The generic foods' search index, from the parsed src/food/data/generics.json. Pure computation, no I/O. */
export function genericIndex(generics: unknown, home?: string): GenericIndex {
  const file = generics as GenericsFile;
  if (file?.format !== GENERICS_FORMAT) throw new Error(`Generic foods format ${String(file?.format)} is not supported`);
  return new GenericIndex(file.foods, home);
}

/** A catalogue for one request. */
export function makeCatalog(opts: { indexUrl: string; generics: GenericIndex; home?: string; fetchImpl?: typeof fetch }): FoodCatalog {
  const products = new StaticFoodCatalog(opts.indexUrl, workerFetch(opts.fetchImpl), opts.home);
  return new CombinedCatalog(GENERICS_URL, products, LICENCE_URL, undefined, opts.home).useGenerics(opts.generics);
}
