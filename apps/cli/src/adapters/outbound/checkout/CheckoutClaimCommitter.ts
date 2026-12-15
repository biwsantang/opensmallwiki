import { initNonEmpty } from 'effect/Array';
import * as Context from 'effect/Context';
import { SecureRandom } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { constVoid } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import { isPlatformError } from 'effect/PlatformError';
import { SaveFailure } from './ClaimsErrors.js';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { ClaimCommitter, ClaimCommitFailure } from '@opensmallwiki/core/wiki/ports/claim-committer';
import { evidenceAdapter } from './CheckoutClaimReader.js';
import { EvidenceRepository, safePathEffect } from './CheckoutEvidence.js';
import { locationEffect, readSidecarEffect } from './CheckoutSidecar.js';
import { serializeIndentedJsonText } from '@opensmallwiki/shared-utils/json';
import { writeStagedFile } from './StagedFile.js';
import type { ClaimUpdateTarget } from '@opensmallwiki/core/wiki/ports/claim-committer';

export interface SaveInput {
  markdown: string;
  sidecar: string;
  currentPage: Buffer;
  nextPage: Buffer;
  sidecarContent: string;
  uncertain: (error: unknown) => Error;
}

export interface SaveFileOperations extends Pick<FileSystem.FileSystem, 'open' | 'lstat' | 'remove' | 'rename'> {
  uuid: Effect.Effect<string>;
}

export class SaveFiles extends Context.Service<SaveFiles, SaveFileOperations>()('@opensmallwiki/core/claims/save/SaveFiles') {}

const liveSaveFiles = Layer.effect(
  SaveFiles,
  Effect.gen(function* () {
    const { open, lstat, remove, rename } = yield* FileSystem.FileSystem;
    const random = yield* SecureRandom;
    return {
      open,
      lstat,
      rename,
      remove,
      uuid: random.uuidV4(),
    };
  }),
);

const uncertainSave = ({ input, error }: { input: SaveInput; error: Parameters<typeof originalPlatformError>[0] }) =>
  SaveFailure.make({
    operation: 'commit',
    cause: input.uncertain(originalPlatformError(error)),
  });

export const saveEffect = Effect.fn('saveClaims')(function* (input: SaveInput) {
  const files = yield* SaveFiles;
  const paths = yield* Path.Path;
  const sidecarId = yield* files.uuid;

  const sidecarTemp = paths.join(paths.dirname(input.sidecar), `.${paths.basename(input.sidecar)}.${sidecarId}.tmp`);

  let ownsSidecarTemp = false;

  const cleanupBestEffort = Effect.suspend(() =>
    ownsSidecarTemp
      ? Effect.match(files.remove(sidecarTemp, { force: true, recursive: false }), { onFailure: constVoid, onSuccess: constVoid })
      : Effect.void,
  );

  const writePage = Effect.gen(function* () {
    const info = yield* Effect.mapError(files.lstat(input.markdown), (error) =>
      SaveFailure.make({
        operation: 'stat',
        cause: originalPlatformError(error),
      }),
    );

    const overwrite = Effect.gen(function* () {
      const file = yield* files.open(input.markdown, { flag: 'r+' });
      const opened = yield* file.stat;

      const sameFile =
        info.type === 'File' &&
        opened.type === 'File' &&
        opened.dev === info.dev &&
        Option.isSome(info.ino) &&
        Option.getOrUndefined(opened.ino) === info.ino.value;

      yield* Effect.filterOrFail(Effect.succeed(sameFile), Boolean, () =>
        SaveFailure.make({
          operation: 'stat',
          cause: ClaimsError.make({
            message: 'Page changed before writing',
            code: 'invalid',
          }),
        }),
      );
      yield* file.truncate(0);
      yield* file.writeAll(input.nextPage);
    });

    const written = yield* overwrite.pipe(
      Effect.exit,
      Effect.scoped,
      Effect.catchDefect((error) => uncertainSave({ input, error })),
    );

    yield* Effect.mapError(written, (error) => (isPlatformError(error) ? uncertainSave({ input, error }) : error));
  });

  const save = Effect.gen(function* () {
    const stage = writeStagedFile({
      files,
      path: sidecarTemp,
      content: input.sidecarContent,
      onOpen: () => {
        ownsSidecarTemp = true;
      },
    });

    yield* Effect.mapError(stage, ({ cause }) => SaveFailure.make({ operation: 'stage', cause }));
    const markdownChanged = Effect.sync(() => !input.nextPage.equals(input.currentPage));
    yield* Effect.when(writePage, markdownChanged);
    yield* Effect.mapError(files.rename(sidecarTemp, input.sidecar), (error) => uncertainSave({ input, error }));
    ownsSidecarTemp = false;
  });

  yield* save.pipe(Effect.ensuring(cleanupBestEffort), Effect.uninterruptible);
});

export const checkoutClaimCommitter = Layer.effect(
  ClaimCommitter,
  Effect.gen(function* () {
    const platform = yield* Effect.context<SaveFiles | Path.Path | FileSystem.FileSystem | EvidenceRepository>();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const failure = (cause: unknown) => ClaimCommitFailure.make({ cause });
    return ClaimCommitter.of({
      open: Effect.fnUntraced(
        function* (target) {
          const paths = yield* locationEffect(target);
          const sidecar = yield* readSidecarEffect({ path: paths.sidecar });
          return {
            root: paths.root,
            sidecar,
            readPage: fs.readFile(paths.markdown).pipe(Effect.mapError(failure)),
            commit: Effect.fnUntraced(
              function* (input: Parameters<ClaimUpdateTarget['commit']>[0]) {
                yield* fs.makeDirectory(path.dirname(paths.sidecar), { recursive: true });
                yield* safePathEffect({ root: paths.root, parts: ['openwiki', '.claims', ...initNonEmpty(paths.parts)] });
                const sidecarJson = yield* Effect.orDie(serializeIndentedJsonText(input.sidecar));
                yield* saveEffect({
                  markdown: paths.markdown,
                  sidecar: paths.sidecar,
                  currentPage: Buffer.from(input.currentPage),
                  nextPage: Buffer.from(input.nextPage),
                  sidecarContent: `${sidecarJson}\n`,
                  uncertain: input.uncertain,
                });
              },
              Effect.provideContext(platform),
              Effect.mapError(failure),
            ),
          };
        },
        Effect.provideContext(platform),
        Effect.mapError(failure),
      ),
    });
  }),
).pipe(Layer.provide(Layer.merge(liveSaveFiles, Layer.succeed(EvidenceRepository, evidenceAdapter))));
