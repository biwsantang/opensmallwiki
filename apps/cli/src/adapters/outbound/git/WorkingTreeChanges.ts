import { flatMap, flatten } from 'effect/Array';
import { originalPlatformError } from '@opensmallwiki/shared-utils/platform-error';
import { containsAsciiControl } from '@opensmallwiki/core/validation';
import { visibleChange } from '@opensmallwiki/core/wiki/change';
import { ChangesError, ChangesExternalError, GitExitError, GitOutputLimitError, WikiOperationFailure } from '../WikiErrors.js';
import { loadWikiIgnore } from '../checkout/CheckoutEvidenceFiles.js';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import { isNotUndefined } from 'effect/Predicate';
import { make } from 'effect/process/ChildProcess';
import { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner';
import * as Result from 'effect/Result';
import * as Stream from 'effect/Stream';
import { replace, split, startsWith, trim } from 'effect/String';
import { decodeUtf8 } from '@opensmallwiki/shared-utils/utf8';
import type { TrackedScope, WikiChange, WikiIgnore } from '@opensmallwiki/core/wiki/change';
import type { PlatformError } from 'effect/PlatformError';

const collectGitOutput = Effect.fnUntraced(function* ({
  output,
  stream,
}: {
  output: Stream.Stream<Uint8Array, PlatformError>;
  stream: 'stdout' | 'stderr';
}) {
  const chunks: Uint8Array[] = [];

  const size = yield* output.pipe(
    Stream.runFoldEffect(
      () => 0,
      (bytes, chunk) =>
        Effect.succeed(bytes + chunk.byteLength).pipe(
          Effect.filterOrFail(
            (nextSize) => nextSize <= 16 * 1024 * 1024,
            () =>
              GitOutputLimitError.make({
                message: `Git ${stream} exceeded the output limit`,
                stream,
              }),
          ),
          Effect.map((nextSize) => {
            chunks.push(chunk);
            return nextSize;
          }),
        ),
    ),
  );

  return Buffer.concat(chunks, size);
});

const runGit = Effect.fn('runWikiGit')(
  function* ({ root, args }: { root: string; args: readonly string[] }) {
    const spawner = yield* ChildProcessSpawner;

    const child = yield* spawner.spawn(
      make('git', ['--no-optional-locks', ...args], {
        cwd: root,
        extendEnv: true,
        forceKillAfter: '1 second',
        stdin: 'ignore',
        env: {
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
        },
      }),
    );

    const { stdout, stderr, status } = yield* Effect.all(
      {
        stdout: collectGitOutput({ output: child.stdout, stream: 'stdout' }),
        stderr: collectGitOutput({ output: child.stderr, stream: 'stderr' }),
        status: child.exitStatus,
      },
      { concurrency: 'unbounded' },
    );

    yield* Effect.succeed(status).pipe(
      Effect.filterOrFail(
        (termination) => termination._tag === 'Exited' && termination.code === 0,
        () => {
          const diagnostic = stderr.toString('utf8');
          const detail = trim(diagnostic);

          const { summary, ...termination } = Match.value(status).pipe(
            Match.tag('Exited', ({ code }) => ({
              summary: `Git exited with status ${String(code)}`,
              status: code,
              signal: null,
            })),
            Match.tag('Signaled', ({ signal }) => ({
              summary: `Git terminated by ${signal}`,
              status: null,
              signal,
            })),
            Match.exhaustive,
          );

          return GitExitError.make({
            ...termination,
            message: detail === '' ? summary : `${summary}: ${detail}`,
            stderr: diagnostic,
          });
        },
      ),
    );

    return stdout;
  },
  Effect.scoped,
  Effect.mapError((cause) => ChangesExternalError.make({ operation: 'git', cause })),
);

const git = Effect.fn('git')(function* ({ root, args }: { root: string; args: readonly string[] }) {
  const stdout = yield* runGit({ root, args });
  return yield* Effect.try({
    try: () => decodeUtf8({ bytes: stdout, bom: 'strip' }),
    catch: (cause) => ChangesExternalError.make({ operation: 'decode', cause }),
  });
});

const parseTrackedChanges = ({
  raw,
  scope,
  ignore,
}: {
  raw: string;
  scope: TrackedScope;
  ignore: WikiIgnore;
}): Result.Result<WikiChange[], ChangesError> => {
  const fields = raw === '' ? [] : split(replace(raw, /\0$/u, ''), '\0');
  return Result.gen(function* () {
    const changes: WikiChange[] = [];
    const cursor = fields.values();

    for (const status of cursor) {
      const from = yield* Result.filterOrFail(
        Result.succeed(cursor.next().value),
        (path): path is string => status !== '' && path !== undefined,
        () => ChangesError.make({ message: 'Invalid Git diff output' }),
      );

      const change = yield* Match.value(/^[RC]/u.test(status)).pipe(
        Match.when(false, () => Result.succeed(visibleChange({ scope, status, path: from }, ignore))),
        Match.when(true, () =>
          Result.succeed(cursor.next().value).pipe(
            Result.filterOrFail(isNotUndefined, () => ChangesError.make({ message: 'Invalid Git rename output' })),
            Result.map((path) => visibleChange({ scope, status, from, path }, ignore)),
          ),
        ),
        Match.exhaustive,
      );

      changes.push(...Option.toArray(change));
    }

    return changes;
  });
};

export const readWikiChanges = Effect.fn('changes')(function* <E>({
  root: rootInput,
  baseline,
  loadIgnore,
}: {
  root: string;
  baseline: string;
  loadIgnore: (root: string) => Effect.Effect<WikiIgnore, E>;
}) {
  yield* Effect.succeed(baseline).pipe(
    Effect.filterOrFail(
      (revision) => revision.length > 0 && !startsWith(revision, '-') && !containsAsciiControl({ value: revision }),
      () =>
        ChangesError.make({
          message: 'A valid --since revision is required',
        }),
    ),
  );
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(rootInput);

  const top = yield* Effect.map(git({ root, args: ['rev-parse', '--show-toplevel'] }), trim);

  yield* fs.realPath(top).pipe(
    Effect.filterOrFail(
      (topLevel) => topLevel === root,
      () =>
        ChangesError.make({
          message: '--root must be the Git repository root',
        }),
    ),
  );

  const commit = yield* Effect.map(git({ root, args: ['rev-parse', '--verify', `${baseline}^{commit}`] }), trim);

  const shallow = yield* Effect.map(git({ root, args: ['rev-parse', '--is-shallow-repository'] }), (value) => trim(value) === 'true');

  const ignore = yield* Effect.mapError(loadIgnore(root), (cause) => ChangesExternalError.make({ operation: 'ignore', cause }));

  const diffs = [
    { scope: 'committed', args: [commit, 'HEAD'] },
    { scope: 'staged', args: ['--cached'] },
    { scope: 'unstaged', args: [] },
  ] as const;

  const tracked = yield* Effect.forEach(
    diffs,
    Effect.fnUntraced(function* ({ scope, args }) {
      const raw = yield* git({
        root,
        args: ['diff', '--name-status', '-z', '--find-renames', ...args, '--'],
      });

      return yield* Effect.fromResult(
        parseTrackedChanges({
          raw,
          scope,
          ignore,
        }),
      );
    }),
    { concurrency: 1 },
  );

  const untracked = yield* git({
    root,
    args: ['ls-files', '--others', '--exclude-standard', '-z'],
  });

  const untrackedFiles = flatMap(split(untracked, '\0'), (path): WikiChange[] =>
    path.length > 0 && !ignore.ignores(path) ? [{ scope: 'untracked', status: '?', path }] : [],
  );

  return {
    baseline: commit,
    shallow,
    scope: 'working-tree' as const,
    changes: [...flatten(tracked), ...untrackedFiles],
  };
});

export const changes = Effect.fnUntraced(
  function* ({ root, baseline }: { root: string; baseline: string }) {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    return yield* readWikiChanges({ root, baseline, loadIgnore: (base) => loadWikiIgnore(base, fs, paths) });
  },
  Effect.mapError((error) =>
    WikiOperationFailure.make({
      operation: 'changes',
      cause: originalPlatformError(error instanceof ChangesExternalError ? error.cause : error),
    }),
  ),
);
