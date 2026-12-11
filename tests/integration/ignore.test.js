import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { OpenWikiIgnore } from '../../packages/core/src/vendor/openwiki/ignore.js';
import { update } from '../support/cli.js';
import { makeTestDirectory } from '../support/node-test-directory.js';

test('OpenWiki ignore rules use ordered, case-insensitive glob matching', () => {
  const ignore = OpenWikiIgnore.parse(
    '# comment\n/secrets/**\n!secrets/public.txt\n*.log\nbuild/\n',
  );
  assert.equal(ignore.ignores('Secrets/token.txt'), true);
  assert.equal(ignore.ignores('secrets/public.txt'), false);
  assert.equal(ignore.ignores('sub/a.LOG'), true);
  assert.equal(ignore.ignores('build'), false);
  assert.equal(ignore.ignores('build', true), true);
  assert.equal(ignore.ignores('build/a'), true);
});

test('ignored evidence is rejected and existing evidence becomes unresolved', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-ignore-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'openwiki'));
  await writeFile(join(root, 'openwiki/a.md'), '# A\n');
  await writeFile(join(root, 'source.js'), 'source\n');
  const decisions = {
    claims: [
      {
        statement: 'Source exists',
        evidence: [{ resource: 'repo://source.js' }],
      },
    ],
  };
  await update(root, '/openwiki/a.md', decisions);
  const before = await readFile(join(root, 'openwiki/.claims/a.json'), 'utf8');
  await writeFile(join(root, '.openwikiignore'), 'source.js\n');
  const invoke = (command, input) =>
    spawnSync(
      process.execPath,
      [
        resolve('dist/cli.js'),
        command,
        '--root',
        root,
        '--page',
        '/openwiki/a.md',
        '--json',
      ],
      { input, encoding: 'utf8' },
    );
  const checked = invoke('check');
  assert.equal(checked.status, 2, checked.stderr);
  assert.equal(
    JSON.parse(checked.stdout).issues[0].code,
    'evidence_unresolved',
  );
  const rejected = invoke('update', JSON.stringify(decisions));
  assert.equal(rejected.status, 1);
  assert.match(JSON.parse(rejected.stderr).error, /excluded/u);
  assert.equal(
    await readFile(join(root, 'openwiki/.claims/a.json'), 'utf8'),
    before,
  );
});
