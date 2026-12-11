import { getOctokit } from '@actions/github';
import { RequestError } from '@octokit/request-error';
import { sha256Hex } from '@opensmallwiki/core/sha256';
import { findFirst, join, range, reduce, takeWhileFilter } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import { pipe } from 'effect/Function';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import { isNotNullish, isTruthy } from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { includes, replaceAll, slice, split } from 'effect/String';
import { actionErrorMessage, CommentDeliveryError } from './action.errors.js';
import type { ActionFinding, ActionReport, CommentOptions } from './types/action.types.js';

const warnings = new Set(['page_changed', 'evidence_changed', 'evidence_unresolved', 'orphan_sidecar']);

const githubUserFields = { login: Schema.NonEmptyString };
const decodeUser = Schema.decodeUnknownEffect(Schema.Struct(githubUserFields));

const decodeComments = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      user: Schema.NullOr(Schema.Struct(githubUserFields)),
      body: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    }),
  ),
);

const commentFailure = ({ cause }: Pick<CommentDeliveryError, 'cause'>) =>
  CommentDeliveryError.make({
    message: actionErrorMessage(cause),
    cause,
  });

export function counts(report: ActionReport) {
  const warning = reduce(report.issues, 0, (total, issue) => (warnings.has(issue.code) ? total + 1 : total));

  return { warning, error: report.issues.length - warning };
}

function renderFindingText({ value, limit }: { value: string | undefined; limit: number }) {
  return pipe(
    value,
    String,
    slice(0, limit),
    replaceAll(/[\r\n]+/gu, ' '),
    replaceAll('&', '&#38;'),
    replaceAll('<', '&#60;'),
    replaceAll('>', '&#62;'),
    replaceAll('`', '&#96;'),
    replaceAll('|', '&#124;'),
    replaceAll('@', '&#64;'),
    replaceAll('[', '&#91;'),
    replaceAll(']', '&#93;'),
    replaceAll('*', '&#42;'),
    replaceAll('_', '&#95;'),
    replaceAll('://', ':&#47;&#47;'),
    replaceAll(/www\./giu, 'www&#46;'),
  );
}

function findingCell({ issue, primary, fallback }: { issue: ActionFinding; primary: 'page' | 'resource'; fallback: 'path' | 'message' }) {
  const preferred = issue[primary];
  const value = isTruthy(preferred) ? preferred : issue[fallback];
  return renderFindingText({
    value: isTruthy(value) ? value : '—',
    limit: 300,
  });
}

function findingRow(issue: ActionFinding) {
  const level = warnings.has(issue.code) ? 'warning' : 'error';

  const location = findingCell({
    issue,
    primary: 'page',
    fallback: 'path',
  });

  const code = renderFindingText({ value: issue.code, limit: 100 });

  const detail = findingCell({
    issue,
    primary: 'resource',
    fallback: 'message',
  });

  return `| ${level} | ${location} | ${code} | ${detail} |`;
}

function findingTable({ heading, report }: { heading: readonly string[]; report: ActionReport }) {
  const table = ['', '| Severity | Page or path | Issue | Details |', '| --- | --- | --- | --- |'];

  let remainingBytes = 45_000 - Buffer.byteLength(join([...heading, ...table], '\n'));

  const rows = takeWhileFilter(report.issues.slice(0, 50), (issue) => {
    const row = findingRow(issue);
    remainingBytes -= 1 + Buffer.byteLength(row);

    return remainingBytes < 0 ? Result.failVoid : Result.succeed(row);
  });

  return matchBoolean(report.issues.length > rows.length, {
    onFalse: () => [...table, ...rows],
    onTrue: () => [...table, ...rows, '', `${report.issues.length - rows.length} more finding(s); see the workflow log.`],
  });
}

export const marker = Effect.fn('wikiReportMarker')(function* ({ root }: { root: string }) {
  const digest = yield* sha256Hex({ value: root });
  return `<!-- opensmallwiki:${slice(digest, 0, 24)} -->`;
});

export function render({ report, markerText, runUrl = '' }: { report: ActionReport; markerText: string; runUrl?: string }) {
  const total = counts(report);

  const headings = {
    ok: '✅ OpenSmallWiki: no issues detected',
    empty: 'ℹ️ OpenSmallWiki: no pages to check',
    issues: `⚠️ OpenSmallWiki: ${report.issues.length} issue(s) found`,
    error: '❌ OpenSmallWiki: check failed',
  };

  const title = [markerText, `### ${headings[report.status]}`, ''];
  const checkFailed = report.status === 'error';

  const heading = [
    ...title,
    checkFailed
      ? 'The check could not complete. See the workflow log for details.'
      : `Checked **${report.pagesChecked} materialized page(s)**. Errors: **${total.error}**; warnings: **${total.warning}**.`,
  ];

  return join(
    [
      ...heading,
      ...(!checkFailed && report.issues.length > 0 ? findingTable({ heading, report }) : []),
      ...(runUrl.length > 0 ? ['', `[View workflow run](${runUrl})`] : []),
      '',
      '<sub>Checks materialized files only; this does not establish complete Wiki freshness or factual correctness.</sub>',
    ],
    '\n',
  );
}

export const commentEffect = Effect.fn('deliverWikiComment')(function* ({
  api,
  repository,
  number,
  token,
  body,
  markerText,
  create = true,
  request,
}: CommentOptions) {
  const [owner, repo = ''] = split(repository, '/');

  const octokit = yield* Effect.try({
    try: () =>
      getOctokit(token, {
        baseUrl: api,
        request: request === undefined ? {} : { fetch: request },
      }),
    catch: (cause) => commentFailure({ cause }),
  });

  octokit.hook.before('request', (options) => {
    options.request = {
      ...options.request,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    };
  });

  const classifyRequestError = (operation: string, cause: Parameters<typeof commentFailure>[0]['cause']) =>
    Match.value(cause).pipe(
      Match.when(Match.instanceOf(RequestError), (error) =>
        matchBoolean(error.response === undefined, {
          onTrue: () => commentFailure({ cause: error.cause ?? error }),
          onFalse: () =>
            CommentDeliveryError.make({
              message: `comment ${operation} failed (HTTP ${error.status})`,
              cause: error,
            }),
        }),
      ),
      Match.orElse((error) => commentFailure({ cause: error })),
    );

  const call = Effect.fn('githubCommentRequest')(
    <A>({ run, operation }: { run: () => PromiseLike<A>; operation: 'author' | 'lookup' | 'delivery' }) =>
      Effect.tryPromise({
        try: run,
        catch: (cause) => classifyRequestError(operation, cause),
      }),
  );

  const lookupAuthor = call({
    run: () => octokit.rest.users.getAuthenticated(),
    operation: 'author',
  });

  const authorResponse = yield* lookupAuthor.pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.cause instanceof RequestError && error.cause.response !== undefined,
      () => Effect.succeedNone,
    ),
  );

  const author = yield* Option.match(authorResponse, {
    onNone: () => Effect.succeed({ login: 'github-actions[bot]' }),
    onSome: ({ data }) =>
      decodeUser(data).pipe(
        Effect.mapError((cause) =>
          CommentDeliveryError.make({
            message: 'invalid GitHub comment author response',
            cause,
          }),
        ),
      ),
  });

  const inspectPage = Effect.fn('inspectWikiCommentPage')(function* (page: number) {
    const response = yield* call({
      run: () =>
        octokit.rest.issues.listComments({
          owner,
          repo,
          issue_number: number,
          per_page: 100,
          page,
        }),
      operation: 'lookup',
    });

    const comments = yield* decodeComments(response.data).pipe(
      Effect.mapError((cause) =>
        CommentDeliveryError.make({
          message: 'invalid GitHub comment page response',
          cause,
        }),
      ),
    );

    const marked = findFirst(
      comments,
      (comment) => comment.user?.login === author.login && isNotNullish(comment.body) && includes(comment.body, markerText),
    );

    return Option.isSome(marked) || comments.length < 100 ? Result.succeed(marked) : Result.failVoid;
  });

  const found = yield* Effect.findFirstFilter(range(1, 100), inspectPage);

  const existing = yield* Effect.fromOption(found, () =>
    CommentDeliveryError.make({
      message: 'comment lookup exceeded pagination limit',
    }),
  );

  return yield* Option.match(existing, {
    onSome: (comment) =>
      Effect.as(
        call({
          run: () =>
            octokit.rest.issues.updateComment({
              owner,
              repo,
              comment_id: comment.id,
              body,
              request: { parseSuccessResponseBody: false },
            }),
          operation: 'delivery',
        }),
        'updated' as const,
      ),
    onNone: () =>
      matchBoolean(create, {
        onTrue: () =>
          Effect.as(
            call({
              run: () =>
                octokit.rest.issues.createComment({
                  owner,
                  repo,
                  issue_number: number,
                  body,
                  request: { parseSuccessResponseBody: false },
                }),
              operation: 'delivery',
            }),
            'posted' as const,
          ),
        onFalse: () => Effect.succeed('skipped' as const),
      }),
  });
});
