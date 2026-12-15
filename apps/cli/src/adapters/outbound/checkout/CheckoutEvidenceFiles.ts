import {
  observeRepositoryEvidence,
  parseLineRangeVersion,
  parseRepositoryEvidenceResource,
  parseWikiIgnore,
} from '@opensmallwiki/core/wiki/checkout-format';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ClaimsError } from '@opensmallwiki/core/claims/error';
import type { EvidenceAdapter } from './CheckoutEvidence.js';

const isMissing = (cause: unknown) => cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';

export async function loadWikiIgnore(root: string) {
  try {
    return parseWikiIgnore(await readFile(join(root, '.openwikiignore'), 'utf8'));
  } catch (cause) {
    if (isMissing(cause)) return parseWikiIgnore('');
    throw cause;
  }
}

async function readEvidence(root: string, resource: string, previousVersion?: string) {
  const ignore = await loadWikiIgnore(root);
  const reference = parseRepositoryEvidenceResource(resource);
  if (ignore.ignores(reference.path)) {
    throw new Error(`Evidence path is excluded by .openwikiignore: ${reference.path}`);
  }

  const candidate = resolve(root, reference.path);
  const relativePath = relative(root, candidate);
  if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error(`Evidence path escapes the repository: ${reference.path}`);
  }
  let source: string;
  try {
    const metadata = await lstat(candidate);
    if (metadata.isSymbolicLink()) throw new Error(`Evidence cannot reference a symbolic link: ${reference.path}`);
    if (!metadata.isFile()) return null;
    const physical = await realpath(candidate);
    if (physical !== candidate) throw new Error(`Evidence path traverses a symbolic link or filesystem alias: ${reference.path}`);
    source = await readFile(physical, 'utf8');
  } catch (cause) {
    if (isMissing(cause)) return null;
    if (cause instanceof Error && !('code' in cause)) throw cause;
    throw new Error(`Unable to read evidence ${reference.path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }

  return observeRepositoryEvidence({
    ...reference,
    source,
    previousVersion,
    hash: (text) => createHash('sha256').update(text).digest('hex'),
  });
}

export const evidenceAdapter: EvidenceAdapter = {
  parse: parseRepositoryEvidenceResource,
  parseLineVersion: (version) => Boolean(parseLineRangeVersion(version)),
  error: (message) => ClaimsError.make({ message, code: 'invalid' }),
  resolve: readEvidence,
};
