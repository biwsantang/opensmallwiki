import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { check, show, update } from '../support/cli.js';
import { makeTestDirectory } from '../support/node-test-directory.js';

const version = (bytes) =>
  `repo-file-v1:sha256:${createHash('sha256').update(bytes).digest('hex')}`;

async function fixture(t) {
  const root = await makeTestDirectory({ prefix: 'simple-claims-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'openwiki'), { recursive: true });
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'openwiki/a.md'), '# A\n');
  await writeFile(join(root, 'src/a.js'), 'one\n');
  await writeFile(join(root, 'src/b.js'), 'two\n');
  return root;
}

test('sparse decisions preserve unspecified Claims and authored Markdown body', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const input = {
    claims: [
      { statement: 'First', evidence: [{ resource: 'repo://src/a.js' }] },
      { statement: 'Second', evidence: [{ resource: 'repo://src/b.js' }] },
    ],
  };
  const initial = await update(root, page, input);
  const firstId = initial.sidecar.claims[0].id;
  const originalSecond = initial.sidecar.claims[1];
  assert.equal((await check(root, page)).status, 'ok');
  await writeFile(join(root, 'openwiki/a.md'), '# Edited by OpenCode\n');
  assert.deepEqual(
    (await check(root, page)).issues.map((issue) => issue.code),
    ['page_changed'],
  );
  const next = await update(root, page, {
    claims: [
      {
        id: firstId,
        statement: 'Revised',
        evidence: [{ resource: 'repo://src/a.js' }],
      },
    ],
  });
  assert.deepEqual(next.sidecar.claims[1], originalSecond);
  assert.equal(next.sidecar.claims[0].id, firstId);
  assert.ok(
    (await readFile(join(root, 'openwiki/a.md'), 'utf8')).endsWith(
      '# Edited by OpenCode\n',
    ),
  );
  assert.equal((await check(root, page)).status, 'ok');
  await writeFile(join(root, 'src/b.js'), 'changed\n');
  assert.deepEqual(
    (await check(root, page)).issues.map((issue) => issue.code),
    ['evidence_changed'],
  );
  await writeFile(join(root, 'openwiki/a.md'), '# Edited again\n');
  assert.deepEqual(
    (await check(root, page)).issues.map((issue) => issue.code),
    ['page_changed', 'evidence_changed'],
  );
  const before = await readFile(join(root, 'openwiki/.claims/a.json'));
  await assert.rejects(
    update(root, page, { retractedClaimIds: [firstId] }),
    /evidence_changed/,
  );
  assert.deepEqual(
    await readFile(join(root, 'openwiki/.claims/a.json')),
    before,
  );
  await update(root, page, {
    retractedClaimIds: [firstId],
    confirmedClaimIds: [originalSecond.id],
  });
  assert.deepEqual(
    (await show(root, page)).sidecar.claims.map((claim) => claim.id),
    [originalSecond.id],
  );
  assert.equal((await check(root, page)).status, 'ok');
});

test('unsupported existing evidence is preserved and reported, not silently accepted', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const created = await update(root, page, {
    claims: [
      { statement: 'Existing', evidence: [{ resource: 'repo://src/a.js' }] },
    ],
  });
  const path = join(root, 'openwiki/.claims/a.json');
  const existing = {
    ...created.sidecar.claims[0],
    evidence: [
      { resource: 'repo://src/a.js#L1-L2', version: 'another-evidence-format' },
    ],
  };
  await writeFile(
    path,
    JSON.stringify({
      ...created.sidecar,
      claims: [existing],
      verification: { by: 'earlier-tool', at: '2026-01-01T00:00:00Z' },
    }),
  );
  assert.equal(
    (await check(root, page)).issues[0].code,
    'evidence_version_unsupported',
  );
  const before = await readFile(path);
  await assert.rejects(
    update(root, page, { confirmedClaimIds: [existing.id] }),
    /Unsupported evidence/,
  );
  assert.deepEqual(await readFile(path), before);
  const unsupportedResource = {
    ...existing,
    evidence: [
      {
        resource: 'repo://src/a.js#L1-L2',
        version: created.sidecar.claims[0].evidence[0].version,
      },
    ],
  };
  await writeFile(
    path,
    JSON.stringify({ ...created.sidecar, claims: [unsupportedResource] }),
  );
  const beforeUnsupportedResource = await readFile(path);
  await assert.rejects(
    update(root, page, { confirmedClaimIds: [existing.id] }),
    /Unsupported evidence/,
  );
  assert.deepEqual(await readFile(path), beforeUnsupportedResource);
  await writeFile(path, before);
  await assert.rejects(
    update(root, page, {
      claims: [
        { statement: 'New', evidence: [{ resource: 'repo://src/b.js' }] },
      ],
    }),
    /evidence_version_unsupported/,
  );
  assert.deepEqual(await readFile(path), before);
  const checked = await check(root, page);
  assert.equal(checked.status, 'issues');
  assert.deepEqual(
    checked.issues.map((issue) => issue.code),
    ['evidence_version_unsupported'],
  );
});

test('confirmation refreshes evidence while preserving the Claim and unspecified Claims', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const initial = await update(root, page, {
    claims: [
      {
        statement: 'First',
        evidence: [
          { resource: 'repo://src/a.js' },
          { resource: 'repo://src/b.js' },
        ],
      },
      { statement: 'Second', evidence: [{ resource: 'repo://src/a.js' }] },
    ],
  });
  const [first, second] = initial.sidecar.claims;
  await writeFile(join(root, 'src/a.js'), 'updated\n');
  assert.equal((await check(root, page)).issues.length, 2);
  const cli = resolve('dist/cli.js');
  const result = spawnSync(
    process.execPath,
    [cli, 'update', '--json', '--root', root, '--page', page],
    {
      input: JSON.stringify({ confirmedClaimIds: [first.id] }),
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stderr).error, /evidence_changed/);
  const refreshed = spawnSync(
    process.execPath,
    [cli, 'update', '--json', '--root', root, '--page', page],
    {
      input: JSON.stringify({ confirmedClaimIds: [first.id, second.id] }),
      encoding: 'utf8',
    },
  );
  assert.equal(refreshed.status, 0, refreshed.stderr);
  const [confirmed, other] = JSON.parse(refreshed.stdout).sidecar.claims;
  assert.equal(confirmed.id, first.id);
  assert.equal(confirmed.statement, first.statement);
  assert.equal(confirmed.evidence[0].resource, first.evidence[0].resource);
  assert.notEqual(confirmed.evidence[0].version, first.evidence[0].version);
  assert.deepEqual(confirmed.evidence[1], first.evidence[1]);
  assert.equal(other.id, second.id);
  assert.equal(other.statement, second.statement);
  assert.notEqual(other.evidence[0].version, second.evidence[0].version);
  assert.equal((await check(root, page)).status, 'ok');
  await rm(join(root, 'src/b.js'));
  const path = join(root, 'openwiki/.claims/a.json'),
    before = await readFile(path);
  await assert.rejects(update(root, page, { confirmedClaimIds: [first.id] }));
  assert.deepEqual(await readFile(path), before);
});

test('invalid decisions and unsafe evidence do not change the sidecar', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const id = (
    await update(root, page, {
      claims: [{ statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] }],
    })
  ).sidecar.claims[0].id;
  const path = join(root, 'openwiki/.claims/a.json'),
    before = await readFile(path);
  const cases = [
    ['missing retracted claim', { retractedClaimIds: ['missing'] }],
    [
      'resource outside the repository',
      {
        claims: [
          { id, statement: 'A', evidence: [{ resource: 'repo://../outside' }] },
        ],
      },
    ],
    [
      'unknown claim ID',
      {
        claims: [
          {
            id: 'unknown',
            statement: 'Again',
            evidence: [{ resource: 'repo://src/a.js' }],
          },
        ],
      },
    ],
    [
      'retracted claim also replaced',
      {
        retractedClaimIds: [id],
        claims: [
          { id, statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] },
        ],
      },
    ],
    ['missing confirmed claim', { confirmedClaimIds: ['missing'] }],
    ['duplicate confirmed claim', { confirmedClaimIds: [id, id] }],
    [
      'confirmed claim also retracted',
      { confirmedClaimIds: [id], retractedClaimIds: [id] },
    ],
    [
      'confirmed claim also replaced',
      {
        confirmedClaimIds: [id],
        claims: [
          { id, statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] },
        ],
      },
    ],
    ['non-array confirmed claim IDs', { confirmedClaimIds: 'invalid' }],
    [
      'bare evidence string',
      { claims: [{ id, statement: 'A', evidence: ['repo://src/a.js'] }] },
    ],
    ['unrecognized decision key', { add: [] }],
  ];
  await Promise.all(
    cases.map(([name, decisions]) =>
      t.test(name, async () => {
        await assert.rejects(update(root, page, decisions));
        assert.deepEqual(await readFile(path), before);
      }),
    ),
  );
  await symlink('a.js', join(root, 'src/link.js'));
  await assert.rejects(
    update(root, page, {
      claims: [
        { statement: 'Link', evidence: [{ resource: 'repo://src/link.js' }] },
      ],
    }),
    /Symlink/,
  );
  assert.deepEqual(await readFile(path), before);
  await assert.rejects(show(root, '/openwiki/../outside.md'));
});

test('unresolved untouched evidence blocks update before any write', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const created = await update(root, page, {
    claims: [
      { statement: 'First', evidence: [{ resource: 'repo://src/a.js' }] },
      { statement: 'Second', evidence: [{ resource: 'repo://src/b.js' }] },
    ],
  });
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    markdown = join(root, 'openwiki/a.md');
  const beforeSidecar = await readFile(sidecar),
    beforeMarkdown = await readFile(markdown);
  await rm(join(root, 'src/b.js'));
  await assert.rejects(
    update(root, page, {
      claims: [
        {
          id: created.sidecar.claims[0].id,
          statement: 'Revised',
          evidence: [{ resource: 'repo://src/a.js' }],
        },
      ],
    }),
    /evidence_unresolved/,
  );
  assert.deepEqual(await readFile(sidecar), beforeSidecar);
  assert.deepEqual(await readFile(markdown), beforeMarkdown);
  await update(root, page, {
    retractedClaimIds: [created.sidecar.claims[1].id],
  });
  assert.equal((await check(root, page)).status, 'ok');
});

test('whole-file evidence supports dotfiles but not Git metadata or traversal', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  await mkdir(join(root, '.github', 'workflows'), { recursive: true });
  await mkdir(join(root, '.git'), { recursive: true });
  await writeFile(join(root, '.github', 'workflows', 'ci.yml'), 'name: CI\n');
  await writeFile(join(root, '.git', 'config'), 'private\n');
  await update(root, page, {
    claims: [
      {
        statement: 'CI exists',
        evidence: [{ resource: 'repo://.github/workflows/ci.yml' }],
      },
    ],
  });
  assert.equal((await check(root, page)).status, 'ok');
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    before = await readFile(sidecar);
  const invalidResources = [
    'repo://.git/config',
    'repo://.GIT/config',
    'repo://src/.git/config',
    'repo://.github/../.git/config',
    'repo://src/./a.js',
    'repo://src//a.js',
    String.raw`repo://src\a.js`,
    'repo://openwiki/a.md',
    'repo://OPENWIKI/a.md',
  ];
  await Promise.all(
    invalidResources.map((resource) =>
      t.test(resource, async () => {
        await assert.rejects(
          update(root, page, {
            claims: [{ statement: 'Invalid', evidence: [{ resource }] }],
          }),
        );
        assert.deepEqual(await readFile(sidecar), before);
      }),
    ),
  );
  await writeFile(
    join(root, '.github', 'workflows', 'ci.yml'),
    'name: Changed\n',
  );
  assert.deepEqual(
    (await check(root, page)).issues.map((issue) => issue.code),
    ['evidence_changed'],
  );
});

test('whole-file evidence hashes UTF-8 decoded text like OpenWiki', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const file = join(root, 'src/a.js');
  const valid = Buffer.from('ภาษาไทย\n', 'utf8');
  await writeFile(file, valid);
  let result = await update(root, page, {
    claims: [
      { statement: 'Source', evidence: [{ resource: 'repo://src/a.js' }] },
    ],
  });
  const id = result.sidecar.claims[0].id;
  assert.equal(result.sidecar.claims[0].evidence[0].version, version(valid));
  assert.equal(version(valid), version(valid.toString('utf8')));
  const invalid = Buffer.from([0x61, 0xff]);
  await writeFile(file, invalid);
  result = await update(root, page, {
    claims: [
      { id, statement: 'Source', evidence: [{ resource: 'repo://src/a.js' }] },
    ],
  });
  assert.equal(
    result.sidecar.claims[0].evidence[0].version,
    version(invalid.toString('utf8')),
  );
  assert.notEqual(version(invalid), version(invalid.toString('utf8')));
  await writeFile(file, Buffer.from([0x61, 0xfe]));
  assert.equal((await check(root, page)).status, 'ok'); // Both decode to the same replacement character.
  await writeFile(file, 'different\n');
  assert.deepEqual(
    (await check(root, page)).issues.map((issue) => issue.code),
    ['evidence_changed'],
  );
});

test('CLI end-to-end reports missing and changed evidence without changing page body', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md',
    cli = resolve('dist/cli.js');
  const run = (action, input) =>
    spawnSync(
      process.execPath,
      [cli, action, '--json', '--root', root, '--page', page],
      { input, encoding: 'utf8' },
    );
  assert.equal(run('check').status, 2);
  const added = run(
    'update',
    JSON.stringify({
      claims: [{ statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] }],
    }),
  );
  assert.equal(added.status, 0, added.stderr);
  assert.ok(JSON.parse(added.stdout).sidecar.claims[0].id);
  assert.equal(run('check').status, 0);
  await rm(join(root, 'src/a.js'));
  const missing = run('check');
  assert.equal(missing.status, 2);
  assert.equal(
    JSON.parse(missing.stdout).issues[0].code,
    'evidence_unresolved',
  );
  assert.ok(
    (await readFile(join(root, 'openwiki/a.md'), 'utf8')).endsWith('# A\n'),
  );
});

test('ambiguous decisions and sidecars are rejected', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md',
    cli = resolve('dist/cli.js');
  const result = spawnSync(
    process.execPath,
    [cli, 'update', '--json', '--root', root, '--page', page],
    { input: String.raw`{"claims":[],"\u0063laims":[]}`, encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.equal((await show(root, page)).sidecar, null);
  await update(root, page, {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] }],
  });
  const path = join(root, 'openwiki/.claims/a.json');
  const before = await readFile(path, 'utf8');
  const ambiguous = before.replace(
    '"schemaVersion": 1,',
    '"schemaVersion": 1, "schemaVersion": 1,',
  );
  await writeFile(path, ambiguous);
  await assert.rejects(check(root, page), /Duplicate JSON property/);
  await assert.rejects(update(root, page, {}), /Duplicate JSON property/);
  assert.equal(await readFile(path, 'utf8'), ambiguous);
  const invalidUtf8 = Buffer.from([0xff]);
  await writeFile(path, invalidUtf8);
  await assert.rejects(
    check(root, page),
    /Cannot read sidecar: .*encoded data/u,
  );
  await assert.rejects(
    update(root, page, {}),
    /Cannot read sidecar: .*encoded data/u,
  );
  assert.deepEqual(await readFile(path), invalidUtf8);
});

test('temporary filename collision preserves the existing file and sidecar', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  await update(root, page, {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] }],
  });
  const sidecar = join(root, 'openwiki/.claims/a.json');
  const temporary = join(
    root,
    'openwiki/.claims/.a.json.00000000-0000-4000-8000-000000000000.tmp',
  );
  const before = await readFile(sidecar);
  await writeFile(temporary, 'existing file\n', { flag: 'wx' });
  const script = `
    import { pathToFileURL } from "node:url"
    globalThis.crypto.getRandomValues = (bytes) => bytes.fill(0)
    const [cli, root] = process.argv.slice(1)
    process.argv = [process.execPath, cli, "update", "--json", "--root", root, "--page", "/openwiki/a.md"]
    await import(pathToFileURL(cli).href)
  `;
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, resolve('dist/cli.js'), root],
    { input: '{}', encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stderr).code, 'EEXIST');
  assert.match(JSON.parse(result.stderr).error, /EEXIST/u);
  assert.ok(JSON.parse(result.stderr).error.includes(temporary));
  assert.deepEqual(await readFile(sidecar), before);
  assert.equal(await readFile(temporary, 'utf8'), 'existing file\n');
});

test('uncertain sidecar save is reported once without retrying', async (t) => {
  const root = await fixture(t),
    page = '/openwiki/a.md';
  const id = (
    await update(root, page, {
      claims: [{ statement: 'A', evidence: [{ resource: 'repo://src/a.js' }] }],
    })
  ).sidecar.claims[0].id;
  const sidecar = join(root, 'openwiki/.claims/a.json'),
    calls = join(root, 'rename-calls');
  const before = await readFile(sidecar);
  const cli = resolve('dist/cli.js');
  const script = `
    import fs from "node:fs"
    import { syncBuiltinESMExports } from "node:module"
    import { pathToFileURL } from "node:url"
    const [cli, root, calls] = process.argv.slice(1)
    fs.rename = (_source, _target, callback) => {
      fs.appendFileSync(calls, "rename\\n")
      callback(new Error("synthetic rename failure"))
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
            id,
            statement: 'Revised',
            evidence: [{ resource: 'repo://src/a.js' }],
          },
        ],
      }),
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 3, result.stderr);
  assert.deepEqual(JSON.parse(result.stderr), {
    code: 'uncertain',
    error:
      'Save outcome uncertain; inspect page and sidecar before retrying: synthetic rename failure',
  });
  assert.equal(await readFile(calls, 'utf8'), 'rename\n');
  assert.deepEqual(await readFile(sidecar), before);
  assert.equal((await show(root, page)).sidecar.claims[0].statement, 'A');
  // This injected failure occurred before replacement. Other real failures can
  // have different effects, so callers must still inspect the actual sidecar.
});
