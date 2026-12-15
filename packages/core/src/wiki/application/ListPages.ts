import { flatMap, map } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { isTruthy } from 'effect/Predicate';
import { localeCompare } from 'effect/String';
import type { PageCatalog } from '../domain/ports/PageCatalog.js';
import type { ClaimsPageTarget } from '../domain/model/ClaimTypes.js';
import type { showClaims } from './ShowClaims.js';
import type { WikiPageListing } from '../domain/model/WikiTypes.js';

export const listPages = Effect.fn('WikiRead.listPages')(function* (
  rootInput: string,
  catalog: PageCatalog['Service'],
  show: (target: ClaimsPageTarget) => ReturnType<typeof showClaims>,
) {
  const { root, pages, issues } = yield* catalog.discover(rootInput);

  const results = yield* Effect.forEach(
    pages,
    (name) => {
      const page = `/openwiki/${name}`;
      return Effect.match(show({ root, page }), {
        onSuccess: ({ sidecar }) => ({
          listing: {
            page,
            sidecar: isTruthy(sidecar) ? 'present' : 'missing',
            claims: sidecar?.claims.length ?? null,
          } satisfies WikiPageListing,
          issues: [],
        }),
        onFailure: ({ cause }) => ({
          listing: {
            page,
            sidecar: 'invalid',
            claims: null,
          } satisfies WikiPageListing,
          issues: [{ code: 'page_read_error', page, message: cause instanceof Error ? cause.message : undefined }],
        }),
      });
    },
    { concurrency: 1 },
  );

  const listings = map(results, (result) => result.listing);
  listings.sort((a, b) => localeCompare(a.page, b.page));

  return {
    scope: 'materialized' as const,
    pages: listings,
    issues: [...issues, ...flatMap(results, (result) => result.issues)],
  };
});
