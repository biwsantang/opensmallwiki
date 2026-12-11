import type { OpenWikiIgnore } from "./ignore.js"

export class RepositoryEvidenceResolver {
  constructor(options: { rootDir: string; openWikiIgnore: OpenWikiIgnore })
  resolve(
    resource: string,
    previousVersion?: string,
  ): Promise<{ evidence: { resource: string; version: string } } | null>
}

export function parseLineRangeVersion(version: string): unknown
