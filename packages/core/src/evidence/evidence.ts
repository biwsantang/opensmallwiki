import { flatten, some } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import { isTruthy } from 'effect/Predicate';
import * as Result from 'effect/Result';
import { includes, slice, split, toLowerCase } from 'effect/String';
import { errorMessage, nullIfNotFound } from '../shared/platform-error.js';
import { EvidenceExternalError, unwrapEvidenceFailure } from './evidence.errors.js';
import type * as EvidenceTypes from '../types/evidence.types.js';

export type { Evidence, EvidenceAdapter } from '../types/evidence.types.js';

export class EvidenceRepository extends Context.Service<EvidenceRepository, EvidenceTypes.EvidenceAdapter>()(
  '@opensmallwiki/core/evidence/evidence/EvidenceRepository',
) {}

const evidencePattern = /^repo-file-v1:sha256:[a-f0-9]{64}$/u;

export const safePathEffect = Effect.fn('safePath')(function* ({
  root,
  parts,
  allowMissing = false,
}: {
  root: string;
  parts: readonly string[];
  allowMissing?: boolean;
}) {
  const adapter = yield* EvidenceRepository;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  let path = root;
  let missing = false;

  const inspect = Effect.fnUntraced(function* (candidate: string) {
    const stat = fs.lstat(candidate);
    return yield* Effect.filterOrFail(
      allowMissing ? nullIfNotFound(stat) : stat,
      (entry) => entry?.type !== 'SymbolicLink',
      () => adapter.error('Symlink path is not supported'),
    );
  });

  for (const part of parts) {
    path = paths.join(path, part);
    missing = missing || (yield* inspect(path)) === null;
  }

  return path;
});

export const supportedEvidence = <Range>({
  item,
  adapter,
}: {
  item: EvidenceTypes.Evidence;
  adapter: Pick<EvidenceTypes.EvidenceAdapter<Range>, 'parse' | 'parseLineVersion'>;
}): boolean =>
  Result.getOrElse(
    Result.try(() =>
      isTruthy(adapter.parse(item.resource).range) ? adapter.parseLineVersion(item.version) : evidencePattern.test(item.version),
    ),
    () => false,
  );

export const resolveEvidenceEffect = Effect.fn('resolveEvidence')(function* ({
  root,
  resource,
  previousVersion,
}: {
  root: string;
  resource: string;
  previousVersion?: string;
}) {
  const adapter = yield* EvidenceRepository;
  const rawPath = split(slice(resource, 'repo://'.length), '#')[0];

  const decoding = Result.try({
    try: () => decodeURIComponent(rawPath),
    catch: () => adapter.error('Invalid evidence path encoding'),
  });

  yield* decoding.pipe(
    Result.filterOrFail(
      (path) =>
        !includes(path, '\\') &&
        !some(split(path, '/'), (part) => part.length === 0 || part === '.' || part === '..' || toLowerCase(part) === '.git'),
      () => adapter.error('Invalid evidence path'),
    ),
    Effect.fromResult,
  );

  const parsed = yield* Effect.try({
    try: () => adapter.parse(resource),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  });

  yield* safePathEffect({ root, parts: split(parsed.path, '/') });

  const resolving = Effect.tryPromise({
    try: () => adapter.resolve(root, resource, previousVersion),
    catch: (cause) => EvidenceExternalError.make({ cause }),
  });

  return yield* Effect.filterOrFail(
    resolving,
    (evidence): evidence is EvidenceTypes.Evidence => isTruthy(evidence),
    () => adapter.error('Evidence file or line range cannot be resolved'),
  );
});

export const evidenceIssuesEffect = Effect.fn('evidenceIssues')(function* ({
  root,
  claims,
}: {
  root: string;
  claims: readonly EvidenceTypes.EvidenceClaim[];
}) {
  const adapter = yield* EvidenceRepository;

  const checkVersion = ({ claim, item }: { claim: EvidenceTypes.EvidenceClaim; item: EvidenceTypes.Evidence }) => {
    const resolving = resolveEvidenceEffect({
      root,
      resource: item.resource,
      previousVersion: item.version,
    });

    return Effect.match(resolving, {
      onFailure: (failure): Result.Result<EvidenceTypes.EvidenceIssue, void> =>
        Result.succeed({
          code: 'evidence_unresolved',
          claimId: claim.id,
          resource: item.resource,
          message: errorMessage(unwrapEvidenceFailure(failure)),
        }),
      onSuccess: (resolved): Result.Result<EvidenceTypes.EvidenceIssue, void> =>
        matchBoolean(resolved.version === item.version, {
          onTrue: () => Result.failVoid,
          onFalse: () =>
            Result.succeed({
              code: 'evidence_changed',
              claimId: claim.id,
              resource: item.resource,
            }),
        }),
    });
  };

  const issuesByClaim = yield* Effect.forEach(
    claims,
    (claim) =>
      Effect.filterMapEffect(
        claim.evidence,
        (item) =>
          matchBoolean(supportedEvidence({ item, adapter }), {
            onTrue: () => checkVersion({ claim, item }),
            onFalse: () =>
              Effect.succeed(
                Result.succeed<EvidenceTypes.EvidenceIssue>({
                  code: 'evidence_version_unsupported',
                  claimId: claim.id,
                  resource: item.resource,
                }),
              ),
          }),
        { concurrency: 1 },
      ),
    { concurrency: 1 },
  );

  return flatten(issuesByClaim);
});
