export interface ActionFinding {
  code: string;
  page?: string;
  path?: string;
  resource?: string;
  message?: string;
}

export interface ActionReport {
  status: 'ok' | 'empty' | 'issues' | 'error';
  pagesChecked: number;
  issues: ActionFinding[];
}

export interface CommentOptions {
  api: string;
  repository: string;
  number: number;
  token: string;
  body: string;
  markerText: string;
  create?: boolean;
  request?: typeof fetch;
}
