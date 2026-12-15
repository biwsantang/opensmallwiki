import { normalizeRepositoryPath } from './RepositoryPath.js';

// Compatibility reference: OpenWiki's ordered, case-insensitive ignore rules.
// https://github.com/langchain-ai/openwiki/blob/b7027e3299c666e426cf218b3412a05767f702b6/src/agent/openwiki-ignore.ts#L18
export function parseWikiIgnore(text: string) {
  const rules = text
    .split(/\r?\n/u)
    .flatMap((line) => {
      const pattern = line.trim().replace(/\\/gu, '/');
      if (pattern === '' || pattern.startsWith('#')) return [];
      const include = pattern.startsWith('!');
      const slashPath = (include ? pattern.slice(1) : pattern).replace(/^\.\/+/u, '').replace(/\/+/gu, '/');
      const directoryOnly = slashPath.endsWith('/');
      const glob = slashPath.replace(/^\/|\/$/gu, '');
      if (glob === '') return [];

      const tokens = glob.match(/\*\*\/|\*\*|\*|\?|[^*?]/gu) ?? [];
      const regex = tokens
        .map((token) => {
          switch (token) {
            case '**/':
              return '(?:.*/)?';
            case '**':
              return '.*';
            case '*':
              return '[^/]*';
            case '?':
              return '[^/]';
            default:
              return token.replace(/[|\\{}()[\]^$+*?.]/gu, '\\$&');
          }
        })
        .join('');
      const start = slashPath.startsWith('/') || glob.includes('/') ? '^' : '(?:^|/)';
      return [{ matcher: new RegExp(`${start}${regex}(?:/.*)?$`, 'iu'), include, directoryOnly }];
    })
    .reverse();

  return {
    ignores(path: string, directory = false): boolean {
      const normalized = normalizeRepositoryPath(path, { rooted: true });
      if (normalized === '') return false;
      const isNested = normalized.includes('/');
      const last = rules.find(({ matcher, directoryOnly }) => (!directoryOnly || directory || isNested) && matcher.test(normalized));
      return last?.include === false;
    },
  };
}
