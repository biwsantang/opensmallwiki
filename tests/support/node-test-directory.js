import { Effect } from 'effect';
import { createTestDirectory } from './temporary-directory.ts';

export function makeTestDirectory({ prefix }) {
  return Effect.runPromise(createTestDirectory({ prefix }));
}
