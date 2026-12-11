import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { makeTestDirectory } from '../support/node-test-directory.js';

test('CLI preserves package version output for JSON values', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-version-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(resolve('dist'), join(root, 'dist'), { recursive: true });
  const cases = [
    { manifest: { type: 'module', version: '1.2.3' }, expected: '1.2.3' },
    { manifest: { type: 'module', version: 42 }, expected: '42' },
    { manifest: { type: 'module', version: null }, expected: 'null' },
    {
      manifest: { type: 'module', version: ['a', 'b'] },
      expected: "[ 'a', 'b' ]",
    },
    {
      manifest: { type: 'module', version: { major: 1 } },
      expected: '{ major: 1 }',
    },
    { manifest: { type: 'module' }, expected: 'undefined' },
  ];
  // The default sequential subtests share this copied distribution and manifest.
  await Promise.all(
    cases.map(({ manifest, expected }) =>
      t.test(expected, async () => {
        await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
        const result = spawnSync(
          process.execPath,
          [join(root, 'dist/cli.js'), '--version'],
          {
            encoding: 'utf8',
          },
        );
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, `${expected}\n`);
        assert.equal(result.stderr, '');
      }),
    ),
  );
});

test('CLI text and JSON interface, initialization and materialized checks', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-interface-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = resolve('dist/cli.js');
  const run = (args, input) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      input,
      encoding: 'utf8',
    });
  assert.match(run(['--help']).stdout, /init \[path\]/u);
  assert.match(run(['show', '--help']).stdout, /--page/u);
  assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+/u);
  // Baseline output from the previous executable, captured before removing it.
  const baseline = [
    {
      args: ['--help'],
      status: 0,
      stdout: `Usage: opensmallwiki <command> [options]

Commands:
  init [path]     Create a minimal Wiki without overwriting files
  list            List materialized Wiki pages and Claims counts
  show            Show Claims for a page
  update          Apply JSON Claim decisions from stdin
  check           Check one page or all materialized pages
  changes         Report working-tree changes from a Git baseline

Options:
  --root DIR      Repository root (default: current directory)
  --page PAGE     Page path, e.g. /openwiki/guide.md
  --all           Check all materialized pages
  --since REV     Git baseline for changes
  --json          Output JSON instead of text
  --help          Show help
  --version       Show version
`,
      stderr: '',
    },
    { args: ['--version'], status: 0, stdout: '0.1.0\n', stderr: '' },
    {
      args: ['show', '--json'],
      status: 1,
      stdout: '',
      stderr: '{"error":"Missing --page","code":"error"}\n',
    },
  ];
  for (const { args, status, stdout, stderr } of baseline) {
    const current = run(args);
    assert.equal(current.status, status);
    assert.equal(current.stdout, stdout);
    assert.equal(current.stderr, stderr);
  }
  assert.match(run(['init']).stdout, /Created openwiki\/index.md/u);
  await assert.rejects(readFile(join(root, 'CLAUDE.md')), { code: 'ENOENT' });
  await writeFile(join(root, 'openwiki/index.md'), 'keep');
  assert.deepEqual(JSON.parse(run(['init', '--json']).stdout).created, []);
  assert.equal(await readFile(join(root, 'openwiki/index.md'), 'utf8'), 'keep');
  await writeFile(join(root, 'openwiki/a.md'), '# A\n');
  await mkdir(join(root, 'openwiki/architecture'));
  await writeFile(
    join(root, 'openwiki/architecture/index.md'),
    '# Architecture\n',
  );
  await writeFile(join(root, 'source'), 'source\n');
  let result = run(['list', '--json']);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout).pages, [
    { page: '/openwiki/a.md', sidecar: 'missing', claims: null },
  ]);
  assert.match(run(['list']).stdout, /missing/u);
  assert.equal(run(['check', '--all']).status, 2);
  assert.equal(
    run(['show', '--page', '/openwiki/architecture/index.md']).status,
    1,
  );
  assert.equal(run(['check', '--all', '--page', '/openwiki/a.md']).status, 1);
  const duplicateInput = '{"claims":[],"claims":[]}';
  const invalidUpdate = run(
    ['update', '--page', '/openwiki/a.md'],
    duplicateInput,
  );
  assert.equal(invalidUpdate.status, 1);
  assert.equal(invalidUpdate.stdout, '');
  assert.equal(invalidUpdate.stderr, 'Error: Duplicate JSON property\n');
  const invalidJsonUpdate = run(
    ['update', '--page', '/openwiki/a.md', '--json'],
    duplicateInput,
  );
  assert.equal(invalidJsonUpdate.status, 1);
  assert.equal(invalidJsonUpdate.stdout, '');
  assert.deepEqual(JSON.parse(invalidJsonUpdate.stderr), {
    error: 'Duplicate JSON property',
    code: 'error',
  });
  const input = JSON.stringify({
    claims: [
      { statement: 'A claim %s', evidence: [{ resource: 'repo://source' }] },
    ],
  });
  result = run(['update', '--page', '/openwiki/a.md'], input);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /added: 1 \([0-9a-f-]+\)/u);
  assert.match(run(['show', '--page', '/openwiki/a.md']).stdout, /A claim/u);
  assert.match(run(['show', '--page', '/openwiki/a.md']).stdout, /A claim %s/u);
  assert.equal(
    JSON.parse(run(['show', '--page', '/openwiki/a.md', '--json']).stdout)
      .sidecar.claims.length,
    1,
  );
  assert.equal(
    JSON.parse(run(['check', '--all', '--json']).stdout).status,
    'ok',
  );
  await writeFile(join(root, 'openwiki/.claims/a.json'), 'bad json');
  result = run(['list', '--json']);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).pages[0].sidecar, 'invalid');
  assert.equal(
    JSON.parse(run(['show', '--json', '--page', '/openwiki/a.md']).stderr).code,
    'invalid',
  );
  assert.match(run(['show', '--page', '/openwiki/a.md']).stderr, /^Error:/u);
});

test('CLI argument errors keep text and JSON streams and exit codes', () => {
  const cli = resolve('dist/cli.js');
  const cases = [
    { args: ['show'], message: 'Missing --page' },
    {
      args: ['check', '--all', '--page', '/openwiki/a.md'],
      message: 'Specify exactly one of --page or --all',
    },
    {
      args: ['changes', '--since', '--json'],
      message: 'Expected a value for --since',
      json: true,
    },
    {
      args: ['list', '--json', '--json'],
      message: 'Duplicate option --json',
      json: true,
    },
    { args: ['init', '--all'], message: 'Usage: init [path] [--json]' },
  ];
  for (const { args, message, json } of cases) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    if (json) {
      assert.deepEqual(JSON.parse(result.stderr), {
        error: message,
        code: 'error',
      });
    } else {
      assert.equal(result.stderr, `Error: ${message}\n`);
    }
  }
});

test('init refuses symlink wiki and preserves preexisting files', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-init-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'target'));
  await symlink(join(root, 'target'), join(root, 'openwiki'));
  const result = spawnSync(process.execPath, [resolve('dist/cli.js'), 'init'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /symlink/u);
});

test('init manages instruction blocks without changing other content', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-instructions-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = () =>
    spawnSync(process.execPath, [resolve('dist/cli.js'), 'init', '--json'], {
      cwd: root,
      encoding: 'utf8',
    });
  await writeFile(join(root, 'AGENTS.md'), 'Custom agent rules\n');
  await writeFile(join(root, 'CLAUDE.md'), 'Custom Claude rules\n');
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).updated, [
    'AGENTS.md',
    'CLAUDE.md',
  ]);
  const agents = await readFile(join(root, 'AGENTS.md'), 'utf8');
  const claude = await readFile(join(root, 'CLAUDE.md'), 'utf8');
  assert.match(agents, /^Custom agent rules\n<!-- OPENWIKI:START -->/u);
  assert.match(
    claude,
    /^Custom Claude rules\n<!-- OPENWIKI:START -->\n@AGENTS.md/u,
  );
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).updated, []);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), agents);
  assert.equal(await readFile(join(root, 'CLAUDE.md'), 'utf8'), claude);
  await writeFile(
    join(root, 'AGENTS.md'),
    'before\n<!-- OPENSMALLWIKI:START -->\nold\n<!-- OPENSMALLWIKI:END -->\nafter\n',
  );
  assert.equal(run().status, 0);
  const refreshed = await readFile(join(root, 'AGENTS.md'), 'utf8');
  assert.match(refreshed, /^before\n<!-- OPENWIKI:START -->/u);
  assert.match(refreshed, /<!-- OPENWIKI:END -->\nafter\n$/u);
  assert.doesNotMatch(refreshed, /\nold\n/u);
});

test('init rejects malformed markers and instruction symlinks before writes', async (t) => {
  const root = await makeTestDirectory({
    prefix: 'smallwiki-bad-instructions-',
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = () =>
    spawnSync(process.execPath, [resolve('dist/cli.js'), 'init'], {
      cwd: root,
      encoding: 'utf8',
    });
  const original = 'custom\n<!-- OPENSMALLWIKI:START -->\n';
  await writeFile(join(root, 'AGENTS.md'), original);
  let result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /malformed/u);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), original);
  await assert.rejects(readFile(join(root, 'openwiki/index.md')), {
    code: 'ENOENT',
  });
  const duplicate =
    '<!-- OPENSMALLWIKI:START --><!-- OPENSMALLWIKI:END --><!-- OPENSMALLWIKI:START --><!-- OPENSMALLWIKI:END -->';
  await writeFile(join(root, 'AGENTS.md'), duplicate);
  result = run();
  assert.equal(result.status, 1);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), duplicate);
  const conflict =
    '<!-- OPENWIKI:START --><!-- OPENWIKI:END -->\n<!-- OPENSMALLWIKI:START --><!-- OPENSMALLWIKI:END -->';
  await writeFile(join(root, 'AGENTS.md'), conflict);
  result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /conflicting/u);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), conflict);
  await writeFile(join(root, 'AGENTS.md'), 'safe\n');
  await symlink(join(root, 'AGENTS.md'), join(root, 'CLAUDE.md'));
  result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /regular file/u);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), 'safe\n');
});
