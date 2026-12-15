import { containsAsciiControl } from '../../../shared/validation.js';
import { normalizeRepositoryPath } from './RepositoryPath.js';

export interface LineRange {
  startLine: number;
  endLine: number;
}

interface RepositoryEvidenceResource {
  path: string;
  range?: LineRange;
}

const prefix = 'repo://';

// Compatibility reference: OpenWiki's repository evidence URI format.
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/claims/evidence/repository/resource.ts#L85
export function parseRepositoryEvidenceResource(resource: string): RepositoryEvidenceResource {
  if (!resource.startsWith(prefix)) throw new Error(`Unsupported evidence resource: ${resource}`);

  const [pathText = '', rangeText, ...extra] = resource.slice(prefix.length).split('#');
  if (extra.length > 0) throw new Error(`Evidence resource contains an unescaped fragment delimiter: ${resource}`);

  let path: string;
  let fragment: string | undefined;
  try {
    path = decodeURIComponent(pathText);
    fragment = rangeText === undefined ? undefined : decodeURIComponent(rangeText);
  } catch {
    throw new Error(`Evidence resource contains invalid percent encoding: ${resource}`);
  }

  if (containsAsciiControl({ value: path })) throw new Error(`Evidence path contains a control character: ${resource}`);
  if (fragment !== undefined && containsAsciiControl({ value: fragment })) {
    throw new Error(`Evidence line range contains a control character: ${resource}`);
  }

  const normalized = normalizeRepositoryPath(path);
  if (
    normalized === '' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    /^[/\\]|^[a-z]:[/\\]/iu.test(path) ||
    /^[a-z]:\//iu.test(normalized)
  ) {
    throw new Error(`Evidence path must remain inside the repository: ${resource}`);
  }
  if (/^(?:\.git|openwiki)(?:\/|$)/iu.test(normalized)) {
    throw new Error(`Evidence cannot reference Git metadata or generated OpenWiki output: ${resource}`);
  }

  const relativePath = /[/\\]$/u.test(path) ? `${normalized}/` : normalized;
  return fragment === undefined ? { path: relativePath } : { path: relativePath, range: parseRange(fragment, resource) };
}

function parseRange(fragment: string, resource: string): LineRange {
  const match = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u.exec(fragment);
  if (match === null) throw new Error(`Evidence fragment must be a line range such as #L10-L24: ${resource}`);
  const startLine = Number(match[1]);
  const endLine = Number(match[2] ?? match[1]);
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)) {
    throw new Error(`Evidence line range exceeds the supported integer range: ${resource}`);
  }
  if (endLine < startLine) throw new Error(`Evidence line range must end at or after its start: ${resource}`);
  return { startLine, endLine };
}

export function formatRepositoryEvidenceResource({ path, range }: RepositoryEvidenceResource): string {
  let encoded: string;
  try {
    encoded = path
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
  } catch {
    throw new Error('Repository evidence contains an invalid Unicode sequence.');
  }
  if (
    range !== undefined &&
    (!Number.isSafeInteger(range.startLine) ||
      !Number.isSafeInteger(range.endLine) ||
      range.startLine < 1 ||
      range.endLine < range.startLine)
  ) {
    throw new Error('Repository evidence line range is invalid.');
  }
  const resource = range === undefined ? `${prefix}${encoded}` : `${prefix}${encoded}#L${range.startLine}-L${range.endLine}`;
  if (parseRepositoryEvidenceResource(resource).path !== path) {
    throw new Error(`Repository evidence is not normalized: ${resource}`);
  }
  return resource;
}
