import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { check, update } from '../support/cli.js';
import { makeTestDirectory } from '../support/node-test-directory.js';

async function fixture(t) {
  const root = await makeTestDirectory({ prefix: 'evidence-lines-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'openwiki'));
  await writeFile(join(root, 'openwiki/a.md'), '# A\n');
  return root;
}

test('OpenWiki v0.9.0 evidence is checked and survives relocation', async (t) => {
  const root = await fixture(t);
  const upstream = JSON.parse(
    await readFile(
      new URL('../fixtures/openwiki-v0.9.0-evidence.json', import.meta.url),
    ),
  );
  const file = join(root, upstream.sourcePath);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, upstream.source);
  const page = '/openwiki/a.md';
  const initial = await update(root, page, {
    claims: [
      {
        statement: 'Upstream',
        evidence: [{ resource: upstream.evidence.resource }],
      },
    ],
  });
  const claim = initial.sidecar.claims[0];
  assert.deepEqual(claim.evidence[0], upstream.evidence);
  assert.equal((await check(root, page)).status, 'ok');
  await writeFile(file, `inserted line\n${upstream.source}`);
  assert.equal((await check(root, page)).status, 'ok');
  const confirmed = await update(root, page, { confirmedClaimIds: [claim.id] });
  assert.notEqual(
    confirmed.sidecar.claims[0].evidence[0].resource,
    upstream.evidence.resource,
  );
  assert.equal(
    confirmed.sidecar.claims[0].evidence[0].version,
    upstream.evidence.version,
  );
  assert.equal((await check(root, page)).status, 'ok');
});

test('line changes, unresolved ambiguity and Action match page check', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md',
    file = join(root, 'source.js');
  const original = 'before1\nbefore2\nbefore3\nselected\nend1\nend2\nend3\n';
  await writeFile(file, original);
  const initial = await update(root, page, {
    claims: [
      {
        statement: 'Selected',
        evidence: [{ resource: 'repo://source.js#L4' }],
      },
    ],
  });
  const claim = initial.sidecar.claims[0];
  assert.equal(claim.evidence[0].resource, 'repo://source.js#L4-L4');
  await writeFile(file, original.replace('selected\n', 'changed\n'));
  assert.equal((await check(root, page)).issues[0].code, 'evidence_changed');
  const output = join(dirname(root), `${root.split('/').at(-1)}-output`);
  await writeFile(output, '');
  t.after(() => rm(output, { force: true }));
  const action = spawnSync(process.execPath, [resolve('dist/action.js')], {
    env: {
      ...process.env,
      GITHUB_WORKSPACE: root,
      INPUT_ROOT: '.',
      GITHUB_OUTPUT: output,
    },
    encoding: 'utf8',
  });
  assert.equal(action.status, 1, action.stderr);
  assert.ok(
    JSON.parse(action.stdout).issues.some(
      (issue) => issue.code === 'evidence_changed',
    ),
  );
  const confirmed = await update(root, page, { confirmedClaimIds: [claim.id] });
  assert.notEqual(
    confirmed.sidecar.claims[0].evidence[0].version,
    claim.evidence[0].version,
  );
  assert.equal((await check(root, page)).status, 'ok');
  await writeFile(file, original + original);
  const before = await readFile(join(root, 'openwiki/.claims/a.json'));
  assert.equal((await check(root, page)).issues[0].code, 'evidence_unresolved');
  await assert.rejects(update(root, page, { confirmedClaimIds: [claim.id] }));
  assert.deepEqual(
    await readFile(join(root, 'openwiki/.claims/a.json')),
    before,
  );
});
