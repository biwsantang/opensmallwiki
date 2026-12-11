import { initNonEmpty, prepend } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Match from 'effect/Match';
import * as Path from 'effect/Path';
import { evidenceIssuesEffect, safePathEffect } from '../evidence/evidence.js';
import { createEvidenceAdapter } from '../evidence/resolver.js';
import {
  parsePackageVersion,
  serializeIndentedJsonText,
} from '../shared/json.js';
import { sha256Hex } from '../shared/sha256.js';
import { PackageVersionError } from './claims.errors.js';
import { applyDecisionsEffect, validateDecisionsEffect } from './decisions.js';
import { ClaimsError } from './error.js';
import { saveEffect } from './save.js';
import { locationEffect, readSidecarEffect } from './sidecar.js';
import type * as ClaimsTypes from '../types/claims.types.js';

export type { UpdateAdapter } from '../types/claims.types.js';

export const evidenceAdapter = createEvidenceAdapter({
  error: (message) => ClaimsError.make({ message, code: 'invalid' }),
});

export const showEffect = Effect.fn('showClaims')(function* (target: ClaimsTypes.ClaimsPageTarget) {
  const paths = yield* locationEffect(target);
  return {
    page: target.page,
    sidecar: yield* readSidecarEffect({ path: paths.sidecar }),
  };
});

export const checkEffect = Effect.fn('checkClaims')(function* (target: ClaimsTypes.ClaimsPageTarget) {
  const { page } = target;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* locationEffect(target);
  const sidecar = yield* readSidecarEffect({ path: paths.sidecar });

  const issues: ClaimsTypes.ClaimsIssue[] = yield* Match.value(sidecar).pipe(
    Match.when(null, () => Effect.succeed([{ code: 'sidecar_missing' as const }])),
    Match.orElse((current) => Effect.gen(function* () {
      const evidenceIssues = yield* evidenceIssuesEffect({
        root: paths.root,
        claims: current.claims,
      });

      const pageBytes = yield* fs.readFile(paths.markdown);
      const digest = yield* sha256Hex({ value: pageBytes });
      return `sha256:${digest}` === current.pageVersion
        ? evidenceIssues
        : prepend(evidenceIssues, { code: 'page_changed' as const });
    })),
  );

  return { page, status: issues.length === 0 ? 'ok' : 'issues', issues };
});

export const updateEffect = Effect.fn('updateClaims')(function* <
  ProjectionError,
  ProjectionServices,
>({
  root,
  page,
  decisions,
  adapter: update,
}: ClaimsTypes.ClaimsPageTarget & {
  decisions: Parameters<typeof validateDecisionsEffect>[0];
  adapter: ClaimsTypes.UpdateAdapter<ProjectionError, ProjectionServices>;
}) {
  const validated = yield* validateDecisionsEffect(decisions);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = yield* locationEffect({ root, page });
  const old = yield* readSidecarEffect({ path: paths.sidecar });

  const { claims, summary } = yield* applyDecisionsEffect({
    root: paths.root,
    oldClaims: old?.claims ?? [],
    input: validated,
  });

  const packagePath = yield* Effect.mapError(
    path.fromFileUrl(update.packageJsonUrl),
    (error) => PackageVersionError.make({ cause: error.cause }),
  );

  const packageJson = yield* fs.readFileString(packagePath);

  const packageVersion = yield* Effect.mapError(
    parsePackageVersion({ text: packageJson }),
    ({ cause }) => PackageVersionError.make({ cause }),
  );

  const verification = yield* matchBoolean(claims.length > 0, {
    onFalse: () => Effect.undefined,
    onTrue: () => Effect.gen(function* () {
      return {
        by: `opensmallwiki/${String(packageVersion)}`,
        at: yield* Effect.map(DateTime.now, DateTime.formatIso),
      };
    }),
  });

  const value = yield* fs.readFile(paths.markdown);
  const currentPage = Buffer.from(value);

  const nextPage = yield* update.projectMetadata(
    currentPage,
    page,
    claims,
    verification,
  );

  const digest = yield* sha256Hex({ value: nextPage });

  const fields: ClaimsTypes.Sidecar = {
    schemaVersion: 1,
    pageVersion: `sha256:${digest}`,
    claims,
  };

  const sidecar =
    verification === undefined ? fields : { ...fields, verification };

  yield* fs.makeDirectory(path.dirname(paths.sidecar), { recursive: true });
  yield* safePathEffect({
    root: paths.root,
    parts: ['openwiki', '.claims', ...initNonEmpty(paths.parts)],
  });
  const sidecarJson = yield* Effect.orDie(serializeIndentedJsonText(sidecar));
  yield* saveEffect({
    markdown: paths.markdown,
    sidecar: paths.sidecar,
    currentPage,
    nextPage,
    sidecarContent: `${sidecarJson}\n`,
    uncertain: update.uncertain,
  });

  return { result: { page, sidecar }, summary };
});
