import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { Config, ConfigProvider, Effect, FileSystem } from 'effect';

export const testDirectoryParent = Config.String('OPENCODE_TEST_TMP').pipe(
  Config.withDefault(''),
  Config.map((directory) => (directory.length === 0 ? undefined : directory)),
);

export const createTestDirectory = Effect.fn('createTestDirectory')(function* ({
  prefix,
}: {
  prefix: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* testDirectoryParent.parse(ConfigProvider.fromEnv());
  return yield* fs.makeTempDirectory({ directory, prefix });
}, Effect.provide(nodeFileSystem));
