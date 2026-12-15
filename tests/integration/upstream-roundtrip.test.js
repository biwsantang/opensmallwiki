import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { check, show, update } from '../support/cli.js';
import { makeTestDirectory } from '../support/node-test-directory.js';

test('OpenWiki v0.9.0 quickstart page and complete Claims sidecar round trip', async (t) => {
  const root = await makeTestDirectory({ prefix: 'upstream-roundtrip-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = JSON.parse(
    await readFile(
      new URL('../fixtures/openwiki-v0.9.0-quickstart.json', import.meta.url),
    ),
  );
  await Promise.all(
    Object.entries(fixture.sources).map(async ([path, content]) => {
      const file = join(root, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }),
  );
  await mkdir(join(root, 'openwiki/.claims'), { recursive: true });
  const page = '/openwiki/quickstart.md',
    file = join(root, page.slice(1));
  await writeFile(file, fixture.page);
  const sidecarFile = join(root, 'openwiki/.claims/quickstart.json');
  await writeFile(sidecarFile, JSON.stringify(fixture.sidecar));
  assert.deepEqual((await show(root, page)).sidecar, fixture.sidecar);
  const before = await check(root, page);
  assert.deepEqual(
    before.issues.map((issue) => [issue.code, issue.resource]),
    [
      ['evidence_changed', 'repo://package.json#L1-L9'],
      ['evidence_changed', 'repo://README.md#L349-L367'],
      [
        'evidence_changed',
        'repo://src/generation/repository-run.ts#L1638-L1780',
      ],
    ],
  );
  const affected = [...new Set(before.issues.map((issue) => issue.claimId))];
  const originalSidecar = await readFile(sidecarFile);
  await assert.rejects(update(root, page, {}));
  assert.equal(await readFile(file, 'utf8'), fixture.page);
  assert.deepEqual(await readFile(sidecarFile), originalSidecar);
  const updated = await update(root, page, { confirmedClaimIds: affected });
  assert.deepEqual(
    updated.sidecar.claims.map((claim) => claim.id),
    fixture.sidecar.claims.map((claim) => claim.id),
  );
  for (let i = 0; i < fixture.sidecar.claims.length; i++) {
    if (!affected.includes(fixture.sidecar.claims[i].id)) {
      assert.deepEqual(updated.sidecar.claims[i], fixture.sidecar.claims[i]);
    }
  }
  const markdown = await readFile(file, 'utf8');
  assert.equal(
    markdown.slice(markdown.indexOf('\n---\n') + 5),
    fixture.page.slice(fixture.page.indexOf('\n---\n') + 5),
  );
  assert.equal(
    updated.sidecar.pageVersion,
    `sha256:${createHash('sha256').update(markdown).digest('hex')}`,
  );
  const frontmatter = parse(markdown.match(/^---\n([\s\S]*?)\n---/u)[1]);
  assert.equal(frontmatter.title, 'OpenWiki Quickstart');
  assert.equal(frontmatter.sources.length, 18);
  assert.ok(
    frontmatter.verified.some((entry) => entry.by === 'opensmallwiki/0.1.0'),
  );
  assert.equal((await check(root, page)).status, 'ok');
});
