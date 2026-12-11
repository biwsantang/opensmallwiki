import * as Context from 'effect/Context';
import { SecureRandom } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { constVoid } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import { isPlatformError } from 'effect/PlatformError';
import { originalPlatformError } from '../shared/platform-error.js';
import { writeStagedFile } from '../shared/staged-file.js';
import { SaveFailure } from './claims.errors.js';
import { ClaimsError } from './error.js';
import type { SaveFileOperations, SaveInput } from '../types/claims.types.js';

export class SaveFiles extends Context.Service<SaveFiles, SaveFileOperations>()('@opensmallwiki/core/claims/save/SaveFiles') {}

export const liveSaveFiles = Layer.effect(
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
