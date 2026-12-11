import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { checkWikiProgram, wikiPages } from '@opensmallwiki/core/wiki';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import { actionErrorMessage } from './action.errors.js';
import { actionEffect } from './action.js';

const program = actionEffect({
  env: process.env,
  deps: {
    checkWiki: (root) => checkWikiProgram({ root }),
    formatCheckError: ({ cause }) => actionErrorMessage(cause),
    log: (value) => process.stdout.write(`${value}\n`),
    error: (value) => process.stderr.write(`${value}\n`),
  },
});

const actionPlatform = [nodeFileSystem, nodePath, layerDigest] as const;

const services = wikiPages.pipe(
  Layer.provideMerge(Layer.mergeAll(...actionPlatform)),
);

await using runtime = ManagedRuntime.make(services);
process.exitCode = await runtime.runPromise(program);
