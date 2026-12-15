import { flatten } from 'effect/Array';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import * as Match from 'effect/Match';
import { PageCatalog } from '../domain/ports/PageCatalog.js';
import { checkClaims } from './CheckClaims.js';

export const checkWiki = Effect.fn('checkWiki')(function* ({ rootInput }: { rootInput: string }) {
  const catalog = yield* PageCatalog;
  const { root, pages, issues } = yield* catalog.discover(rootInput);

  const pageIssues = yield* Effect.forEach(
    pages,
    (name) => {
      const page = `/openwiki/${name}`;
      return Effect.match(checkClaims({ root, page }), {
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
