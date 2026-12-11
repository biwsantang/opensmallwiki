import { decodeJsonEffect, serializeJsonText } from '@opensmallwiki/core/json';
import { formatPropertyValue, readProperty } from '@opensmallwiki/core/property';
import { decodeUtf8 } from '@opensmallwiki/core/utf8';
import { contains } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import { constVoid } from 'effect/Function';
import * as Match from 'effect/Match';
import { hasProperty, isTruthy } from 'effect/Predicate';
import { parseArguments } from './arguments.js';
import { CliCommandFailure, CliInputLimitError } from './cli.errors.js';
import { formatOutput, usage } from './output.js';
import type { CliArgumentError } from './cli.errors.js';
import type * as CliTypes from './types/cli.types.js';
import type { JsonParseFailure } from '@opensmallwiki/core/json';

export type { CliServices } from './types/cli.types.js';
export { parseArguments } from './arguments.js';
export { formatOutput } from './output.js';

const reportFailure = Effect.fn('reportCliFailure')(function* ({
  failure,
  jsonMode,
  output,
}: {
  failure: CliArgumentError | CliCommandFailure | JsonParseFailure;
  jsonMode: boolean;
  output: Pick<CliTypes.CliOutputWriter<never>, 'stderr'>;
}) {
  const error = failure._tag === 'CliArgumentError' ? failure : failure.cause;

  const message = readProperty({ source: error, key: 'message' }) ?? String(error);

  const diagnostic = yield* matchBoolean(jsonMode, {
    onFalse: () => Effect.succeed(`Error: ${formatPropertyValue(message)}`),
    onTrue: () =>
      Effect.orDie(
        serializeJsonText({
          error: message,
          code: readProperty({ source: error, key: 'code' }) ?? 'error',
        }),
      ),
  });

  output.stderr(diagnostic);

  return readProperty({ source: error, key: 'code' }) === 'uncertain' ? 3 : 1;
});

const writeCommandResult = Effect.fn('writeCommandResult')(function* ({
  execution,
  jsonMode,
  output,
}: {
  execution: CliTypes.CommandExecution;
  jsonMode: boolean;
  output: CliTypes.CliOutputWriter<never>;
}) {
  const printed = Effect.gen(function* () {
    const json = jsonMode ? yield* serializeJsonText(execution.result) : undefined;

    yield* Effect.try({
      try: () => output.stdout(json ?? formatOutput(execution)),
      catch: (cause) => CliCommandFailure.make({ source: 'output', cause }),
    });
  });

  const writeResult = Effect.catchTag(printed, 'SchemaError', (cause) => Effect.fail(CliCommandFailure.make({ source: 'output', cause })));

  return yield* Effect.matchEffect(writeResult, {
    onSuccess: () => Effect.succeed(execution.exitCode),
    onFailure: (failure) =>
      reportFailure({
        failure,
        jsonMode,
        output,
      }),
  });
});

const functionMethods: {
  bind: (this: CliTypes.StdinIterator['next'], iterator: CliTypes.StdinIterator) => () => Promise<IteratorResult<Uint8Array, void>>;
} = Function.prototype;

const iteratorDone = (result: IteratorResult<Uint8Array, void>): result is IteratorReturnResult<void> => isTruthy(result.done);

const readUpdateInput = Effect.fn('readWikiUpdateStdin')(function* ({ stdin }: Pick<CliTypes.CliServices<never>, 'stdin'>) {
  const { iterator, next } = yield* Effect.try({
    try: () => {
      const input: CliTypes.StdinIterator = stdin[Symbol.asyncIterator]();
      return {
        iterator: input,
        next: functionMethods.bind.call(input.next, input),
      };
    },
    catch: (cause) => CliCommandFailure.make({ source: 'stdin', cause }),
  });

  const pull = Effect.tryPromise({
    try: () => Promise.resolve(next()).then((result) => (iteratorDone(result) ? undefined : { chunk: result.value })),
    catch: (cause) => CliCommandFailure.make({ source: 'stdin', cause }),
  });

  const closeInput = Effect.tryPromise({
    try: () => Promise.resolve(iterator.return?.()),
    catch: (cause) => CliCommandFailure.make({ source: 'stdin', cause }),
  });

  const chunks: Uint8Array[] = [];
  let size = 0;
  let item = yield* pull;

  while (item !== undefined) {
    const { chunk } = item;
    const bytesRead = size;

    const appendChunk = Effect.try({
      try: () => {
        const nextSize = bytesRead + chunk.length;
        return matchBoolean(nextSize > 1024 * 1024, {
          onTrue: () => {
            throw CliInputLimitError.make({ message: 'Input exceeds 1 MiB' });
          },
          onFalse: () => {
            chunks.push(chunk);
            return nextSize;
          },
        });
      },
      catch: (cause) => CliCommandFailure.make({ source: 'stdin', cause }),
    });

    size = yield* Effect.tapError(appendChunk, () => Effect.match(closeInput, { onFailure: constVoid, onSuccess: constVoid }));
    item = yield* pull;
  }

  return yield* Effect.try({
    try: () => decodeUtf8({ bytes: Buffer.concat(chunks), bom: 'preserve' }),
    catch: (cause) => CliCommandFailure.make({ source: 'stdin', cause }),
  });
});

const dispatchCommand = Effect.fn('dispatchWikiCommand')(function* <E, R>({
  parsed,
  services,
  mapServiceFailure,
}: {
  parsed: Extract<CliTypes.Parsed, { kind: 'command' }>;
  services: CliTypes.CliServices<E, R>;
  mapServiceFailure?: (error: E) => CliCommandFailure;
}) {
  const { command, opts, positional } = parsed;
  const root = opts['--root'] ?? services.cwd;
  const page = opts['--page'] ?? '';

  const serviceFailure = mapServiceFailure ?? ((cause: E) => CliCommandFailure.make({ source: 'service', cause }));

  const dispatched: {
    output: CliTypes.CommandResult;
    summary?: CliTypes.Summary;
  } = yield* Match.value(command).pipe(
    Match.when('init', (kind) =>
      Effect.mapBoth(services.init(positional[0] ?? '.'), {
        onFailure: serviceFailure,
        onSuccess: (value) => ({ output: { command: kind, value } }),
      }),
    ),
    Match.when('changes', (kind) =>
      Effect.mapBoth(services.changes(root, opts['--since'] ?? ''), {
        onFailure: serviceFailure,
        onSuccess: (value) => ({ output: { command: kind, value } }),
      }),
    ),
    Match.when('list', (kind) =>
      Effect.mapBoth(services.list(root), {
        onFailure: serviceFailure,
        onSuccess: (value) => ({ output: { command: kind, value } }),
      }),
    ),
    Match.when('show', (kind) =>
      Effect.mapBoth(services.show(root, page), {
        onFailure: serviceFailure,
        onSuccess: (value) => ({ output: { command: kind, value } }),
      }),
    ),
    Match.when('check', (kind) =>
      Effect.mapBoth(isTruthy(opts['--all']) ? services.checkAll(root) : services.check(root, page), {
        onFailure: serviceFailure,
        onSuccess: (value) => ({ output: { command: kind, value } }),
      }),
    ),
    Match.when('update', (kind) =>
      Effect.gen(function* () {
        const input = yield* readUpdateInput(services);
        const decisions = yield* decodeJsonEffect({ input });

        const { result: value, summary } = yield* services.update(root, page, decisions).pipe(Effect.mapError(serviceFailure));

        return { output: { command: kind, value }, summary };
      }),
    ),
    Match.exhaustive,
  );

  const { output, summary } = dispatched;
  const result = output.value;

  const exitCode =
    (hasProperty(result, 'status') && result.status === 'issues') ||
    (output.command === 'list' && hasProperty(output.value, 'issues') && isTruthy(output.value.issues.length))
      ? 2
      : 0;

  return { result, output, summary, exitCode };
});

export const executeCommand = Effect.fn('executeWikiCommand')(function* ({
  parsed,
  services,
}: {
  parsed: Extract<CliTypes.Parsed, { kind: 'command' }>;
  services: CliTypes.CliServices;
}) {
  return yield* dispatchCommand({ parsed, services });
});

export const cliEffect = Effect.fn('runWikiCli')(function* <Version, R, E>({
  argv,
  version,
  services,
  output,
  mapServiceFailure,
}: {
  argv: CliTypes.CliArguments;
  version: Version;
  services: CliTypes.CliServices<NoInfer<E>, R>;
  output: CliTypes.CliOutputWriter<Version>;
  mapServiceFailure?: (error: E) => CliCommandFailure;
}) {
  const jsonMode = contains(argv, '--json');

  const program = Effect.gen(function* () {
    const parsed = yield* parseArguments(argv);
    return yield* Match.value(parsed).pipe(
      Match.discriminatorsExhaustive('kind')({
        version: () =>
          Effect.sync(() => {
            output.stdout(version);
            return 0 as const;
          }),
        help: () =>
          Effect.sync(() => {
            output.stdout(usage);
            return 0 as const;
          }),
        command: (command) =>
          Effect.flatMap(
            dispatchCommand({
              parsed: command,
              services,
              mapServiceFailure,
            }),
            (execution) =>
              writeCommandResult({
                execution,
                jsonMode,
                output,
              }),
          ),
      }),
    );
  });

  return yield* Effect.matchEffect(program, {
    onFailure: (failure) =>
      reportFailure({
        failure,
        jsonMode,
        output,
      }),
    onSuccess: Effect.succeed,
  });
});
