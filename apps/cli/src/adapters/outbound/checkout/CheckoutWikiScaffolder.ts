import { filter, groupBy, map } from 'effect/Array';
import { nullIfNotFound, originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { InitError } from '@opensmallwiki/core/wiki/errors';
import { InstructionIOError, WikiOperationFailure } from '../WikiErrors.js';
import { instructionBlocks, starterPages, updateInstructionText } from '@opensmallwiki/core/wiki/starter';
import { match as matchBoolean } from 'effect/Boolean';
import { SecureRandom } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import { isNotNull } from 'effect/Predicate';
import { decodeUtf8 } from '@opensmallwiki/shared-utils/utf8';
import { replaceInstruction } from './NodeInstructions.js';

const planInstruction = Effect.fn('planInstruction')(function* ({
  root,
  name,
  create,
}: {
  root: string;
  name: keyof typeof instructionBlocks;
  create: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const path = paths.join(root, name);

  const info = yield* fs.lstat(path).pipe(
    nullIfNotFound,
    Effect.filterOrFail(
      (entry) => entry === null || (entry.type === 'File' && Option.contains(entry.nlink, 1n)),
      () =>
        InitError.make({
          message: `${name} must be a regular file without hard links`,
        }),
    ),
  );

  return yield* Match.value(info).pipe(
    Match.when(null, () =>
      matchBoolean(!create, {
        onTrue: () => Effect.succeed(null),
        onFalse: () =>
          Effect.succeed({
            _tag: 'Create',
            path,
            name,
            content: `${instructionBlocks[name]}\n`,
          } as const),
      }),
    ),
    Match.orElse((entry) =>
      Effect.gen(function* () {
        const bytes = yield* fs.readFile(path);

        const previous = yield* Effect.try({
          try: () => decodeUtf8({ bytes, bom: 'preserve' }),
          catch: (cause) => InstructionIOError.make({ operation: 'decode', cause }),
        });

        const content = yield* Effect.fromResult(updateInstructionText({ content: previous, name }));

        const replacement = {
          _tag: 'Replace',
          path,
          name,
          content,
          mode: entry.mode & 0o777,
        } as const;

        return replacement.content === previous ? ({ _tag: 'Preserve', name } as const) : replacement;
      }),
    ),
  );
});

export const initializeWiki = Effect.fn('init')(function* ({ path }: { path: string }) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const root = yield* fs.realPath(paths.resolve(path));
  const wiki = paths.join(root, 'openwiki');

  const planned = yield* Effect.all(
    [
      planInstruction({
        root,
        name: 'AGENTS.md',
        create: true,
      }),
      planInstruction({
        root,
        name: 'CLAUDE.md',
        create: false,
      }),
    ],
    { concurrency: 2 },
  );

  const instructions = filter(planned, isNotNull);

  yield* fs.makeDirectory(wiki).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === 'AlreadyExists',
      () => Effect.void,
    ),
  );
  yield* Effect.filterOrFail(
    fs.lstat(wiki),
    (info) => info.type === 'Directory',
    () =>
      InitError.make({
        message: 'openwiki must be a directory, not a symlink',
      }),
  );

  const starters = yield* Effect.forEach(
    starterPages,
    ({ name, content }) =>
      fs.writeFileString(paths.join(wiki, name), content, { flag: 'wx' }).pipe(
        Effect.as({
          name: `openwiki/${name}`,
          outcome: 'created',
        } as const),
        Effect.catchIf(
          (error) => error.reason._tag === 'AlreadyExists',
          () =>
            Effect.succeed({
              name: `openwiki/${name}`,
              outcome: 'preserved',
            } as const),
        ),
      ),
    { concurrency: 1 },
  );

  const managed = yield* Effect.forEach(
    instructions,
    Match.type<(typeof instructions)[number]>().pipe(
      Match.tagsExhaustive({
        Create: ({ path: instructionPath, content, name }) =>
          fs.writeFileString(instructionPath, content, { flag: 'wx' }).pipe(Effect.as({ name, outcome: 'created' } as const)),
        Preserve: ({ name }) => Effect.succeed({ name, outcome: 'preserved' } as const),
        Replace: ({ path: instructionPath, content, mode, name }) =>
          Effect.gen(function* () {
            const random = yield* SecureRandom;
            const id = yield* random.uuidV4();
            yield* replaceInstruction({
              temporaryPath: paths.join(root, `.opensmallwiki-${id}.tmp`),
              targetPath: instructionPath,
              content,
              mode,
            });

            return { name, outcome: 'updated' } as const;
          }),
      }),
    ),
    { concurrency: 1 },
  );

  const outcomes = groupBy([...starters, ...managed], (result) => result.outcome);

  return {
    root,
    created: map(outcomes.created ?? [], ({ name }) => name),
    preserved: map(outcomes.preserved ?? [], ({ name }) => name),
    updated: map(outcomes.updated ?? [], ({ name }) => name),
  };
});

export const initWikiProgram = ({ path }: { path: string }) =>
  initializeWiki({ path }).pipe(
    Effect.mapError((error) =>
      WikiOperationFailure.make({
        operation: 'init',
        cause: originalPlatformError(error instanceof InstructionIOError ? error.cause : error),
      }),
    ),
  );
