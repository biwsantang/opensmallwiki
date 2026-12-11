import { isString } from 'effect/Predicate';
import { assert } from 'vitest';

// The Action constructs URLs as strings; fail tests if that contract changes.
export const requestUrl = ({
  input,
}: {
  input: Parameters<typeof fetch>[0];
}): string => {
  assert.ok(isString(input), 'Expected a URL string');
  return input;
};
