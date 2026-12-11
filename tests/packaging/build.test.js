import assert from 'node:assert/strict';
import { link, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { syncGenerated } from '../../tools/sync-generated.mjs';
import { makeTestDirectory } from '../support/node-test-directory.js';

async function fixture(t) {
  const root = await makeTestDirectory({ prefix: 'smallwiki-build-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('generated outputs synchronize deterministically and preserve unmanaged files', async (t) => {
  const root = await fixture(t);
  await syncGenerated(
    root,
    new Map([
      ['a.js', Buffer.from('a')],
      ['b.js', Buffer.from('b')],
    ]),
  );
  await writeFile(join(root, 'notes.txt'), 'keep');
  const updated = new Map([
    ['a.js', Buffer.from('A')],
    ['c.js', Buffer.from('c')],
  ]);
  await syncGenerated(root, updated);
  const manifest = await readFile(join(root, 'manifest.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(manifest).files), ['a.js', 'c.js']);
  assert.equal(await readFile(join(root, 'a.js'), 'utf8'), 'A');
  assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'keep');
  await assert.rejects(readFile(join(root, 'b.js')), { code: 'ENOENT' });
  await syncGenerated(root, updated);
  assert.equal(await readFile(join(root, 'manifest.json'), 'utf8'), manifest);
});

test('generated output preflight refuses modified files and unmanaged collisions', async (t) => {
  const root = await fixture(t);
  await syncGenerated(
    root,
    new Map([
      ['a.js', Buffer.from('old')],
      ['b.js', Buffer.from('b')],
    ]),
  );
  const manifest = await readFile(join(root, 'manifest.json'), 'utf8');
  await writeFile(join(root, 'b.js'), 'user edit');
  await writeFile(join(root, 'new.js'), 'unmanaged');
  const updated = new Map([
    ['a.js', Buffer.from('new')],
    ['new.js', Buffer.from('x')],
  ]);

  await assert.rejects(
    syncGenerated(root, updated),
    /Generated file was modified; preserve it before rebuilding: b\.js/u,
  );
  assert.equal(await readFile(join(root, 'a.js'), 'utf8'), 'old');
  assert.equal(await readFile(join(root, 'b.js'), 'utf8'), 'user edit');
  assert.equal(await readFile(join(root, 'manifest.json'), 'utf8'), manifest);
  await writeFile(join(root, 'b.js'), 'b');
  await assert.rejects(syncGenerated(root, updated), {
    message: 'Unmanaged file would be overwritten: new.js',
  });
  assert.equal(await readFile(join(root, 'new.js'), 'utf8'), 'unmanaged');
  assert.equal(await readFile(join(root, 'a.js'), 'utf8'), 'old');
  assert.equal(await readFile(join(root, 'manifest.json'), 'utf8'), manifest);
});

test('generated output preflight rejects hard-linked files', async (t) => {
  const root = await fixture(t);
  await syncGenerated(root, new Map([['a.js', Buffer.from('old')]]));
  await link(join(root, 'a.js'), join(root, 'alias'));
  await assert.rejects(
    syncGenerated(root, new Map([['a.js', Buffer.from('new')]])),
    /regular file/u,
  );
  assert.equal(await readFile(join(root, 'alias'), 'utf8'), 'old');
});
