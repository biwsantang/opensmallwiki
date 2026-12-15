import { flatMap, flatten, map } from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import { isTruthy } from 'effect/Predicate';
import { localeCompare } from 'effect/String';
import { ClaimReader, type ClaimReadFailure } from '../domain/ports/ClaimReader.js';
import { EvidenceSource } from '../domain/ports/EvidenceSource.js';
import { PageCatalog, type PageCatalogFailure } from '../domain/ports/PageCatalog.js';
import { checkEvidence } from './EvidenceChecks.js';
import type { ClaimsIssue, ClaimsPageTarget, Sidecar } from '../domain/model/ClaimTypes.js';
import type { WikiIssue, WikiPageListing } from '../domain/model/WikiTypes.js';

interface ListPagesResult {
  scope: 'materialized';
  pages: WikiPageListing[];
  issues: WikiIssue[];
}

interface CheckWikiResult {
  status: 'ok' | 'issues' | 'empty';
  pagesChecked: number;
  issues: WikiIssue[];
}

interface ShowClaimsResult {
  page: string;
  sidecar: Sidecar | null;
}

interface CheckClaimsResult {
  page: string;
  status: 'ok' | 'issues';
  issues: ClaimsIssue[];
}

interface WikiReadServiceShape {
  readonly listPages: (root: string) => Effect.Effect<ListPagesResult, PageCatalogFailure>;
  readonly checkWiki: (root: string) => Effect.Effect<CheckWikiResult, PageCatalogFailure>;
  readonly showClaims: (target: ClaimsPageTarget) => Effect.Effect<ShowClaimsResult, ClaimReadFailure>;
  readonly checkClaims: (target: ClaimsPageTarget) => Effect.Effect<CheckClaimsResult, ClaimReadFailure>;
}

export class WikiReadService extends Context.Service<WikiReadService, WikiReadServiceShape>()(
  '@opensmallwiki/core/wiki/application/WikiRead',
) {}

export const WikiReadServiceLive = Layer.effect(
  WikiReadService,
  Effect.gen(function* () {
    const catalog = yield* PageCatalog;
    const reader = yield* ClaimReader;
    const evidence = yield* EvidenceSource;
    const showClaims: WikiReadServiceShape['showClaims'] = (target) =>
      Effect.map(reader.open(target), ({ sidecar }) => ({ page: target.page, sidecar }));

    const checkClaims: WikiReadServiceShape['checkClaims'] = Effect.fn('WikiRead.checkClaims')(function* (target) {
      const { root, sidecar, readPageVersion } = yield* reader.open(target);
      if (sidecar === null) {
        return { page: target.page, status: 'issues' as const, issues: [{ code: 'sidecar_missing' }] satisfies ClaimsIssue[] };
      }
      const evidenceIssues = yield* checkEvidence({ root, claims: sidecar.claims }, evidence);
      const version = yield* readPageVersion;
      const issues: ClaimsIssue[] = version === sidecar.pageVersion ? evidenceIssues : [{ code: 'page_changed' }, ...evidenceIssues];
      return { page: target.page, status: issues.length === 0 ? ('ok' as const) : ('issues' as const), issues };
    });

    const checkWiki: WikiReadServiceShape['checkWiki'] = Effect.fn('WikiRead.checkWiki')(function* (rootInput) {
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
      return { status, pagesChecked: pages.length, issues: allIssues };
    });

    const listPages: WikiReadServiceShape['listPages'] = Effect.fn('WikiRead.listPages')(function* (rootInput) {
      const { root, pages, issues } = yield* catalog.discover(rootInput);
      const results = yield* Effect.forEach(
        pages,
        (name) => {
          const page = `/openwiki/${name}`;
          return Effect.match(showClaims({ root, page }), {
            onSuccess: ({ sidecar }) => ({
              listing: {
                page,
                sidecar: isTruthy(sidecar) ? 'present' : 'missing',
                claims: sidecar?.claims.length ?? null,
              } satisfies WikiPageListing,
              issues: [],
            }),
            onFailure: ({ cause }) => ({
              listing: { page, sidecar: 'invalid', claims: null } satisfies WikiPageListing,
              issues: [{ code: 'page_read_error', page, message: cause instanceof Error ? cause.message : undefined }],
            }),
          });
        },
        { concurrency: 1 },
      );
      const listings = map(results, (result) => result.listing);
      listings.sort((a, b) => localeCompare(a.page, b.page));
      return { scope: 'materialized' as const, pages: listings, issues: [...issues, ...flatMap(results, (result) => result.issues)] };
    });

    return WikiReadService.of({ listPages, checkWiki, showClaims, checkClaims });
  }),
);
