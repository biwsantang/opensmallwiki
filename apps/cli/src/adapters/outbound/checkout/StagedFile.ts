import * as Effect from 'effect/Effect';
import { isString } from 'effect/Predicate';
import { Literals, TaggedError, Unknown } from 'effect/Schema';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import type { FileSystem } from 'effect/FileSystem';

class StagedFileError extends TaggedError<StagedFileError, { readonly brand: unique symbol }>()('StagedFileError', {
  operation: Literals(['open', 'write', 'close']),
  cause: Unknown,
}) {}

const utf8 = new TextEncoder();

export const writeStagedFile = Effect.fn('writeStagedFile')(function* ({
  files,
  path,
  content,
  mode,
  onOpen,
}: {
  files: Pick<FileSystem, 'open'>;
  path: string;
  content: string | Uint8Array;
  mode?: number;
  onOpen: () => void;
}) {
  const write = Effect.gen(function* () {
    const file = yield* Effect.mapError(files.open(path, { flag: 'wx', mode }), (error) =>
      StagedFileError.make({
        operation: 'open',
        cause: originalPlatformError(error),
      }),
    );

    onOpen();
    yield* Effect.mapError(file.writeAll(isString(content) ? utf8.encode(content) : content), (error) =>
      StagedFileError.make({
        operation: 'write',
        cause: originalPlatformError(error),
      }),
    );
  });

  const written = yield* write.pipe(
    Effect.exit,
    Effect.scoped,
    Effect.catchDefect((error) =>
      StagedFileError.make({
        operation: 'close',
        cause: originalPlatformError(error),
      }),
    ),
  );

  yield* written;
});
