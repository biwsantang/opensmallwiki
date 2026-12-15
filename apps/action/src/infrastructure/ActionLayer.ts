import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import * as Layer from 'effect/Layer';
import { checkoutPageCatalog } from '../adapters/outbound/checkout/CheckoutPageCatalog.js';
import { checkoutClaims } from '../adapters/outbound/checkout/CheckoutClaims.js';

export const actionLayer = Layer.merge(checkoutClaims, checkoutPageCatalog).pipe(
  Layer.provideMerge(Layer.mergeAll(nodeFileSystem, nodePath, layerDigest)),
);
