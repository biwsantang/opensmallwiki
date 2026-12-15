import * as Effect from 'effect/Effect';
import { actionEffect } from '../adapters/inbound/runner/Action.js';
import { loadActionConfig } from './ActionConfig.js';
import { actionLayer } from './action.layer.js';

export const main = Effect.gen(function* () {
  const env = process.env;
  return yield* actionEffect({ env, config: loadActionConfig(env) });
}).pipe(Effect.provide(actionLayer));
