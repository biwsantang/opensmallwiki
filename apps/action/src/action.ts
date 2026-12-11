import { parseJsonText, serializeJsonText } from '@opensmallwiki/core/json';
import { isRecord } from '@opensmallwiki/core/validation';
import { contains } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import { pipe } from 'effect/Function';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import { Int, is, isGreaterThanOrEqualTo, isPattern, NonEmptyString, Struct, String as Text } from 'effect/Schema';
import { replace, replaceAll, startsWith } from 'effect/String';
import { actionErrorMessage, ActionInputError } from './action.errors.js';
import { commentEffect, counts, marker, render } from './report.js';
import type { ActionDependencies, ActionReport } from './types/action.types.js';

const repositoryName = /^[\w.-]+\/[\w.-]+$/u;

const pullRequestFields = {
  number: Int.check(isGreaterThanOrEqualTo(1)),
  repository: Text.check(isPattern(repositoryName)),
};

const isPullRequestContext = is(Struct(pullRequestFields));
const runnerInput = Option.liftPredicate(is(NonEmptyString));

const runnerInputs = [
  {
    name: 'INPUT_FAIL_ON',
    fallback: 'warning',
    allowed: ['warning', 'error', 'none'],
    message: 'fail-on must be warning, error, or none',
  },
  {
    name: 'INPUT_COMMENT',
    fallback: 'false',
    allowed: ['true', 'false'],
    message: 'comment must be true or false',
  },
  {
    name: 'INPUT_COMMENT_ON',
    fallback: 'issues',
    allowed: ['issues', 'always'],
    message: 'comment-on must be issues or always',
  },
] as const;

const parseActionInput = Effect.fn('parseActionInput')(<A>({ parse }: { parse: () => A }) =>
  Effect.try({
    try: parse,
    catch: (cause) => ActionInputError.make({ message: actionErrorMessage(cause), cause }),
  }),
);

const requireRunnerPath = Effect.fn('requireActionRunnerPath')(
  ({ name, value }: { name: 'GITHUB_WORKSPACE' | 'GITHUB_EVENT_PATH'; value: string | undefined }) =>
    Effect.fromOption(runnerInput(value), () => ActionInputError.make({ message: `${name} is missing` })),
);

const inputOrDefault = ({ value, fallback }: { value: string | undefined; fallback: string }) =>
  Option.getOrElse(runnerInput(value), () => fallback);

const isInside = ({ paths, parent, path }: { paths: Path.Path; parent: string; path: string }) => {
  const relative = paths.relative(parent, path);
  return relative !== '..' && !startsWith(relative, `..${paths.sep}`) && !paths.isAbsolute(relative);
};

const safeOutput = Effect.fn('safeActionOutput')(function* ({ filePath, label, root }: { filePath: string; label: string; root: string }) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  const absolute = yield* Effect.filterOrFail(
    Effect.succeed(filePath),
    (value) => paths.isAbsolute(value),
    () =>
      ActionInputError.make({
        message: `${label} must be an absolute path outside the workspace`,
      }),
  );

  const candidate = yield* Effect.filterOrFail(
    fs.realPath(absolute),
    (path) =>
      !isInside({
        paths,
        parent: root,
        path,
      }),
    () =>
      ActionInputError.make({
        message: `${label} must be outside the workspace`,
      }),
  );

  yield* fs.stat(candidate).pipe(
    Effect.filterOrFail(
      (info) => info.type === 'File',
      () =>
        ActionInputError.make({
          message: `${label} must be a regular file`,
        }),
    ),
    Effect.filterOrFail(
      ({ nlink }) => Option.isSome(nlink) && nlink.value === 1n,
      () =>
        ActionInputError.make({
          message: `${label} must not have hard links`,
        }),
    ),
  );

  return candidate;
});

const deliverComment = Effect.fn('deliverActionComment')(function* ({
  env,
  body,
  markerText,
  report,
  request,
}: {
  env: NodeJS.ProcessEnv;
  body: string;
  markerText: string;
  report: ActionReport;
  request?: typeof fetch;
}) {
  const fs = yield* FileSystem.FileSystem;

  const eventPath = yield* requireRunnerPath({
    name: 'GITHUB_EVENT_PATH',
    value: env.GITHUB_EVENT_PATH,
  });

  const eventBytes = yield* fs.readFile(eventPath);

  const eventJson = parseJsonText({
    text: Buffer.from(eventBytes).toString('utf8'),
  });

  const event = yield* eventJson.pipe(Effect.mapError((cause) => ActionInputError.make({ message: cause.message, cause })));

  const payload = isRecord(event) ? event : undefined;
  const pullRequest = payload?.pull_request;

  const number = (isRecord(pullRequest) ? pullRequest.number : undefined) ?? payload?.number;

  const repository = env.GITHUB_REPOSITORY;

  const api = inputOrDefault({
    value: env.GITHUB_API_URL,
    fallback: 'https://api.github.com',
  });

  yield* Effect.filterOrFail(
    parseActionInput({
      parse: () => new URL(api),
    }),
    (url) => url.protocol === 'https:' && url.username === '' && url.password === '' && url.search === '' && url.hash === '',
    () => ActionInputError.make({ message: 'invalid GitHub API URL' }),
  );

  const context = yield* Effect.filterOrFail(Effect.succeed({ number, repository }), isPullRequestContext, () =>
    ActionInputError.make({ message: 'invalid pull request context' }),
  );

  const token = yield* Effect.fromOption(runnerInput(env.INPUT_GITHUB_TOKEN), () =>
    ActionInputError.make({ message: 'GitHub token is missing' }),
  );

  return yield* commentEffect({
    api: replace(api, /\/$/u, ''),
    repository: context.repository,
    number: context.number,
    token,
    body,
    request,
    markerText,
    create: env.INPUT_COMMENT_ON === 'always' || contains(['issues', 'error'], report.status),
  });
});

export const actionEffect = Effect.fn('runWikiAction')(function* <CheckError, CheckServices = never>({
  env,
  deps,
}: {
  env: NodeJS.ProcessEnv;
  deps: ActionDependencies<CheckError, CheckServices>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  let output: string | undefined;
  let summary: string | undefined;
  let workspace: string | undefined;
  let selected: string | undefined;

  const failedWikiReport = ({ formatMessage }: { formatMessage: () => string }): ActionReport => {
    deps.error(`Wiki check error: ${formatMessage()}`);
    return { status: 'error', pagesChecked: 0, issues: [] };
  };

  const appendRunnerFile = Effect.fn('appendActionRunnerFile')(
    ({ path, contents, label }: { path: string; contents: string; label: 'job summary' | 'Action output' }) =>
      Effect.match(fs.writeFileString(path, contents, { flag: 'a' }), {
        onSuccess: () => true,
        onFailure: (error) => {
          deps.error(`Cannot write ${label}: ${actionErrorMessage(error)}`);
          return false;
        },
      }),
  );

  const wikiCheck = Effect.gen(function* () {
    const workspacePath = yield* requireRunnerPath({
      name: 'GITHUB_WORKSPACE',
      value: env.GITHUB_WORKSPACE,
    });

    const workspaceRoot = yield* fs.realPath(workspacePath);
    workspace = workspaceRoot;
    output = yield* Option.match(runnerInput(env.GITHUB_OUTPUT), {
      onNone: () => Effect.undefined,
      onSome: (filePath) =>
        safeOutput({
          filePath,
          label: 'output',
          root: workspaceRoot,
        }),
    });

    summary = yield* Option.match(runnerInput(env.GITHUB_STEP_SUMMARY), {
      onNone: () => Effect.undefined,
      onSome: (filePath) =>
        safeOutput({
          filePath,
          label: 'summary',
          root: workspaceRoot,
        }),
    });

    yield* Effect.forEach(
      runnerInputs,
      ({ name, fallback, allowed, message }) =>
        contains(allowed, inputOrDefault({ value: env[name], fallback })) ? Effect.void : Effect.fail(ActionInputError.make({ message })),
      { concurrency: 1, discard: true },
    );
    const root = inputOrDefault({ value: env.INPUT_ROOT, fallback: '.' });
    selected = yield* fs.realPath(paths.resolve(workspaceRoot, root));

    const checkedRoot = yield* Effect.filterOrFail(
      Effect.succeed(selected),
      (path) =>
        isInside({
          paths,
          parent: workspaceRoot,
          path,
        }),
      () =>
        ActionInputError.make({
          message: 'root must be inside the GitHub workspace',
        }),
    );

    return yield* Effect.match(deps.checkWiki(checkedRoot), {
      onSuccess: (value): ActionReport => value,
      onFailure: (error) =>
        failedWikiReport({
          formatMessage: () => (deps.formatCheckError ?? actionErrorMessage)(error),
        }),
    });
  });

  const report = yield* Effect.match(wikiCheck, {
    onSuccess: (value): ActionReport => value,
    onFailure: (error) =>
      failedWikiReport({
        formatMessage: () => actionErrorMessage(error),
      }),
  });

  const rootKey = pipe(
    runnerInput(selected),
    Option.flatMap((root) =>
      Option.map(runnerInput(workspace), (parent) => inputOrDefault({ value: paths.relative(parent, root), fallback: '.' })),
    ),
    Option.getOrElse(() => inputOrDefault({ value: env.INPUT_ROOT, fallback: '.' })),
  );

  const runUrl =
    /^https:\/\/github\.com$/u.test(env.GITHUB_SERVER_URL ?? '') &&
    repositoryName.test(env.GITHUB_REPOSITORY ?? '') &&
    /^\d+$/u.test(env.GITHUB_RUN_ID ?? '')
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : '';

  const markerText = yield* marker({ root: rootKey });

  const body = render({
    report,
    markerText,
    runUrl,
  });

  yield* Option.match(runnerInput(summary), {
    onNone: () => Effect.void,
    onSome: (path) =>
      appendRunnerFile({
        path,
        contents: `${body}\n`,
        label: 'job summary',
      }),
  });

  const commentStatus = yield* matchBoolean(env.INPUT_COMMENT === 'true' && env.GITHUB_EVENT_NAME === 'pull_request', {
    onFalse: () => Effect.succeed('skipped' as const),
    onTrue: () =>
      Effect.match(
        deliverComment({
          env,
          body,
          markerText,
          report,
          request: deps.commentRequest,
        }),
        {
          onFailure: (error) => {
            const detail = pipe(actionErrorMessage(error), replaceAll(/[\r\n]/gu, ' '));

            deps.error(`::warning::OpenSmallWiki could not post the PR comment: ${detail}`);

            return 'failed' as const;
          },
          onSuccess: (status) => status,
        },
      ),
  });

  const reportJson = yield* serializeJsonText(report).pipe(Effect.orDie);
  deps.log(reportJson);
  const totals = counts(report);

  const outputWritten = yield* Option.match(runnerInput(output), {
    onNone: () => Effect.succeed(true),
    onSome: (path) =>
      appendRunnerFile({
        path,
        contents: `status=${report.status}\npages-checked=${report.pagesChecked}\nerror-count=${totals.error}\nwarning-count=${totals.warning}\ncomment-status=${commentStatus}\n`,
        label: 'Action output',
      }),
  });

  return !outputWritten ||
    report.status === 'error' ||
    (inputOrDefault({ value: env.INPUT_FAIL_ON, fallback: 'warning' }) === 'warning' && report.issues.length > 0) ||
    (inputOrDefault({ value: env.INPUT_FAIL_ON, fallback: 'warning' }) === 'error' && totals.error > 0)
    ? 1
    : 0;
});
