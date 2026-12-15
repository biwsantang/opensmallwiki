import {
  observeRepositoryEvidence,
  parseLineRangeVersion,
  parseRepositoryEvidenceResource,
  parseWikiIgnore,
} from '@opensmallwiki/core/wiki/checkout-format';
import { createHash } from 'node:crypto';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { nullIfNotFound, originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Path from 'effect/Path';
import { EvidenceRepository } from './CheckoutEvidence.js';
import { EvidenceExternalError } from './EvidenceErrors.js';
import type { PlatformError } from 'effect/PlatformError';

export const loadWikiIgnore = (root: string, fs: FileSystem.FileSystem, paths: Path.Path) =>
  Effect.map(nullIfNotFound(fs.readFile(paths.join(root, '.openwikiignore'))), (bytes) =>
    parseWikiIgnore(bytes === null ? '' : Buffer.from(bytes).toString('utf8')),
  );

const externalFailure = (cause: unknown) => EvidenceExternalError.make({ cause });

function evidenceReadFailure(reference: string, failure: unknown) {
  const cause = originalPlatformError(failure);
  if (cause instanceof Error && !('code' in cause)) return externalFailure(cause);
  return externalFailure(
    new Error(`Unable to read evidence ${reference}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause }),
  );
}

export const evidenceFormat = {
  parse: parseRepositoryEvidenceResource,
  parseLineVersion: (version: string) => Boolean(parseLineRangeVersion(version)),
  error: (message: string) => ClaimsError.make({ message, code: 'invalid' }),
};

export const CheckoutEvidenceFilesLive = Layer.effect(
  EvidenceRepository,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    const resolve: EvidenceRepository['Service']['resolve'] = Effect.fnUntraced(function* (root, resource, previousVersion) {
      const ignore = yield* loadWikiIgnore(root, fs, paths).pipe(
        Effect.mapError((failure) => externalFailure(originalPlatformError(failure))),
      );
      const reference = yield* Effect.try({ try: () => parseRepositoryEvidenceResource(resource), catch: externalFailure });
      if (ignore.ignores(reference.path)) {
        return yield* externalFailure(new Error(`Evidence path is excluded by .openwikiignore: ${reference.path}`));
      }

      const candidate = paths.resolve(root, reference.path);
      const relative = paths.relative(root, candidate);
      if (relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) {
        return yield* externalFailure(new Error(`Evidence path escapes the repository: ${reference.path}`));
      }

      const read = <A>(operation: Effect.Effect<A, PlatformError>) =>
        nullIfNotFound(operation).pipe(Effect.mapError((failure) => evidenceReadFailure(reference.path, failure)));
      const metadata = yield* read(fs.lstat(candidate));
      if (metadata?.type === 'SymbolicLink') {
        return yield* externalFailure(new Error(`Evidence cannot reference a symbolic link: ${reference.path}`));
      }
      if (metadata?.type !== 'File') return null;
      const physical = yield* read(fs.realPath(candidate));
      if (physical === null) return null;
      if (physical !== candidate) {
        return yield* externalFailure(new Error(`Evidence path traverses a symbolic link or filesystem alias: ${reference.path}`));
      }
      const bytes = yield* read(fs.readFile(physical));
      if (bytes === null) return null;
      return yield* Effect.try({
        try: () =>
          observeRepositoryEvidence({
            ...reference,
            source: Buffer.from(bytes).toString('utf8'),
            previousVersion,
            hash: (text) => createHash('sha256').update(text).digest('hex'),
          }),
        catch: externalFailure,
      });
    });

    return EvidenceRepository.of({ ...evidenceFormat, resolve });
  }),
);
