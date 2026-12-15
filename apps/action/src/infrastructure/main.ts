import { checkWiki } from '@opensmallwiki/core/wiki/read';
import * as Effect from 'effect/Effect';
import { actionErrorMessage } from '../adapters/ActionErrors.js';
import { actionEffect } from '../adapters/inbound/runner/Action.js';
import { commentEffect } from '../adapters/outbound/github/PullRequestComments.js';
import { loadActionConfig } from './ActionConfig.js';
import { actionLayer } from './ActionLayer.js';

export const main = actionEffect({
  env: process.env,
  config: loadActionConfig(process.env),
  deps: {
    checkWiki: (root) => checkWiki({ rootInput: root }),
    formatCheckError: ({ cause }) => actionErrorMessage(cause),
    postComment: commentEffect,
    log: (value) => process.stdout.write(`${value}\n`),
    error: (value) => process.stderr.write(`${value}\n`),
  },
}).pipe(Effect.provide(actionLayer));
