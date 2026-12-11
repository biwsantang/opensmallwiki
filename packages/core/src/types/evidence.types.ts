import type { parseRepositoryEvidenceResource } from '../vendor/openwiki/resource.js';

export interface Evidence {
  resource: string;
  version: string;
}

export interface EvidenceClaim {
  id: string;
  evidence: Evidence[];
}

export interface EvidenceIssue {
  code:
    | 'evidence_version_unsupported'
    | 'evidence_changed'
    | 'evidence_unresolved';
  claimId: string;
  resource: string;
  message?: string;
}

export interface EvidenceAdapter<
  Range = NonNullable<
    ReturnType<typeof parseRepositoryEvidenceResource>['range']
  >,
> {
  parse(resource: string): { path: string; range?: Range };
  parseLineVersion(version: string): boolean;
  resolve(
    root: string,
    resource: string,
    previousVersion?: string,
  ): Promise<Evidence | null>;
  error(message: string): Error;
}
