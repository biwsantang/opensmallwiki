import { layer as nodeChildProcess } from '@effect/platform-node/NodeChildProcessSpawner';
import { layerDigest } from '@effect/platform-node/NodeCrypto';
import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { makeClaimUpdatesLive } from '@opensmallwiki/core';
import { ClaimReader } from '@opensmallwiki/core/wiki/ports/claim-reader';
import { EvidenceSource } from '@opensmallwiki/core/wiki/ports/evidence-source';
import { WikiReadLive } from '@opensmallwiki/core/wiki/read';
import { layerWebCrypto } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { checkoutClaimCommitter } from '../adapters/outbound/checkout/CheckoutClaimCommitter.js';
import { checkoutPageCatalog } from '../adapters/outbound/checkout/CheckoutPageCatalog.js';
import { checkoutClaimReader } from '../adapters/outbound/checkout/CheckoutClaimReader.js';
import { evidenceAdapter } from '../adapters/outbound/checkout/CheckoutEvidenceFiles.js';
import { checkoutEvidenceSource, EvidenceRepository } from '../adapters/outbound/checkout/CheckoutEvidence.js';
import { YamlPageMetadataLive } from '../adapters/outbound/checkout/YamlPageMetadata.js';
import { bindClaimVersion } from './CliConfig.js';

const platform = Layer.mergeAll(nodeFileSystem, nodePath, layerDigest);

const evidenceSource = Layer.effect(EvidenceSource, checkoutEvidenceSource).pipe(
  Layer.provide(Layer.succeed(EvidenceRepository, evidenceAdapter)),
);

export const wikiReadLayer = WikiReadLive.pipe(
  Layer.provide(Layer.mergeAll(checkoutPageCatalog, Layer.effect(ClaimReader, checkoutClaimReader), evidenceSource)),
);
export const cliLayer = wikiReadLayer.pipe(Layer.provideMerge(platform));
export const cliWriteLayer = (packageJsonUrl: URL) =>
  Layer.unwrap(Effect.map(bindClaimVersion(packageJsonUrl), ({ readVersion }) => makeClaimUpdatesLive(readVersion))).pipe(
    Layer.provide(Layer.mergeAll(checkoutClaimCommitter, evidenceSource, YamlPageMetadataLive)),
    Layer.provide(layerWebCrypto),
  );
export const cliInitLayer = layerWebCrypto;
export const cliGitLayer = nodeChildProcess;
