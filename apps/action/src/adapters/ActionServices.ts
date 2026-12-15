import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';
import type { CommentOptions } from './ActionTypes.js';

export class PullRequestComments extends Context.Service<
  PullRequestComments,
  {
    readonly post: (options: Omit<CommentOptions, 'request'>) => Effect.Effect<'posted' | 'updated' | 'skipped', Error>;
  }
>()('@opensmallwiki/action/PullRequestComments') {}

export class RunnerOutput extends Context.Service<
  RunnerOutput,
  {
    readonly log: (value: string) => Effect.Effect<void>;
    readonly error: (value: string) => Effect.Effect<void>;
  }
>()('@opensmallwiki/action/RunnerOutput') {}
