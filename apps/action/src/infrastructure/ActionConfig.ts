import { contains } from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import { is, NonEmptyString } from 'effect/Schema';
import { ActionInputError } from '../adapters/ActionErrors.js';

export const runnerInput = Option.liftPredicate(is(NonEmptyString));

export const inputOrDefault = ({ value, fallback }: { value: string | undefined; fallback: string }) =>
  Option.getOrElse(runnerInput(value), () => fallback);

export const loadActionConfig = (env: NodeJS.ProcessEnv) => ({
  root: inputOrDefault({ value: env.INPUT_ROOT, fallback: '.' }),
  failOn: inputOrDefault({ value: env.INPUT_FAIL_ON, fallback: 'warning' }),
  comment: inputOrDefault({ value: env.INPUT_COMMENT, fallback: 'false' }),
  commentOn: inputOrDefault({ value: env.INPUT_COMMENT_ON, fallback: 'issues' }),
});

export type ActionConfig = ReturnType<typeof loadActionConfig>;

export const validateActionConfig = ({ failOn, comment, commentOn }: ActionConfig) =>
  Effect.forEach(
    [
      { value: failOn, allowed: ['warning', 'error', 'none'], message: 'fail-on must be warning, error, or none' },
      { value: comment, allowed: ['true', 'false'], message: 'comment must be true or false' },
      { value: commentOn, allowed: ['issues', 'always'], message: 'comment-on must be issues or always' },
    ],
    ({ value, allowed, message }) => (contains(allowed, value) ? Effect.void : Effect.fail(ActionInputError.make({ message }))),
    { concurrency: 1, discard: true },
  );
