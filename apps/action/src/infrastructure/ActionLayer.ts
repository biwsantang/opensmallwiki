import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { WikiReadLive } from '@opensmallwiki/core/wiki/read';
import * as Layer from 'effect/Layer';
import { checkoutPageCatalog } from '../adapters/outbound/checkout/CheckoutPageCatalog.js';
import { checkoutClaims } from '../adapters/outbound/checkout/CheckoutClaims.js';

const checkoutReaders = Layer.merge(checkoutClaims, checkoutPageCatalog);

export const actionLayer = WikiReadLive.pipe(
  Layer.provide(checkoutReaders),
  Layer.provideMerge(Layer.mergeAll(nodeFileSystem, nodePath, layerDigest)),
);
