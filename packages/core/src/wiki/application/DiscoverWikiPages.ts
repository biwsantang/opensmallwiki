import { flatMap, join } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import { endsWith, replace, startsWith } from 'effect/String';
import { isStructuralPage } from '../../shared/validation.js';
import type { WikiIssue } from '../domain/model/WikiTypes.js';
import type { PageCatalogFailure, PageInventory } from '../domain/ports/PageCatalog.js';

export const discoverWikiPages = Effect.fn('discoverWikiPages')(function* ({
  root,
  entries,
  claimsDirectory,
}: {
  root: string;
  entries: (parts: readonly string[]) => Effect.Effect<readonly { name: string; type: string }[], PageCatalogFailure>;
  claimsDirectory: Effect.Effect<'missing' | 'directory' | 'invalid', PageCatalogFailure>;
}): Effect.fn.Return<PageInventory, PageCatalogFailure> {
  const pages: string[] = [];
  const sidecars: string[] = [];
  const issues: WikiIssue[] = [];

  const walk = Effect.fn('walkWiki')(function* (
    parent: readonly string[],
    destination: string[],
    sidecarsOnly: boolean,
  ): Effect.fn.Return<void, PageCatalogFailure> {
    const children = yield* entries(sidecarsOnly ? ['.claims', ...parent] : parent);
    for (const entry of children) {
      if (startsWith(entry.name, '.')) continue;
      const parts = [...parent, entry.name];
      const name = join(parts, '/');
      yield* Match.value(entry.type).pipe(
        Match.when('SymbolicLink', () =>
          Effect.sync(() => {
            issues.push({ code: 'symlink_skipped', path: name });
          }),
        ),
        Match.when('Directory', () => walk(parts, destination, sidecarsOnly)),
        Match.orElse(() =>
          Effect.sync(() => {
            if (!endsWith(entry.name, sidecarsOnly ? '.json' : '.md')) return;
            if (!sidecarsOnly && isStructuralPage({ filename: entry.name })) return;
            if (entry.type === 'File') {
              destination.push(name);
              return;
            }
            issues.push({ code: 'unsupported_file_type', path: sidecarsOnly ? `.claims/${name}` : name });
          }),
        ),
      );
    }
  });

  yield* walk([], pages, false);
  const claims = yield* claimsDirectory;
  yield* matchBoolean(claims === 'directory', { onTrue: () => walk([], sidecars, true), onFalse: () => Effect.void });

  const pageNames = new Set(pages);
  const orphanIssues = flatMap(sidecars, (sidecar) => {
    const page = replace(sidecar, /\.json$/u, '.md');
    return pageNames.has(page) ? [] : [{ code: 'orphan_sidecar', page: `/openwiki/${page}` }];
  });

  return {
    root,
    pages,
    issues: [...issues, ...(claims === 'invalid' ? [{ code: 'invalid_claims_directory' }] : []), ...orphanIssues],
  };
});
