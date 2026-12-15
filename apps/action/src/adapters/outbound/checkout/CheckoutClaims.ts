import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { errorMessage, nullIfNotFound, originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { sha256Hex } from '@opensmallwiki/core/sha256';
import {
  claimSidecarParts,
  evidencePath,
  observeRepositoryEvidence,
  pagePartsEffect,
  parseLineRangeVersion,
  parseRepositoryEvidenceResource,
  parseWikiIgnore,
  supportedEvidence,
  validateSidecar,
} from '@opensmallwiki/core/wiki/checkout-format';
import { ClaimReader, ClaimReadFailure } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { EvidenceObservationFailure, EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { decodeJsonEffect } from '@opensmallwiki/shared-utils/json';
import { Digest } from 'effect/crypto/Digest';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Path from 'effect/Path';
import { split } from 'effect/String';
import { createHash } from 'node:crypto';
import type { PlatformError } from 'effect/PlatformError';

const invalid = (message: string) => ClaimsError.make({ code: 'invalid', message });

const checkoutPaths = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const safePath = Effect.fn('safeCheckoutPath')(function* (root: string, parts: readonly string[], allowMissing = false) {
    let path = root;
    let missing = false;
    for (const part of parts) {
      path = paths.join(path, part);
      if (missing) continue;
      const stat = fs.lstat(path);
      const info = yield* Effect.filterOrFail(
        allowMissing ? nullIfNotFound(stat) : stat,
        (entry) => entry?.type !== 'SymbolicLink',
        () => invalid('Symlink path is not supported'),
      );
      missing = info === null;
    }
    return path;
  });
  return { fs, paths, safePath };
});

const readFailure = (cause: unknown) => ClaimReadFailure.make({ cause: originalPlatformError(cause) });
const observationFailure = (cause: unknown) => EvidenceObservationFailure.make({ cause, detail: errorMessage(cause) });

const claimReader = Layer.effect(
  ClaimReader,
  Effect.gen(function* () {
    const { fs, paths, safePath } = yield* checkoutPaths;
    const digest = yield* Digest;
    const readIfPresent = <A>(operation: Effect.Effect<A, PlatformError>) =>
      operation.pipe(
        nullIfNotFound,
        Effect.mapError((cause) => invalid(`Cannot read sidecar: ${errorMessage(cause)}`)),
      );

    return ClaimReader.of({
      open: Effect.fnUntraced(function* ({ root: input, page }) {
        const root = yield* fs.realPath(paths.resolve(input));
        const parts = yield* pagePartsEffect({ page });
        const markdown = yield* safePath(root, ['openwiki', ...parts]);
        yield* Effect.filterOrFail(
          fs.lstat(markdown),
          (info) => info.type === 'File',
          () => invalid('Page is not a regular file'),
        );
        const sidecarPath = yield* safePath(root, claimSidecarParts(parts), true);
        const info = yield* Effect.filterOrFail(
          readIfPresent(fs.lstat(sidecarPath)),
          (entry) => entry === null || entry.type === 'File',
          () => invalid('Sidecar must be a regular file'),
        );
        const bytes = info === null ? null : yield* readIfPresent(fs.readFile(sidecarPath));
        const sidecar =
          bytes === null
            ? null
            : yield* decodeJsonEffect({ input: bytes }).pipe(
                Effect.mapError(({ cause }) => invalid(`Cannot read sidecar: ${errorMessage(cause)}`)),
                Effect.flatMap((parsed) => validateSidecar(parsed).pipe(Effect.mapError(({ message }) => invalid(message)))),
              );
        return {
          root,
          sidecar,
          readPageVersion: fs.readFile(markdown).pipe(
            Effect.flatMap((value) => sha256Hex({ value }).pipe(Effect.provideService(Digest, digest))),
            Effect.map((hash) => `sha256:${hash}`),
            Effect.mapError(readFailure),
          ),
        };
      }, Effect.mapError(readFailure)),
    });
  }),
);

const evidenceSource = Layer.effect(
  EvidenceSource,
  Effect.gen(function* () {
    const { fs, paths, safePath } = yield* checkoutPaths;
    const unresolved = () => observationFailure(invalid('Evidence file or line range cannot be resolved'));
    const format = {
      parse: parseRepositoryEvidenceResource,
      parseLineVersion: (version: string) => Boolean(parseLineRangeVersion(version)),
    };
    return EvidenceSource.of({
      supports: (item) => supportedEvidence({ item, adapter: format }),
      observe: Effect.fnUntraced(function* ({ root, resource, previousVersion }) {
        yield* Effect.fromResult(evidencePath(resource)).pipe(Effect.mapError(observationFailure));
        const reference = yield* Effect.try({ try: () => format.parse(resource), catch: observationFailure });
        yield* safePath(root, split(reference.path, '/')).pipe(Effect.mapError(observationFailure));
        const ignoreText = yield* nullIfNotFound(fs.readFileString(paths.join(root, '.openwikiignore'))).pipe(
          Effect.mapError(observationFailure),
        );
        if (parseWikiIgnore(ignoreText ?? '').ignores(reference.path)) {
          return yield* observationFailure(invalid(`Evidence path is excluded by .openwikiignore: ${reference.path}`));
        }
        const candidate = paths.resolve(root, reference.path);
        const relative = paths.relative(root, candidate);
        if (relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) {
          return yield* observationFailure(invalid(`Evidence path escapes the repository: ${reference.path}`));
        }

        const readSource = Effect.gen(function* () {
          const info = yield* fs.lstat(candidate);
          if (info.type === 'SymbolicLink') {
            return yield* invalid(`Evidence cannot reference a symbolic link: ${reference.path}`);
          }
          if (info.type !== 'File') return null;
          const physical = yield* fs.realPath(candidate);
          if (physical !== candidate) {
            return yield* invalid(`Evidence path traverses a symbolic link or filesystem alias: ${reference.path}`);
          }
          return yield* fs.readFile(physical);
        });
        const bytes = yield* readSource.pipe(
          Effect.catchTag('PlatformError', (failure) =>
            nullIfNotFound(Effect.fail(failure)).pipe(
              Effect.mapError((cause) => invalid(`Unable to read evidence ${reference.path}: ${errorMessage(cause)}`)),
            ),
          ),
          Effect.mapError(observationFailure),
        );
        if (bytes === null) return yield* unresolved();
        const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
        const observed = yield* Effect.try({
          try: () =>
            observeRepositoryEvidence({
              ...reference,
              source,
              previousVersion,
              hash: (text) => createHash('sha256').update(text).digest('hex'),
            }),
          catch: observationFailure,
        });
        return yield* Effect.filterOrFail(Effect.succeed(observed), (item) => item !== null, unresolved);
      }),
    });
  }),
);

export const checkoutClaims = Layer.merge(claimReader, evidenceSource);
