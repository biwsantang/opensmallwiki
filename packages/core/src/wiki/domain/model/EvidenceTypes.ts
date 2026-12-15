export interface Evidence {
  resource: string;
  version: string;
}

export interface EvidenceClaim {
  id: string;
  evidence: Evidence[];
}

export interface EvidenceIssue {
  code: 'evidence_version_unsupported' | 'evidence_changed' | 'evidence_unresolved';
  claimId: string;
  resource: string;
  message?: string;
}
