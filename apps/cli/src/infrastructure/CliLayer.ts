import { layer as nodeChildProcess } from '@effect/platform-node/NodeChildProcessSpawner';
import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { ClaimReader } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { layerWebCrypto } from 'effect/crypto/SecureRandom';
import * as Layer from 'effect/Layer';
import { checkoutClaimCommitter } from '../adapters/outbound/checkout/CheckoutClaimCommitter.js';
import { checkoutPageCatalog } from '../adapters/outbound/checkout/CheckoutPageCatalog.js';
import { checkoutClaimReader, evidenceAdapter } from '../adapters/outbound/checkout/CheckoutClaimReader.js';
import { checkoutEvidenceSource, EvidenceRepository } from '../adapters/outbound/checkout/CheckoutEvidence.js';

const platform = Layer.mergeAll(nodeFileSystem, nodePath, layerDigest);

export const wikiPages = Layer.merge(
  Layer.effect(ClaimReader, checkoutClaimReader),
  Layer.effect(EvidenceSource, checkoutEvidenceSource),
).pipe(Layer.provide(Layer.succeed(EvidenceRepository, evidenceAdapter)));

export const cliLayer = platform;
export const cliWikiReadLayer = Layer.merge(checkoutPageCatalog, wikiPages);
export const cliWriteLayer = checkoutClaimCommitter.pipe(Layer.provideMerge(layerWebCrypto));
export const cliInitLayer = layerWebCrypto;
export const cliGitLayer = nodeChildProcess;
