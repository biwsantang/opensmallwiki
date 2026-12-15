import { flatten } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import * as Match from 'effect/Match';
import type { PageCatalog } from '../domain/ports/PageCatalog.js';
import type { ClaimsPageTarget } from '../domain/model/ClaimTypes.js';
import type { checkClaims } from './CheckClaims.js';

export const checkWiki = Effect.fn('WikiRead.checkWiki')(function* (
  rootInput: string,
  catalog: PageCatalog['Service'],
  check: (target: ClaimsPageTarget) => ReturnType<typeof checkClaims>,
) {
  const { root, pages, issues } = yield* catalog.discover(rootInput);

  const pageIssues = yield* Effect.forEach(
    pages,
    (name) => {
      const page = `/openwiki/${name}`;
      return Effect.match(check({ root, page }), {
        onSuccess: (result) => Array.from(result.issues, (issue) => ({ page, ...issue })),
        onFailure: ({ cause }) => [{ code: 'page_check_error', page, message: cause instanceof Error ? cause.message : undefined }],
      });
    },
    { concurrency: 1 },
  );

  const allIssues = [...issues, ...flatten(pageIssues)];

  const status = pipe(
    Match.value({ issues: allIssues.length, pages: pages.length }),
    Match.when(
      ({ issues: count }) => count > 0,
      () => 'issues' as const,
    ),
    Match.when({ pages: 0 }, () => 'empty' as const),
    Match.orElse(() => 'ok' as const),
  );

  return {
    status,
    pagesChecked: pages.length,
    issues: allIssues,
  };
});
