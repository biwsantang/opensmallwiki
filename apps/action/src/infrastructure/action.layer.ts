import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { WikiReadLive } from '@opensmallwiki/core/wiki/read';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { PullRequestComments, RunnerOutput } from '../adapters/ActionServices.js';
import { commentEffect } from '../adapters/outbound/github/PullRequestComments.js';
import { checkoutPageCatalog } from '../adapters/outbound/checkout/CheckoutPageCatalog.js';
import { checkoutClaims } from '../adapters/outbound/checkout/CheckoutClaims.js';

const checkoutReaders = Layer.merge(checkoutClaims, checkoutPageCatalog);

const wikiRead = WikiReadLive.pipe(Layer.provide(checkoutReaders));

const githubComments = Layer.succeed(PullRequestComments, { post: (options) => commentEffect(options) });
const processOutput = Layer.succeed(RunnerOutput, {
  log: (value) =>
    Effect.sync(() => {
      process.stdout.write(`${value}\n`);
    }),
  error: (value) =>
    Effect.sync(() => {
      process.stderr.write(`${value}\n`);
    }),
});

export const actionLayer = Layer.mergeAll(wikiRead, githubComments, processOutput).pipe(
  Layer.provideMerge(Layer.mergeAll(nodeFileSystem, nodePath, layerDigest)),
);
