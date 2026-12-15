import { WikiRead } from '@opensmallwiki/core/wiki/read';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import { CliCommandFailure } from '../adapters/inbound/terminal/TerminalErrors.js';
import { cliEffect, readUpdateDecisions } from '../adapters/inbound/terminal/Cli.js';
import { updateCommand } from '../adapters/inbound/terminal/ClaimUpdateCommand.js';
import { initWikiProgram } from '../adapters/outbound/checkout/CheckoutWikiScaffolder.js';
import { changes } from '../adapters/outbound/git/WorkingTreeChanges.js';
import { cliGitLayer, cliInitLayer, cliPlatform, cliReadLayer, cliWriteLayer } from './cli.layer.js';
import { loadCliConfig } from './CliConfig.js';
import type { CommandOutcome, ParsedCommand } from '../adapters/inbound/terminal/TerminalTypes.js';
import type { JsonParseFailure } from '@opensmallwiki/shared-utils';
import type { FileSystem } from 'effect/FileSystem';
import type { Path } from 'effect/Path';

const serviceFailure = ({ cause }: { cause: unknown }) => CliCommandFailure.make({ source: 'service', cause });

const dispatchCommand = Effect.fn('dispatchWikiCommand')(function* (
  { command, opts, positional }: ParsedCommand,
  { cwd, stdin, packageJsonUrl }: { cwd: string; stdin: AsyncIterable<Uint8Array, void>; packageJsonUrl: URL },
): Effect.fn.Return<CommandOutcome, CliCommandFailure | JsonParseFailure, FileSystem | Path> {
  const root = opts['--root'] ?? cwd;
  const page = opts['--page'] ?? '';
  switch (command) {
    case 'init': {
      const value = yield* initWikiProgram({ path: positional[0] ?? '.' }).pipe(
        Effect.provide(cliInitLayer),
        Effect.mapError(serviceFailure),
      );
      return { output: { command, value } };
    }
    case 'changes': {
      const value = yield* changes({ root, baseline: opts['--since'] ?? '' }).pipe(
        Effect.provide(cliGitLayer),
        Effect.mapError(serviceFailure),
      );
      return { output: { command, value } };
    }
    case 'list': {
      const value = yield* Effect.flatMap(WikiRead, (wiki) => wiki.listPages(root)).pipe(
        Effect.provide(cliReadLayer),
        Effect.mapError(serviceFailure),
      );
      return { output: { command, value } };
    }
    case 'show': {
      const value = yield* Effect.flatMap(WikiRead, (wiki) => wiki.showClaims({ root, page })).pipe(
        Effect.provide(cliReadLayer),
        Effect.mapError(serviceFailure),
      );
      return { output: { command, value } };
    }
    case 'check': {
      const value = yield* Effect.gen(function* () {
        const wiki = yield* WikiRead;
        return opts['--all'] ? yield* wiki.checkWiki(root) : yield* wiki.checkClaims({ root, page });
      }).pipe(Effect.provide(cliReadLayer), Effect.mapError(serviceFailure));
      return { output: { command, value } };
    }
    case 'update': {
      const decisions = yield* readUpdateDecisions(stdin);
      const { result: value, summary } = yield* updateCommand(root, page, decisions).pipe(Effect.provide(cliWriteLayer(packageJsonUrl)));
      return { output: { command, value }, summary };
    }
  }
});

export const main = Effect.fn('startWikiCli')(
  function* (packageJsonUrl: URL, input?: { argv: readonly string[]; stdin: AsyncIterable<Uint8Array, void> }) {
    const terminal = yield* Console.Console;
    const { version, cwd } = yield* loadCliConfig(packageJsonUrl);

    return yield* cliEffect({
      argv: input?.argv ?? process.argv.slice(2),
      version,
      execute: (command) => dispatchCommand(command, { cwd, stdin: input?.stdin ?? process.stdin, packageJsonUrl }),
      output: {
        stdout: (value) => terminal.log(value),
        stderr: (value) => process.stderr.write(`${value}\n`),
      },
    });
  },
  Effect.mapError(originalPlatformError),
  Effect.orDie,
  Effect.provide(cliPlatform),
);
