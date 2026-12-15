import * as Option from 'effect/Option';
import type { WikiChange, WikiIgnore } from './WikiTypes.js';

export type { TrackedScope, WikiChange, WikiIgnore } from './WikiTypes.js';

export function visibleChange(change: WikiChange, ignore: WikiIgnore): Option.Option<WikiChange> {
  const { scope, status, from, path } = change;
  const visibleFrom = from !== undefined && !ignore.ignores(from);
  const visiblePath = path !== undefined && !ignore.ignores(path);
  return visibleFrom || visiblePath
    ? Option.some({ scope, status, ...(visibleFrom ? { from } : {}), ...(visiblePath ? { path } : {}) })
    : Option.none();
}
