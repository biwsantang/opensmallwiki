import * as Effect from 'effect/Effect';
import { identity, pipe } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import { claimsPageReader } from '../claims/page-reader.js';
import { originalPlatformError } from '../shared/platform-error.js';
import { OpenWikiIgnore } from '../vendor/openwiki/ignore.js';
import { readWikiChanges } from './changes.js';
import { initEffect } from './init.js';
import { WikiOperationFailure } from './wiki.errors.js';
import { checkWikiEffect, listWikiEffect, WikiPages } from './wiki.js';
import type { Digest } from 'effect/crypto/Digest';
import type * as FileSystem from 'effect/FileSystem';
import type * as Path from 'effect/Path';

export const wikiPages = Layer.effect(
  WikiPages,
  Effect.gen(function* () {
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | Digest>();

    return WikiPages.of({
      show: (root, page) => claimsPageReader.show(root, page).pipe(Effect.provideContext(services)),
      check: (root, page) => claimsPageReader.check(root, page).pipe(Effect.provideContext(services)),
    });
  }),
);

const unwrapWikiPlatformCause = ({ operation, cause }: WikiOperationFailure) =>
  WikiOperationFailure.make({
    operation,
    cause: originalPlatformError(cause),
  });

export const changes = ({ root, baseline }: { root: string; baseline: string }) =>
  pipe(
    readWikiChanges({
      root,
      baseline,
      loadIgnore: (path) => OpenWikiIgnore.load(path),
    }),
    Effect.mapError((error) =>
      WikiOperationFailure.make({
        operation: 'changes',
        cause: Match.value(error).pipe(
          Match.tag('ChangesExternalError', ({ cause }) => cause),
          Match.orElse(identity),
        ),
      }),
    ),
    Effect.mapError(unwrapWikiPlatformCause),
  );

export const initWikiProgram = ({ path }: { path: string }) =>
  initEffect({ path }).pipe(
    Effect.mapError((error) =>
      WikiOperationFailure.make({
        operation: 'init',
        cause: Match.value(error).pipe(
          Match.tag('InstructionIOError', ({ cause }) => cause),
          Match.orElse(identity),
        ),
      }),
    ),
    Effect.mapError(unwrapWikiPlatformCause),
  );

export const checkWikiProgram = ({ root }: { root: string }) =>
  checkWikiEffect({ rootInput: root }).pipe(
    Effect.mapError((error) =>
      WikiOperationFailure.make({
        operation: 'check',
        cause: originalPlatformError(error),
      }),
    ),
  );

export const listWikiProgram = ({ root }: { root: string }) =>
  listWikiEffect({ rootInput: root }).pipe(
    Effect.mapError((error) =>
      WikiOperationFailure.make({
        operation: 'list',
        cause: originalPlatformError(error),
      }),
    ),
  );
