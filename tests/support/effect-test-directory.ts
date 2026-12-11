import { ConfigProvider, Effect, FileSystem, Path } from 'effect';
import { testDirectoryParent } from './temporary-directory.js';

export const scopedTestDirectory = Effect.fn('scopedTestDirectory')(function* ({
  prefix,
}: {
  prefix: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const directory = yield* testDirectoryParent.parse(ConfigProvider.fromEnv());
  const root = yield* fs.makeTempDirectoryScoped({ prefix, directory });
  return { root, fs, join };
});
