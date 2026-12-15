import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { constVoid } from 'effect/Function';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { writeStagedFile } from './StagedFile.js';
import { InstructionIOError } from '../WikiErrors.js';

export const replaceInstruction = Effect.fn('replaceWikiInstruction')(function* ({
  temporaryPath,
  targetPath,
  content,
  mode,
}: {
  temporaryPath: string;
  targetPath: string;
  content: string;
  mode: number;
}) {
  const files = yield* FileSystem.FileSystem;

  const write = writeStagedFile({
    files,
    path: temporaryPath,
    content,
    mode,
    onOpen: constVoid,
  });

  const removeTemporary = files.remove(temporaryPath, {
    force: true,
    recursive: false,
  });

  const replace = Effect.gen(function* () {
    yield* Effect.mapError(write, ({ operation, cause }) => InstructionIOError.make({ operation, cause }));
    yield* Effect.mapError(files.rename(temporaryPath, targetPath), (error) =>
      InstructionIOError.make({
        operation: 'rename',
        cause: originalPlatformError(error),
      }),
    );
  });

  yield* replace.pipe(
    Effect.catchIf(
      (error) => error.operation !== 'open',
      (error) =>
        removeTemporary.pipe(
          Effect.catchIf(
            (failure) => failure.reason._tag === 'NotFound',
            () => Effect.void,
          ),
          Effect.mapError((failure) =>
            InstructionIOError.make({
              operation: 'cleanup',
              cause: originalPlatformError(failure),
            }),
          ),
          Effect.andThen(Effect.fail(error)),
        ),
    ),
    Effect.uninterruptible,
  );
});
