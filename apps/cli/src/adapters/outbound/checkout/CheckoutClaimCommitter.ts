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
import { SaveFailure, unwrapSaveFailure } from './save.errors.js';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { ClaimCommitter, ClaimCommitFailure, ClaimSaveUncertain } from '@opensmallwiki/core/wiki/ports/claim-committer';
import { checkoutPaths, readSidecar } from './CheckoutSidecar.js';
import { serializeIndentedJsonText } from '@opensmallwiki/shared-utils/json';
import { writeStagedFile } from './StagedFile.js';
import type { ClaimUpdateTarget } from '@opensmallwiki/core/wiki/ports/claim-committer';

export interface SaveInput {
  markdown: string;
  sidecar: string;
  currentPage: Buffer;
  nextPage: Buffer;
  sidecarContent: string;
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

const uncertainSave = (cause: unknown) => ClaimSaveUncertain.make({ cause: originalPlatformError(cause) });

export const saveEffect = Effect.fn('saveClaims')(function* (input: SaveInput, files: SaveFileOperations, paths: Path.Path) {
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

    const written = yield* overwrite.pipe(Effect.exit, Effect.scoped, Effect.catchDefect(uncertainSave));

    yield* Effect.mapError(written, (error) => (isPlatformError(error) ? uncertainSave(error) : error));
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
    yield* Effect.mapError(files.rename(sidecarTemp, input.sidecar), uncertainSave);
    ownsSidecarTemp = false;
  });

  yield* save.pipe(Effect.ensuring(cleanupBestEffort), Effect.uninterruptible);
});

export const checkoutClaimCommitter = Layer.effect(
  ClaimCommitter,
  Effect.gen(function* () {
    const files = yield* SaveFiles;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { locate, safePath } = yield* checkoutPaths;
    const failure = (cause: unknown) => ClaimCommitFailure.make({ cause: originalPlatformError(unwrapSaveFailure(cause)) });
    return ClaimCommitter.of({
      open: Effect.fnUntraced(function* (target) {
        const paths = yield* locate(target);
        const sidecar = yield* readSidecar(fs, paths.sidecar);
        return {
          root: paths.root,
          sidecar,
          readPage: fs.readFile(paths.markdown).pipe(Effect.mapError(failure)),
          commit: Effect.fnUntraced(
            function* (input: Parameters<ClaimUpdateTarget['commit']>[0]) {
              yield* fs.makeDirectory(path.dirname(paths.sidecar), { recursive: true });
              yield* safePath({ root: paths.root, parts: ['openwiki', '.claims', ...initNonEmpty(paths.parts)] });
              const sidecarJson = yield* Effect.orDie(serializeIndentedJsonText(input.sidecar));
              yield* saveEffect(
                {
                  markdown: paths.markdown,
                  sidecar: paths.sidecar,
                  currentPage: Buffer.from(input.currentPage),
                  nextPage: Buffer.from(input.nextPage),
                  sidecarContent: `${sidecarJson}\n`,
                },
                files,
                path,
              );
            },
            Effect.mapError((error) => (error instanceof ClaimSaveUncertain ? error : failure(error))),
          ),
        };
      }, Effect.mapError(failure)),
    });
  }),
).pipe(Layer.provide(liveSaveFiles));
