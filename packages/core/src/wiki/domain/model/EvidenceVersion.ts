import * as Base64Url from 'effect/encoding/Base64Url';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { formatRepositoryEvidenceResource } from './RepositoryEvidenceResource.js';
import type { Evidence } from './EvidenceTypes.js';
import type { LineRange } from './RepositoryEvidenceResource.js';

const rangePrefix = 'repo-lines-v1:sha256:';
const contextSize = 3;
const sha256 = /^[a-f0-9]{64}$/u;
const hashSchema = Schema.String.check(Schema.isPattern(sha256));
const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: contextSize }));
const metadataSchema = Schema.Struct({
  selectedLineCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  firstSelectedLineHash: hashSchema,
  lastSelectedLineHash: hashSchema,
  precedingContextLineCount: count,
  precedingContextHash: hashSchema,
  followingContextLineCount: count,
  followingContextHash: hashSchema,
});
const decodeMetadata = Schema.decodeUnknownResult(Schema.fromJsonString(metadataSchema), { onExcessProperty: 'error' });

type RangeMetadata = typeof metadataSchema.Type;
type HashText = (content: string) => string;
interface Span {
  start: number;
  end: number;
}

// Keep the v1 wire format readable for existing sidecars, including ones emitted by OpenWiki.
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/claims/evidence/repository/resolver.ts#L613-L684
export function parseLineRangeVersion(version: string | undefined) {
  if (version === undefined || !version.startsWith(rangePrefix)) return null;
  const body = version.slice(rangePrefix.length);
  const delimiter = body.indexOf(':');
  if (delimiter === -1) return null;
  const contentHash = body.slice(0, delimiter);
  if (!sha256.test(contentHash)) return null;
  // Older readers accepted both Base64 alphabets and ignored non-alphabet characters.
  const encoded = body
    .slice(delimiter + 1)
    .split('=', 1)[0]
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/[^A-Za-z0-9_-]/gu, '');
  const base64 = encoded.length % 4 === 1 ? encoded.slice(0, -1) : encoded;
  const metadata = Base64Url.decodeString(base64).pipe(Result.flatMap(decodeMetadata), Result.getOrNull);
  return metadata === null ? null : { contentHash, metadata };
}

function fingerprintRange(lines: string[], span: Span, hash: HashText): string {
  const before = Math.max(0, span.start - contextSize);
  const after = Math.min(lines.length, span.end + contextSize);
  // Field order is part of the persisted fingerprint.
  const metadata: RangeMetadata = {
    selectedLineCount: span.end - span.start,
    firstSelectedLineHash: hash(lines[span.start]),
    lastSelectedLineHash: hash(lines[span.end - 1]),
    precedingContextLineCount: span.start - before,
    precedingContextHash: hash(lines.slice(before, span.start).join('')),
    followingContextLineCount: after - span.end,
    followingContextHash: hash(lines.slice(span.end, after).join('')),
  };
  const contentHash = hash(lines.slice(span.start, span.end).join(''));
  return `${rangePrefix}${contentHash}:${Base64Url.encode(JSON.stringify(metadata))}`;
}

function boundaries(lines: string[], length: number, digest: string, edge: 'start' | 'end', hash: HashText): number[] {
  if (length === 0) return [edge === 'start' ? 0 : lines.length];
  const matches: number[] = [];
  for (let start = 0; start + length <= lines.length; start++) {
    if (hash(lines.slice(start, start + length).join('')) === digest) {
      matches.push(edge === 'start' ? start + length : start);
    }
  }
  return matches;
}

// Compatible relocation order: unchanged at the hint, unique unchanged match,
// then edited text between uniquely identifiable exterior anchors.
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/claims/evidence/repository/resolver.ts#L294-L338
function relocate(lines: string[], hint: Span | null, previous: NonNullable<ReturnType<typeof parseLineRangeVersion>>, hash: HashText) {
  const { contentHash, metadata } = previous;
  const length = metadata.selectedLineCount;
  const sameText = ({ start, end }: Span) => hash(lines.slice(start, end).join('')) === contentHash;
  if (hint !== null && hint.end - hint.start === length && sameText(hint)) {
    return { span: hint, unchanged: true };
  }

  const lineHashes = lines.map((line) => hash(line));
  const unchanged: Span[] = [];
  for (let start = 0; start + length <= lines.length; start++) {
    const end = start + length;
    if (
      lineHashes[start] === metadata.firstSelectedLineHash &&
      lineHashes[end - 1] === metadata.lastSelectedLineHash &&
      sameText({ start, end })
    ) {
      unchanged.push({ start, end });
    }
  }
  if (unchanged.length === 1) return { span: unchanged[0], unchanged: true };

  const starts = boundaries(lines, metadata.precedingContextLineCount, metadata.precedingContextHash, 'start', hash);
  const ends = boundaries(lines, metadata.followingContextLineCount, metadata.followingContextHash, 'end', hash);
  const endSet = new Set(ends);
  const startSet = new Set(starts);
  const anchored = unchanged.filter(({ start, end }) => startSet.has(start) && endSet.has(end));
  if (anchored.length === 1) return { span: anchored[0], unchanged: true };

  // With sorted boundaries, the last end and the first start form the widest
  // candidate. A second valid start or end makes the edited range ambiguous.
  const start = starts[0];
  const end = ends.at(-1);
  if (start === undefined || end === undefined || start >= end) return null;
  if ((starts.length > 1 && starts[1] < end) || (ends.length > 1 && ends[ends.length - 2] > start)) return null;
  return { span: { start, end }, unchanged: false };
}

export function observeRepositoryEvidence({
  path,
  range,
  source,
  previousVersion,
  hash,
}: {
  path: string;
  range?: LineRange;
  source: string;
  previousVersion?: string;
  hash: HashText;
}): Evidence | null {
  if (range === undefined) {
    return { resource: formatRepositoryEvidenceResource({ path }), version: `repo-file-v1:sha256:${hash(source)}` };
  }
  // A final newline is part of its line; it does not create an empty line.
  const lines = source.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const hint = range.endLine <= lines.length ? { start: range.startLine - 1, end: range.endLine } : null;
  const previous = parseLineRangeVersion(previousVersion);
  const located = previous === null ? (hint === null ? null : { span: hint, unchanged: false }) : relocate(lines, hint, previous, hash);
  if (located === null) return null;
  const { span, unchanged } = located;
  return {
    resource: formatRepositoryEvidenceResource({ path, range: { startLine: span.start + 1, endLine: span.end } }),
    version: unchanged && previousVersion !== undefined ? previousVersion : fingerprintRange(lines, span, hash),
  };
}
