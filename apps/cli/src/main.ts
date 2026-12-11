#!/usr/bin/env node
import { layer as nodeChildProcess } from '@effect/platform-node/NodeChildProcessSpawner';
import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { createClaimsOperations } from '@opensmallwiki/core/claims';
import { liveSaveFiles } from '@opensmallwiki/core/claims/save';
import { parsePackageVersion } from '@opensmallwiki/core/json';
import { originalPlatformError } from '@opensmallwiki/core/platform-error';
import {
  changes,
  checkWikiProgram,
  initWikiProgram,
  listWikiProgram,
  wikiPages,
} from '@opensmallwiki/core/wiki';
import * as Console from 'effect/Console';
import { layerWebCrypto } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Path from 'effect/Path';
import { CliCommandFailure } from './cli.errors.js';
import { cliEffect } from './cli.js';
import type { CliOutputWriter } from './types/cli.types.js';
import type { ClaimsOperationFailure } from '@opensmallwiki/core/claims/errors';
import type { WikiOperationFailure } from '@opensmallwiki/core/wiki/errors';

const packageJsonUrl = new URL('../package.json', import.meta.url);

const cliPlatform = [
  nodeFileSystem,
  nodePath,
  layerDigest,
  layerWebCrypto,
] as const;

const cliCommands = [liveSaveFiles, wikiPages, nodeChildProcess] as const;

const services = Layer.mergeAll(...cliCommands).pipe(
  Layer.provideMerge(Layer.mergeAll(...cliPlatform)),
);

await using runtime = ManagedRuntime.make(services);

const startCli = Effect.fn('startWikiCli')(
  function* () {
    const claims = createClaimsOperations(packageJsonUrl);
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const terminal = yield* Console.Console;
    const packagePath = yield* paths.fromFileUrl(packageJsonUrl);
    const packageBytes = yield* fs.readFile(packagePath);

    const packageVersion = parsePackageVersion({
      text: Buffer.from(packageBytes).toString('utf8'),
    });

    const version = yield* packageVersion.pipe(
      Effect.catch(({ cause }) => Effect.die(cause)),
    );

    const commands = {
      cwd: process.cwd(),
      stdin: process.stdin,
      init: (path: string) => initWikiProgram({ path }),
      changes: (root: string, baseline: string) => changes({ root, baseline }),
      list: (root: string) => listWikiProgram({ root }),
      checkAll: (root: string) => checkWikiProgram({ root }),
      ...claims,
    };

    const output: CliOutputWriter<typeof version> = {
      stdout: (value) => terminal.log(value),
      stderr: (value) => process.stderr.write(`${value}\n`),
    };

    return yield* cliEffect<
      typeof version,
      Layer.Success<typeof services>,
      ClaimsOperationFailure | WikiOperationFailure
    >({
      argv: process.argv.slice(2),
      version,
      services: commands,
      output,
      mapServiceFailure: ({ cause }) => CliCommandFailure.make({ source: 'service', cause }),
    });
  },
  Effect.mapError(originalPlatformError),
  Effect.orDie,
);

process.exitCode = await runtime.runPromise(startCli());
