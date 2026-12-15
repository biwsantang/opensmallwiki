import { getOctokit } from '@actions/github';
import { RequestError } from '@octokit/request-error';
import { findFirst, range } from 'effect/Array';
import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import { isNotNullish } from 'effect/Predicate';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { includes, split } from 'effect/String';
import { actionErrorMessage } from '../../ActionErrors.js';
import type { CommentOptions } from '../../ActionTypes.js';

class CommentDeliveryError extends Schema.TaggedError<CommentDeliveryError, { readonly brand: unique symbol }>()('CommentDeliveryError', {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Unknown),
}) {}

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
