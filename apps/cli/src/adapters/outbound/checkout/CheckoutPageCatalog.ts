import { nullIfNotFound, originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { discoverWikiPages, PageCatalog, PageCatalogFailure } from '@opensmallwiki/core/wiki/catalog';
import { WikiError } from '@opensmallwiki/core/wiki/errors';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Path from 'effect/Path';

const failed = (cause: unknown) => PageCatalogFailure.make({ cause: originalPlatformError(cause) });

export const checkoutPageCatalog = Layer.effect(
  PageCatalog,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    return PageCatalog.of({
      discover: Effect.fnUntraced(function* (rootInput) {
        const root = yield* fs.realPath(rootInput).pipe(Effect.mapError(failed));
        const wiki = paths.join(root, 'openwiki');
        yield* fs.lstat(wiki).pipe(
          Effect.filterOrFail(
            (info) => info.type === 'Directory',
            () => WikiError.make({ message: 'openwiki must be a directory, not a symlink' }),
          ),
          Effect.mapError(failed),
        );
        return yield* discoverWikiPages({
          root,
          entries: (parts) => fs.readDirectoryEntries(paths.join(wiki, ...parts)).pipe(Effect.mapError(failed)),
          claimsDirectory: nullIfNotFound(fs.lstat(paths.join(wiki, '.claims'))).pipe(
            Effect.map((info) => (info === null ? 'missing' : info.type === 'Directory' ? 'directory' : 'invalid')),
            Effect.mapError(failed),
          ),
        });
      }),
    });
  }),
);
