import { initNonEmpty, isArray, lastNonEmpty, some } from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { flow } from 'effect/Function';
import * as Path from 'effect/Path';
import { isString } from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { endsWith, includes, slice, split, startsWith } from 'effect/String';
import { EvidenceRepository, safePathEffect } from '../evidence/evidence.js';
import { decodeJsonEffect } from '../shared/json.js';
import { errorMessage, nullIfNotFound } from '../shared/platform-error.js';
import {
  claimText,
  hasOnlyKeys,
  isStructuralPage,
} from '../shared/validation.js';
import { SidecarValidationError } from './claims.errors.js';
import type { ClaimsPageTarget, Sidecar } from '../types/claims.types.js';
import type { NonEmptyArray } from 'effect/Array';
import type { PlatformError } from 'effect/PlatformError';

export { SidecarValidationError } from './claims.errors.js';

const hasSidecarKeys = hasOnlyKeys({
  allowed: ['schemaVersion', 'pageVersion', 'claims', 'verification'],
});

const hasVerificationKeys = hasOnlyKeys({ allowed: ['by', 'at'] });
const hasClaimKeys = hasOnlyKeys({ allowed: ['id', 'statement', 'evidence'] });
const hasEvidenceKeys = hasOnlyKeys({ allowed: ['resource', 'version'] });

const decodeSidecarEnvelope = Schema.decodeUnknownEffect(Schema.declare((candidate): candidate is Sidecar => hasSidecarKeys(candidate) &&
      candidate.schemaVersion === 1 &&
      isString(candidate.pageVersion) &&
      /^sha256:[a-f0-9]{64}$/u.test(candidate.pageVersion) &&
      isArray(candidate.claims)));

export const validateSidecar = Effect.fn('validateSidecar')(
  decodeSidecarEnvelope,
  Effect.mapError(() => SidecarValidationError.make({ message: 'Invalid sidecar' }),
  ),
  Effect.flatMap((sidecar) => {
    const validated = Result.gen(function* () {
      yield* Result.filterOrFail(
        Result.succeed(sidecar),
        (candidate) => candidate.verification === undefined ||
          (hasVerificationKeys(candidate.verification) &&
            claimText(candidate.verification.by) &&
            claimText(candidate.verification.at)),
        () => SidecarValidationError.make({ message: 'Invalid verification' }),
      );

      const ids = new Set<string>();

      for (const claim of sidecar.claims) {
        yield* Result.filterOrFail(
          Result.succeed(claim),
          (candidate) => hasClaimKeys(candidate) &&
            claimText(candidate.id) &&
            !ids.has(candidate.id) &&
            claimText(candidate.statement) &&
            isArray(candidate.evidence) &&
            candidate.evidence.length > 0,
          () => SidecarValidationError.make({
            message: 'Invalid or duplicate Claim',
          }),
        );
        ids.add(claim.id);
        const resources = new Set<string>();

        for (const item of claim.evidence) {
          yield* Result.filterOrFail(
            Result.succeed(item),
            (candidate) => hasEvidenceKeys(candidate) &&
              claimText(candidate.resource) &&
              claimText(candidate.version) &&
              !resources.has(candidate.resource),
            () => SidecarValidationError.make({
              message: 'Invalid or duplicate evidence',
            }),
          );
          resources.add(item.resource);
        }
      }

      return sidecar;
    });

    return Effect.fromResult(validated);
  }),
);

export const pagePartsEffect = Effect.fn('pageParts')(function* ({
  page,
}: {
  page: string;
}): Effect.fn.Return<NonEmptyArray<string>, Error, EvidenceRepository> {
  const adapter = yield* EvidenceRepository;

  const validPage = yield* Effect.succeed(page).pipe(
    Effect.filterOrFail(
      (value) => isString(value) &&
        startsWith(value, '/openwiki/') &&
        endsWith(value, '.md'),
      () => adapter.error('Page must be an /openwiki/... .md path'),
    ),
  );

  const invalidPath = () => adapter.error('Invalid path');
  return yield* Effect.succeed(slice(validPage, '/openwiki/'.length)).pipe(
    Effect.filterOrFail((path) => claimText(path) && !includes(path, '\\'), invalidPath),
    Effect.map(split('/')),
    Effect.filterOrFail(
      (segments: NonEmptyArray<string>) => !some(segments, (part) => part.length === 0 || startsWith(part, '.')),
      invalidPath,
    ),
    Effect.filterOrFail(
      (segments: NonEmptyArray<string>) => !isStructuralPage({ filename: lastNonEmpty(segments) }),
      () => adapter.error('Structural pages do not own Claims'),
    ),
  );
});

export const locationEffect = Effect.fn('claimsLocation')(function* ({
  root: rootInput,
  page,
}: ClaimsPageTarget) {
  const adapter = yield* EvidenceRepository;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const root = yield* fs.realPath(paths.resolve(rootInput));
  const parts = yield* pagePartsEffect({ page });
  const filename = lastNonEmpty(parts);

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
    parts: [
      'openwiki',
      '.claims',
      ...initNonEmpty(parts),
      `${slice(filename, 0, -3)}.json`,
    ],
    allowMissing: true,
  });

  return { root, markdown, sidecar, parts };
});

export const readSidecarEffect = Effect.fn('readClaimsSidecar')(function* ({
  path,
}: {
  path: string;
}) {
  const adapter = yield* EvidenceRepository;
  const fs = yield* FileSystem.FileSystem;

  const cannotRead = flow(errorMessage, (message) => adapter.error(`Cannot read sidecar: ${message}`),
  );

  const readIfPresent = <A>(operation: Effect.Effect<A, PlatformError>) => operation.pipe(
    nullIfNotFound,
    Effect.mapError(cannotRead),
  );

  const decode = Effect.fnUntraced(function* (bytes: Uint8Array) {
    const parsed = yield* decodeJsonEffect({ input: bytes }).pipe(
      Effect.mapError(({ cause }) => cannotRead(cause)),
    );

    return yield* validateSidecar(parsed).pipe(
      Effect.mapError((error) => adapter.error(error.message)),
    );
  });

  return yield* readIfPresent(fs.lstat(path)).pipe(
    Effect.filterOrFail((entry) => entry === null || entry.type === 'File', () => adapter.error('Sidecar must be a regular file')),
    Effect.flatMap((entry) => entry === null
      ? Effect.succeed(null)
      : readIfPresent(fs.readFile(path)),
    ),
    Effect.flatMap((bytes) => bytes === null ? Effect.succeed(null) : decode(bytes),
    ),
  );
});
