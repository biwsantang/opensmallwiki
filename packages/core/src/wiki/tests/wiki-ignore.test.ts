import { assert, it } from 'vitest';
import { parseWikiIgnore } from '../domain/model/WikiIgnore.js';

it('matches ordered, case-insensitive .openwikiignore globs', () => {
  const ignore = parseWikiIgnore('# comment\n/secrets/**\n!secrets/public.txt\n*.log\nbuild/\n');
  assert.isTrue(ignore.ignores('Secrets/token.txt'));
  assert.isFalse(ignore.ignores('secrets/public.txt'));
  assert.isFalse(ignore.ignores('nested/secrets/token.txt'));
  assert.isTrue(ignore.ignores('sub/a.LOG'));
  assert.isFalse(ignore.ignores('build'));
  assert.isTrue(ignore.ignores('build', true));
  assert.isTrue(ignore.ignores('build/a'));
});
