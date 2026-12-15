import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { flow } from 'effect/Function';
import * as Path from 'effect/Path';
import { EvidenceRepository, safePathEffect } from './CheckoutEvidence.js';
import { decodeJsonEffect } from '@opensmallwiki/shared-utils/json';
import { errorMessage, nullIfNotFound } from '@opensmallwiki/shared-utils/platform-error';
import { claimSidecarParts, pagePartsEffect, validateSidecar } from '@opensmallwiki/core/wiki/checkout-format';
import type { ClaimsPageTarget } from '@opensmallwiki/core/wiki/checkout-format';
import type { PlatformError } from 'effect/PlatformError';

export const locationEffect = Effect.fn('claimsLocation')(function* ({ root: rootInput, page }: ClaimsPageTarget) {
  const adapter = yield* EvidenceRepository;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const root = yield* fs.realPath(paths.resolve(rootInput));
  const parts = yield* pagePartsEffect({ page });

  const markdown = yield* safePathEffect({
    root,
    parts: ['openwiki', ...parts],
  });

  yield* Effect.filterOrFail(
    fs.lstat(markdown),
    (info) => info.type === 'File',
    () => adapter.error('Page is not a regular file'),
  );

  const sidecar = yield* safePathEffect({
    root,
    parts: claimSidecarParts(parts),
    allowMissing: true,
  });

  return { root, markdown, sidecar, parts };
});

export const readSidecarEffect = Effect.fn('readClaimsSidecar')(function* ({ path }: { path: string }) {
  const adapter = yield* EvidenceRepository;
  const fs = yield* FileSystem.FileSystem;

  const cannotRead = flow(errorMessage, (message) => adapter.error(`Cannot read sidecar: ${message}`));

  const readIfPresent = <A>(operation: Effect.Effect<A, PlatformError>) => operation.pipe(nullIfNotFound, Effect.mapError(cannotRead));

  const decode = Effect.fnUntraced(function* (bytes: Uint8Array) {
    const parsed = yield* decodeJsonEffect({ input: bytes }).pipe(Effect.mapError(({ cause }) => cannotRead(cause)));

    return yield* validateSidecar(parsed).pipe(Effect.mapError((error) => adapter.error(error.message)));
  });

  return yield* readIfPresent(fs.lstat(path)).pipe(
    Effect.filterOrFail(
      (entry) => entry === null || entry.type === 'File',
      () => adapter.error('Sidecar must be a regular file'),
    ),
    Effect.flatMap((entry) => (entry === null ? Effect.succeed(null) : readIfPresent(fs.readFile(path)))),
    Effect.flatMap((bytes) => (bytes === null ? Effect.succeed(null) : decode(bytes))),
  );
});
