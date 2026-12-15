export function normalizeRepositoryPath(path: string, { rooted = false } = {}): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/gu, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') {
      parts.push(part);
    } else if (parts.length > 0 && parts.at(-1) !== '..') {
      parts.pop();
    } else if (!rooted) {
      parts.push(part);
    }
  }
  return parts.join('/');
}
