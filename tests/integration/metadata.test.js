import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { check, update } from '../support/cli.js';
import { makeTestDirectory } from '../support/node-test-directory.js';

async function fixture(t) {
  const root = await makeTestDirectory({ prefix: 'wiki-metadata-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'openwiki'));
  await writeFile(join(root, 'code.js'), 'one\ntwo\nthree\n');
  return root;
}

function fields(content) {
  return parse(content.match(/^---\n([\s\S]*?)\n---/u)[1]);
}

test('update projects sources and verification while retaining authored content', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md',
    file = join(root, 'openwiki/a.md'),
    sidecarFile = join(root, 'openwiki/.claims/a.json');
  await writeFile(join(root, 'reference.txt'), 'Authored reference\n');
  await writeFile(
    file,
    `---
type: Guide
title: Original
custom:
  owner: team
sources:
  - id: custom
    resource: https://example.com
    note: preserve
  - id: reference
    resource: repo://reference.txt
    note: keep this source ID
  - id: openwiki-source-old
    resource: repo://old.js
verified:
  - by: human
    at: 2026-01-01T00:00:00Z
  - by: reviewer
  - by: openwiki/0.9.0
    at: 2026-01-01T00:00:00Z
---

# Body remains
`,
  );
  const result = await update(root, page, {
    claims: [
      { statement: 'A', evidence: [{ resource: 'repo://code.js#L1-L2' }] },
      {
        statement: 'B',
        evidence: [
          { resource: 'repo://code.js#L2-L3' },
          { resource: 'repo://reference.txt' },
        ],
      },
    ],
  });
  const content = await readFile(file, 'utf8'),
    metadata = fields(content);
  assert.deepEqual(metadata.custom, { owner: 'team' });
  assert.deepEqual(metadata.sources, [
    { id: 'custom', resource: 'https://example.com', note: 'preserve' },
    {
      id: 'reference',
      resource: 'repo://reference.txt',
      note: 'keep this source ID',
    },
    {
      id: `openwiki-source-${createHash('sha256').update('repo://code.js').digest('hex').slice(0, 24)}`,
      resource: 'repo://code.js',
    },
  ]);
  assert.deepEqual(metadata.verified, [
    { by: 'human', at: '2026-01-01T00:00:00Z' },
    { by: 'reviewer' },
    result.sidecar.verification,
  ]);
  assert.match(result.sidecar.verification.by, /^opensmallwiki\//u);
  assert.equal(
    await readFile(sidecarFile, 'utf8'),
    `${JSON.stringify(result.sidecar, null, 2)}\n`,
  );
  assert.ok(content.endsWith('\n# Body remains\n'));
  assert.equal(
    result.sidecar.pageVersion,
    `sha256:${createHash('sha256').update(content).digest('hex')}`,
  );
  assert.equal((await check(root, page)).status, 'ok');
  const removed = await update(root, page, {
    retractedClaimIds: result.sidecar.claims.map((claim) => claim.id),
  });
  const final = fields(await readFile(file, 'utf8'));
  assert.deepEqual(final.sources, [
    { id: 'custom', resource: 'https://example.com', note: 'preserve' },
    {
      id: 'reference',
      resource: 'repo://reference.txt',
      note: 'keep this source ID',
    },
  ]);
  assert.deepEqual(final.verified, [
    { by: 'human', at: '2026-01-01T00:00:00Z' },
    { by: 'reviewer' },
  ]);
  assert.equal(Object.hasOwn(removed.sidecar, 'verification'), false);
  assert.equal(
    await readFile(sidecarFile, 'utf8'),
    `${JSON.stringify(removed.sidecar, null, 2)}\n`,
  );
});

test('invalid YAML and unpreservable metadata abort before either file is written', async (t) => {
  const root = await fixture(t),
    file = join(root, 'openwiki/a.md'),
    page = '/openwiki/a.md';
  await writeFile(file, '# Valid\n');
  await update(root, page, {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://code.js' }] }],
  });
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    beforeSidecar = await readFile(sidecar);
  const cases = [
    ['---\ntype: [\n---\n# Body\n', 'Frontmatter must be a valid YAML mapping'],
    [
      '---\ntype: Guide\nsources: invalid\n---\n# Body\n',
      'Cannot safely preserve malformed sources frontmatter',
    ],
  ];
  await Promise.all(
    cases.map(([invalid, message]) =>
      t.test(message, async () => {
        await writeFile(file, invalid);
        await assert.rejects(update(root, page, {}), {
          message,
          code: 'error',
        });
        assert.equal(await readFile(file, 'utf8'), invalid);
        assert.deepEqual(await readFile(sidecar), beforeSidecar);
      }),
    ),
  );
});

test('update derives missing type and invalid title while preserving other metadata', async (t) => {
  const root = await fixture(t),
    file = join(root, 'openwiki/a.md'),
    page = '/openwiki/a.md';
  await writeFile(
    file,
    "---\ntitle: ''\ncustom: keep\n---\n# Useful heading\nBody\n",
  );
  await update(root, page, {});
  const content = await readFile(file, 'utf8');
  let metadata = fields(content);
  assert.equal(metadata.type, 'Reference');
  assert.equal(metadata.title, 'Useful heading');
  assert.equal(metadata.openwiki_generated, true);
  assert.equal(metadata.custom, 'keep');
  assert.ok(content.endsWith('# Useful heading\nBody\n'));
  await writeFile(
    file,
    `---
type: Guide
title: []
sources: [{id: openwiki-source-old, resource: 'repo://old.js'}]
verified: [{by: opensmallwiki/old}]
---
# Revised heading
`,
  );
  await update(root, page, {});
  metadata = fields(await readFile(file, 'utf8'));
  assert.equal(metadata.type, 'Guide');
  assert.equal(metadata.title, 'Revised heading');
  assert.equal(metadata.openwiki_generated, undefined);
  assert.equal(Object.hasOwn(metadata, 'sources'), false);
  assert.equal(Object.hasOwn(metadata, 'verified'), false);

  const name = '\u{10428}_guide.md';
  const namedFile = join(root, 'openwiki', name);
  await writeFile(namedFile, 'Body without a heading\n');
  await update(root, `/openwiki/${name}`, {});
  const derived = fields(await readFile(namedFile, 'utf8'));
  assert.equal(derived.title, '\u{10428} guide');
});

test('invalid recognized OKF metadata is not silently discarded', async (t) => {
  const root = await fixture(t),
    file = join(root, 'openwiki/a.md'),
    page = '/openwiki/a.md';
  await writeFile(file, '# Valid\n');
  await update(root, page, {});
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    beforeSidecar = await readFile(sidecar);
  const invalidFields = [
    "description: ''",
    'resource: 1',
    'timestamp: false',
    "tags: [valid, '']",
    'sources: null',
    'verified: null',
    "generated: {by: author, at: '2026-02-30T00:00:00Z'}",
    "verified: {by: human, at: '2026-01-01'}",
    "verified: [{by: human, at: '2026-01-01T00:00:00Z'}, {by: human, at: null}]",
    'status: unknown',
    'status: [draft]',
    'stale_after: 2026',
    "stale_after: '2026-01-01T00:00:00'",
    "stale_after: '1900-02-29T00:00:00Z'",
    "stale_after: '2026-04-31T00:00:00Z'",
    "stale_after: '2026-01-01T24:00:00Z'",
    "stale_after: '2026-01-01T23:60:00Z'",
    "stale_after: '2026-01-01T23:59:60Z'",
    "stale_after: '2026-01-01T23:59:59+24:00'",
    "stale_after: '2026-01-01T23:59:59-23:60'",
  ];
  await Promise.all(
    invalidFields.map((field) =>
      t.test(field, async () => {
        const content = `---\ntype: Guide\n${field}\ncustom: preserve\n---\n# Body\n`;
        await writeFile(file, content);
        await assert.rejects(update(root, page, {}), /frontmatter/u, field);
        assert.equal(await readFile(file, 'utf8'), content);
        assert.deepEqual(await readFile(sidecar), beforeSidecar);
      }),
    ),
  );
  const competingErrors =
    "---\nstatus: unknown\ntags: [valid, '']\ndescription: ''\n---\n# Body\n";
  await writeFile(file, competingErrors);
  await assert.rejects(update(root, page, {}), {
    message: 'Invalid description frontmatter; repair it before updating',
    code: 'error',
  });
  assert.equal(await readFile(file, 'utf8'), competingErrors);
  assert.deepEqual(await readFile(sidecar), beforeSidecar);

  const content =
    "---\ntype: Guide\ntags: [valid]\ngenerated: {by: author, at: '2024-02-29T00:00:00+07:00'}\nstatus: draft\nstale_after: '2000-02-29T23:59:59.123-23:59'\n---\n# Body\n";
  await writeFile(file, content);
  await update(root, page, {});
  const metadata = fields(await readFile(file, 'utf8'));
  assert.deepEqual(metadata.generated, {
    by: 'author',
    at: '2024-02-29T00:00:00+07:00',
  });
  assert.equal(metadata.stale_after, '2000-02-29T23:59:59.123-23:59');
});

test('a page write failure reports uncertainty without renaming the sidecar or retrying', async (t) => {
  const root = await fixture(t),
    file = join(root, 'openwiki/a.md'),
    page = '/openwiki/a.md';
  await writeFile(file, '# Body\n');
  const original = await update(root, page, {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://code.js' }] }],
  });
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    beforeSidecar = await readFile(sidecar);
  const calls = join(root, 'calls'),
    cli = resolve('dist/cli.js');
  const script = `
    import fs from "node:fs"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    const [cli, root, calls] = process.argv.slice(1)
    const write = fs.write
    let pageFd
    const truncate = fs.ftruncate
    fs.ftruncate = (fd, length, callback) => {
      pageFd = fd
      truncate(fd, length, callback)
    }
    fs.write = (fd, ...args) => {
      if (fd !== pageFd) {
        return write(fd, ...args)
      }
      fs.appendFileSync(calls, "write\\n")
      args.at(-1)(new Error("synthetic page write failure"))
    }
    fs.rename = (_source, _target, callback) => {
      fs.appendFileSync(calls, "rename\\n")
      callback(new Error("unexpected rename"))
    }
    syncBuiltinESMExports()
    process.argv = [process.execPath, cli, "update", "--json", "--root", root, "--page", "/openwiki/a.md"]
    await import(pathToFileURL(cli).href)
  `;
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, cli, root, calls],
    {
      input: JSON.stringify({
        claims: [
          {
            id: original.sidecar.claims[0].id,
            statement: 'Revised',
            evidence: [{ resource: 'repo://code.js' }],
          },
        ],
      }),
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 3, result.stderr);
  assert.match(JSON.parse(result.stderr).error, /inspect page and sidecar/u);
  assert.equal(await readFile(calls, 'utf8'), 'write\n');
  assert.equal(await readFile(file, 'utf8'), '');
  assert.deepEqual(await readFile(sidecar), beforeSidecar);
  assert.equal((await check(root, page)).issues[0].code, 'page_changed');
});

test('a sidecar rename failure after writing the page reports uncertainty without retry', async (t) => {
  const root = await fixture(t),
    file = join(root, 'openwiki/a.md'),
    page = '/openwiki/a.md';
  await writeFile(file, '# Body\n');
  const original = await update(root, page, {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://code.js' }] }],
  });
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    before = await readFile(sidecar);
  const calls = join(root, 'calls'),
    cli = resolve('dist/cli.js');
  const script = `
    import fs from "node:fs"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    const [cli, root, calls] = process.argv.slice(1)
    fs.rename = (_source, _target, callback) => {
      fs.appendFileSync(calls, "rename\\n")
      callback(new Error("synthetic sidecar rename failure"))
    }
    syncBuiltinESMExports()
    process.argv = [process.execPath, cli, "update", "--json", "--root", root, "--page", "/openwiki/a.md"]
    await import(pathToFileURL(cli).href)
  `;
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, cli, root, calls],
    {
      input: JSON.stringify({
        claims: [
          {
            id: original.sidecar.claims[0].id,
            statement: 'Revised',
            evidence: [{ resource: 'repo://code.js' }],
          },
        ],
      }),
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 3, result.stderr);
  assert.match(JSON.parse(result.stderr).error, /inspect page and sidecar/u);
  assert.equal(await readFile(calls, 'utf8'), 'rename\n');
  assert.deepEqual(await readFile(sidecar), before);
  assert.equal((await check(root, page)).issues[0].code, 'page_changed');
});
