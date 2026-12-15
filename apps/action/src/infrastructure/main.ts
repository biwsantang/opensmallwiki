import * as Effect from 'effect/Effect';
import { actionEffect } from '../adapters/inbound/runner/Action.js';
import { commentEffect } from '../adapters/outbound/github/PullRequestComments.js';
import { loadActionConfig } from './ActionConfig.js';
import { actionLayer } from './ActionLayer.js';

export const main = actionEffect({
  env: process.env,
  config: loadActionConfig(process.env),
  deps: {
    postComment: commentEffect,
    log: (value) => process.stdout.write(`${value}\n`),
    error: (value) => process.stderr.write(`${value}\n`),
  },
}).pipe(Effect.provide(actionLayer));
