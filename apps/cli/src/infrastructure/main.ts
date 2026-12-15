import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { CliCommandFailure } from '../adapters/inbound/terminal/TerminalErrors.js';
import { cliEffect } from '../adapters/inbound/terminal/Cli.js';
import { updateCommand } from '../adapters/inbound/terminal/ClaimUpdateCommand.js';
import { wikiReadCommands } from '../adapters/inbound/terminal/WikiReadCommands.js';
import { initWikiProgram } from '../adapters/outbound/checkout/CheckoutWikiScaffolder.js';
import { changes } from '../adapters/outbound/git/WorkingTreeChanges.js';
import { cliGitLayer, cliInitLayer, cliLayer, cliWriteLayer } from './CliLayer.js';
import { loadCliConfig } from './CliConfig.js';
import type { CliOutputWriter } from '../adapters/inbound/terminal/TerminalTypes.js';
import type { ClaimReadFailure } from '@opensmallwiki/core/wiki/ports/claim-reader';
import type { PageCatalogFailure } from '@opensmallwiki/core/wiki/catalog';
import type { WikiOperationFailure } from '../adapters/outbound/WikiErrors.js';

export const main = Effect.fn('startWikiCli')(
  function* (packageJsonUrl: URL) {
    const terminal = yield* Console.Console;
    const { version, cwd } = yield* loadCliConfig(packageJsonUrl);

    const commands = {
      cwd,
      stdin: process.stdin,
      init: (path: string) => initWikiProgram({ path }).pipe(Effect.provide(cliInitLayer)),
      changes: (root: string, baseline: string) => changes({ root, baseline }).pipe(Effect.provide(cliGitLayer)),
      ...wikiReadCommands,
      update: (...args: Parameters<typeof updateCommand>) => updateCommand(...args).pipe(Effect.provide(cliWriteLayer(packageJsonUrl))),
    };

    const output: CliOutputWriter<typeof version> = {
      stdout: (value) => terminal.log(value),
      stderr: (value) => process.stderr.write(`${value}\n`),
    };

    return yield* cliEffect<
      typeof version,
      Layer.Success<typeof cliLayer>,
      ClaimReadFailure | PageCatalogFailure | CliCommandFailure | WikiOperationFailure
    >({
      argv: process.argv.slice(2),
      version,
      services: commands,
      output,
      mapServiceFailure: (failure) =>
        failure instanceof CliCommandFailure ? failure : CliCommandFailure.make({ source: 'service', cause: failure.cause }),
    });
  },
  Effect.mapError(originalPlatformError),
  Effect.orDie,
  Effect.provide(cliLayer),
);
