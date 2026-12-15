import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { flow } from 'effect/Function';
import * as Path from 'effect/Path';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { decodeJsonEffect } from '@opensmallwiki/shared-utils/json';
import { errorMessage, nullIfNotFound } from '@opensmallwiki/shared-utils/platform-error';
import { claimSidecarParts, pagePartsEffect, validateSidecar } from '@opensmallwiki/core/wiki/checkout-format';
import type { ClaimsPageTarget } from '@opensmallwiki/core/wiki/checkout-format';
import type { PlatformError } from 'effect/PlatformError';

const invalid = (message: string) => ClaimsError.make({ message, code: 'invalid' });

export const checkoutPaths = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const safePath = Effect.fn('safePath')(function* ({
    root,
    parts,
    allowMissing = false,
  }: {
    root: string;
    parts: readonly string[];
    allowMissing?: boolean;
  }) {
    let path = root;
    let missing = false;
    for (const part of parts) {
      path = paths.join(path, part);
      if (missing) continue;
      const stat = fs.lstat(path);
      const entry = yield* Effect.filterOrFail(
        allowMissing ? nullIfNotFound(stat) : stat,
        (info) => info?.type !== 'SymbolicLink',
        () => invalid('Symlink path is not supported'),
      );
      missing = entry === null;
    }
    return path;
  });

  const locate = Effect.fn('claimsLocation')(function* ({ root: rootInput, page }: ClaimsPageTarget) {
    const root = yield* fs.realPath(paths.resolve(rootInput));
    const parts = yield* pagePartsEffect({ page });

    const markdown = yield* safePath({ root, parts: ['openwiki', ...parts] });
    yield* Effect.filterOrFail(
      fs.lstat(markdown),
      (info) => info.type === 'File',
      () => invalid('Page is not a regular file'),
    );

    const sidecar = yield* safePath({ root, parts: claimSidecarParts(parts), allowMissing: true });
    return { root, markdown, sidecar, parts };
  });

  return { safePath, locate };
});

export const readSidecar = Effect.fn('readClaimsSidecar')(function* (fs: FileSystem.FileSystem, path: string) {
  const cannotRead = flow(errorMessage, (message) => invalid(`Cannot read sidecar: ${message}`));

  const readIfPresent = <A>(operation: Effect.Effect<A, PlatformError>) => operation.pipe(nullIfNotFound, Effect.mapError(cannotRead));

  const decode = Effect.fnUntraced(function* (bytes: Uint8Array) {
    const parsed = yield* decodeJsonEffect({ input: bytes }).pipe(Effect.mapError(({ cause }) => cannotRead(cause)));

    return yield* validateSidecar(parsed).pipe(Effect.mapError((error) => invalid(error.message)));
  });

  return yield* readIfPresent(fs.lstat(path)).pipe(
    Effect.filterOrFail(
      (entry) => entry === null || entry.type === 'File',
      () => invalid('Sidecar must be a regular file'),
    ),
    Effect.flatMap((entry) => (entry === null ? Effect.succeed(null) : readIfPresent(fs.readFile(path)))),
    Effect.flatMap((bytes) => (bytes === null ? Effect.succeed(null) : decode(bytes))),
  );
});
