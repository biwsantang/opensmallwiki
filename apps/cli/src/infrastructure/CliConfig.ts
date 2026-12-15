import { parsePackageVersion } from '@opensmallwiki/shared-utils/json';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';

export const loadCliConfig = Effect.fn('loadCliConfig')(function* (packageJsonUrl: URL) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const packagePath = yield* paths.fromFileUrl(packageJsonUrl);
  const packageBytes = yield* fs.readFile(packagePath);
  const version = yield* parsePackageVersion({ text: Buffer.from(packageBytes).toString('utf8') }).pipe(
    Effect.catch(({ cause }) => Effect.die(cause)),
  );

  return { version, cwd: process.cwd() };
});
