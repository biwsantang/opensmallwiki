import type { Effect } from 'effect/Effect';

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

export interface ActionDependencies<CheckError, CheckServices = never> {
  checkWiki(root: string): Effect<ActionReport, CheckError, CheckServices>;
  formatCheckError?: (failure: CheckError) => string;
  log(value: string): void;
  error(value: string): void;
  postComment: (options: CommentOptions) => Effect<'posted' | 'updated' | 'skipped', Error>;
  commentRequest?: typeof fetch;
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
