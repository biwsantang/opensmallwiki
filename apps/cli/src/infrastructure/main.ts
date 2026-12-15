import { createClaimsOperations } from '../adapters/outbound/checkout/ClaimsOperations.js';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { checkWikiProgram, listWikiProgram } from '../adapters/outbound/checkout/WikiPageQueries.js';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { CliCommandFailure } from '../adapters/inbound/terminal/TerminalErrors.js';
import { cliEffect } from '../adapters/inbound/terminal/Cli.js';
import { initWikiProgram } from '../adapters/outbound/checkout/CheckoutWikiScaffolder.js';
import { changes } from '../adapters/outbound/git/WorkingTreeChanges.js';
import { cliGitLayer, cliInitLayer, cliLayer, cliWikiReadLayer, cliWriteLayer } from './CliLayer.js';
import { loadCliConfig } from './CliConfig.js';
import type { CliOutputWriter } from '../adapters/inbound/terminal/TerminalTypes.js';
import type { ClaimsOperationFailure } from '../adapters/outbound/checkout/ClaimsErrors.js';
import type { WikiOperationFailure } from '../adapters/outbound/WikiErrors.js';

export const main = Effect.fn('startWikiCli')(
  function* (packageJsonUrl: URL) {
    const claims = createClaimsOperations(packageJsonUrl);
    const terminal = yield* Console.Console;
    const { version, cwd } = yield* loadCliConfig(packageJsonUrl);

    const commands = {
      cwd,
      stdin: process.stdin,
      init: (path: string) => initWikiProgram({ path }).pipe(Effect.provide(cliInitLayer)),
      changes: (root: string, baseline: string) => changes({ root, baseline }).pipe(Effect.provide(cliGitLayer)),
      list: (root: string) => listWikiProgram({ root }).pipe(Effect.provide(cliWikiReadLayer)),
      checkAll: (root: string) => checkWikiProgram({ root }).pipe(Effect.provide(cliWikiReadLayer)),
      ...claims,
      update: (...args: Parameters<typeof claims.update>) => claims.update(...args).pipe(Effect.provide(cliWriteLayer)),
    };

    const output: CliOutputWriter<typeof version> = {
      stdout: (value) => terminal.log(value),
      stderr: (value) => process.stderr.write(`${value}\n`),
    };

    return yield* cliEffect<typeof version, Layer.Success<typeof cliLayer>, ClaimsOperationFailure | WikiOperationFailure>({
      argv: process.argv.slice(2),
      version,
      services: commands,
      output,
      mapServiceFailure: ({ cause }) => CliCommandFailure.make({ source: 'service', cause }),
    });
  },
  Effect.mapError(originalPlatformError),
  Effect.orDie,
  Effect.provide(cliLayer),
);
