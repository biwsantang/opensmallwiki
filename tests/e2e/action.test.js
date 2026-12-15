import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cp,
  link,
  lstat,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { update } from '../support/cli.js';
import { makeTestDirectory } from '../support/node-test-directory.js';
import { snapshot } from '../support/snapshot-tree.js';

test('Action runs from a standalone checkout without installed dependencies', async (t) => {
  const root = await makeTestDirectory({ prefix: 'action-standalone-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const action = join(root, 'action-checkout');
  const workspace = join(root, 'workspace');
  const output = join(root, 'output');
  const event = join(root, 'event.json');
  await mkdir(action);
  await cp(resolve('dist'), join(action, 'dist'), { recursive: true });
  await cp(resolve('package.json'), join(action, 'package.json'));
  await mkdir(join(workspace, 'openwiki'), { recursive: true });
  await writeFile(join(workspace, 'openwiki/a.md'), '# Page\n');
  await writeFile(join(workspace, 'source.js'), 'source\n');
  await writeFile(output, '');
  await writeFile(event, '{}');
  await update(workspace, '/openwiki/a.md', {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://source.js' }] }],
  });
  const env = {
    ...process.env,
    GITHUB_WORKSPACE: workspace,
    INPUT_ROOT: '.',
    INPUT_COMMENT: 'false',
    GITHUB_EVENT_PATH: event,
    GITHUB_OUTPUT: output,
  };
  delete env.NODE_PATH;
  const before = await snapshot(workspace);
  const result = spawnSync(process.execPath, [join(action, 'dist/action.js')], {
    env,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    status: 'ok',
    pagesChecked: 1,
    issues: [],
  });
  assert.equal(result.stderr, '');
  assert.deepEqual(await snapshot(workspace), before);

  await t.test(
    'malformed event JSON fails startup with comments disabled',
    async () => {
      await writeFile(event, '{"broken":');
      const previousOutput = await readFile(output, 'utf8');
      const invalid = spawnSync(
        process.execPath,
        ['--no-global-search-paths', join(action, 'dist/action.js')],
        { env, encoding: 'utf8' },
      );
      assert.ifError(invalid.error);
      assert.equal(invalid.status, 1);
      assert.equal(invalid.stdout, '');
      assert.match(invalid.stderr, /SyntaxError/u);
      assert.equal(await readFile(output, 'utf8'), previousOutput);
    },
  );

  // The CLI ships its YAML parser and can also update from the same checkout.
  const updateResult = spawnSync(
    process.execPath,
    [
      '--no-global-search-paths',
      join(action, 'dist/cli.js'),
      'update',
      '--root',
      workspace,
      '--page',
      '/openwiki/a.md',
      '--json',
    ],
    {
      env,
      encoding: 'utf8',
      input: JSON.stringify({
        claims: [
          { statement: 'B', evidence: [{ resource: 'repo://source.js' }] },
        ],
      }),
    },
  );
  assert.equal(updateResult.status, 0, updateResult.stderr);
  assert.equal(updateResult.stderr, '');
  assert.match(
    await readFile(join(workspace, 'openwiki/.claims/a.json'), 'utf8'),
    /"statement": "B"/u,
  );
});

test('read-only Action checks present pages, evidence and orphan sidecars', async (t) => {
  const root = await makeTestDirectory({ prefix: 'claims-action-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    output = join(root, 'output');
  await mkdir(join(workspace, 'openwiki'), { recursive: true });
  await mkdir(join(workspace, '.git'));
  await writeFile(join(workspace, '.git/config'), 'fixture metadata\n');
  await writeFile(join(workspace, 'openwiki/a.md'), '# Page\n');
  await writeFile(join(workspace, 'code.js'), 'code\n');
  await writeFile(output, '');
  const run = () =>
    spawnSync(process.execPath, [resolve('dist/action.js')], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: workspace,
        INPUT_ROOT: '.',
        GITHUB_OUTPUT: output,
      },
      encoding: 'utf8',
    });
  let before = await snapshot(workspace),
    result = run();
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).issues[0].code, 'sidecar_missing');
  assert.deepEqual(await snapshot(workspace), before);
  await update(workspace, '/openwiki/a.md', {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://code.js' }] }],
  });
  before = await snapshot(workspace);
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'ok');
  assert.deepEqual(await snapshot(workspace), before);
  await writeFile(join(workspace, 'code.js'), 'changed\n');
  assert.notDeepEqual(
    await snapshot(workspace),
    before,
    'Snapshot must notice changed evidence',
  );
  before = await snapshot(workspace);
  result = run();
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).issues[0].code, 'evidence_changed');
  assert.deepEqual(await snapshot(workspace), before);
  await writeFile(
    join(workspace, 'code.js'),
    '\ufefflead\r\nselected\r\ntail\r\n',
  );
  const rangePage = '/openwiki/range.md';
  await writeFile(join(workspace, rangePage.slice(1)), '# Range\n');
  const saved = JSON.parse(
    await readFile(join(workspace, 'openwiki/.claims/a.json'), 'utf8'),
  );
  await update(workspace, '/openwiki/a.md', {
    confirmedClaimIds: [saved.claims[0].id],
  });
  await update(workspace, rangePage, {
    claims: [
      {
        statement: 'Selected text',
        evidence: [{ resource: 'repo://code.js#L2' }],
      },
    ],
  });
  result = run();
  assert.equal(result.status, 0, result.stderr + result.stdout);

  await writeFile(
    join(workspace, 'code.js'),
    '\ufeffintro\r\nlead\r\nselected\r\ntail\r\n',
  );
  before = await snapshot(workspace);
  result = run();
  assert.deepEqual(
    JSON.parse(result.stdout).issues.map(({ page, code }) => ({ page, code })),
    [{ page: '/openwiki/a.md', code: 'evidence_changed' }],
  );
  assert.deepEqual(await snapshot(workspace), before);
  await writeFile(join(workspace, 'openwiki/.claims/orphan.json'), '{}');
  before = await snapshot(workspace);
  result = run();
  assert.ok(
    JSON.parse(result.stdout).issues.some(
      (issue) => issue.code === 'orphan_sidecar',
    ),
  );
  assert.deepEqual(await snapshot(workspace), before);
  assert.match(await readFile(output, 'utf8'), /status=ok/);
});

test('Action reports malformed sidecars alongside other page issues', async (t) => {
  const root = await makeTestDirectory({ prefix: 'claims-action-invalid-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    output = join(root, 'output');
  await mkdir(join(workspace, 'openwiki'), { recursive: true });
  await writeFile(join(workspace, 'openwiki/a.md'), '# A\n');
  await writeFile(join(workspace, 'openwiki/b.md'), '# B\n');
  await writeFile(join(workspace, 'code.js'), 'code\n');
  await writeFile(output, '');
  await update(workspace, '/openwiki/a.md', {
    claims: [{ statement: 'A', evidence: [{ resource: 'repo://code.js' }] }],
  });
  await update(workspace, '/openwiki/b.md', {
    claims: [{ statement: 'B', evidence: [{ resource: 'repo://code.js' }] }],
  });
  const broken = join(workspace, 'openwiki/.claims/a.json');
  await writeFile(broken, '{"schemaVersion":1,"schemaVersion":1}');
  await writeFile(join(workspace, 'openwiki/b.md'), '# Changed\n');
  const before = await readFile(broken);
  const result = spawnSync(process.execPath, [resolve('dist/action.js')], {
    env: {
      ...process.env,
      GITHUB_WORKSPACE: workspace,
      INPUT_ROOT: '.',
      GITHUB_OUTPUT: output,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'issues');
  assert.equal(report.pagesChecked, 2);
  assert.ok(
    report.issues.some(
      (issue) =>
        issue.page === '/openwiki/a.md' && issue.code === 'page_check_error',
    ),
  );
  assert.ok(
    report.issues.some(
      (issue) =>
        issue.page === '/openwiki/b.md' && issue.code === 'page_changed',
    ),
  );
  assert.deepEqual(await readFile(broken), before);
  assert.match(await readFile(output, 'utf8'), /^status=issues\n/);
});

test(
  'Action reports unsupported page and sidecar file types',
  {
    skip: process.platform === 'win32' && 'Named-pipe fixture requires mkfifo',
  },
  async (t) => {
    const root = await makeTestDirectory({ prefix: 'claims-action-special-' });
    t.after(() => rm(root, { recursive: true, force: true }));
    const workspace = join(root, 'workspace'),
      output = join(root, 'output');
    await mkdir(join(workspace, 'openwiki/.claims'), { recursive: true });
    await writeFile(output, '');
    const page = join(workspace, 'openwiki/page.md');
    const sidecar = join(workspace, 'openwiki/.claims/page.json');
    await Promise.all(
      [page, sidecar].map(async (path) => {
        const created = spawnSync('mkfifo', [path], { encoding: 'utf8' });
        assert.ifError(created.error);
        assert.equal(created.status, 0, created.stderr);
        assert.equal((await lstat(path)).isFIFO(), true);
      }),
    );
    const result = spawnSync(process.execPath, [resolve('dist/action.js')], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: workspace,
        INPUT_ROOT: '.',
        GITHUB_OUTPUT: output,
      },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'issues');
    assert.ok(
      report.issues.some(
        (issue) =>
          issue.code === 'unsupported_file_type' && issue.path === 'page.md',
      ),
    );
    assert.ok(
      report.issues.some(
        (issue) =>
          issue.code === 'unsupported_file_type' &&
          issue.path === '.claims/page.json',
      ),
    );
    assert.match(await readFile(output, 'utf8'), /^status=issues\n/);
    assert.equal((await lstat(page)).isFIFO(), true);
    assert.equal((await lstat(sidecar)).isFIFO(), true);
  },
);

test(
  'a named-pipe sidecar is rejected without blocking the Action or CLI',
  {
    skip: process.platform === 'win32' && 'Named-pipe fixture requires mkfifo',
  },
  async (t) => {
    const root = await makeTestDirectory({ prefix: 'claims-sidecar-pipe-' });
    t.after(() => rm(root, { recursive: true, force: true }));
    const workspace = join(root, 'workspace'),
      output = join(root, 'output');
    const page = join(workspace, 'openwiki/page.md'),
      sidecar = join(workspace, 'openwiki/.claims/page.json');
    await mkdir(join(workspace, 'openwiki/.claims'), { recursive: true });
    await writeFile(page, '# Page\n');
    await writeFile(output, '');
    const created = spawnSync('mkfifo', [sidecar], { encoding: 'utf8' });
    assert.ifError(created.error);
    assert.equal(created.status, 0, created.stderr);
    const action = spawnSync(process.execPath, [resolve('dist/action.js')], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: workspace,
        INPUT_ROOT: '.',
        GITHUB_OUTPUT: output,
      },
      encoding: 'utf8',
      timeout: 2000,
    });
    assert.ifError(action.error);
    assert.equal(action.status, 1, action.stderr);
    const report = JSON.parse(action.stdout);
    assert.equal(report.status, 'issues');
    assert.ok(report.issues.some((issue) => issue.code === 'page_check_error'));
    for (const command of ['show', 'check', 'update']) {
      const result = spawnSync(
        process.execPath,
        [
          resolve('dist/cli.js'),
          command,
          '--json',
          '--root',
          workspace,
          '--page',
          '/openwiki/page.md',
        ],
        {
          input: '{}',
          encoding: 'utf8',
          timeout: 2000,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.status, 1, `${command}: ${result.stderr}`);
      assert.match(result.stderr, /sidecar.*regular file/i);
    }
    assert.equal((await lstat(sidecar)).isFIFO(), true);
    assert.equal(await readFile(page, 'utf8'), '# Page\n');
    assert.match(await readFile(output, 'utf8'), /^status=issues\n/);
  },
);

test('Action refuses output inside checkout including symlink aliases', async (t) => {
  const root = await makeTestDirectory({ prefix: 'claims-output-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    output = join(workspace, 'output');
  await mkdir(workspace);
  await writeFile(output, 'original\n');
  await symlink(output, join(root, 'output-link'));
  await symlink(workspace, join(root, 'workspace-link'));
  const aliases = [
    ['direct path', output],
    ['output symlink', join(root, 'output-link')],
    ['workspace symlink', join(root, 'workspace-link', 'output')],
  ];
  await Promise.all(
    aliases.map(([name, path]) =>
      t.test(name, async () => {
        const result = spawnSync(
          process.execPath,
          [resolve('dist/action.js')],
          {
            env: {
              ...process.env,
              GITHUB_WORKSPACE: workspace,
              INPUT_ROOT: '.',
              GITHUB_OUTPUT: path,
            },
            encoding: 'utf8',
          },
        );
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /output.*outside.*workspace/i);
        assert.equal(await readFile(output, 'utf8'), 'original\n');
      }),
    ),
  );
});

test('Action refuses an outside output hard-linked to a checkout file', async (t) => {
  const root = await makeTestDirectory({ prefix: 'claims-output-hardlink-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    target = join(workspace, 'output'),
    alias = join(root, 'output');
  await mkdir(workspace);
  await writeFile(target, 'original\n');
  await link(target, alias);
  const result = spawnSync(process.execPath, [resolve('dist/action.js')], {
    env: {
      ...process.env,
      GITHUB_WORKSPACE: workspace,
      INPUT_ROOT: '.',
      GITHUB_OUTPUT: alias,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /output.*hard.link/i);
  assert.equal(await readFile(target, 'utf8'), 'original\n');
});

test('Action scopes empty results to visible factual pages and rejects an outside root', async (t) => {
  const root = await makeTestDirectory({ prefix: 'claims-scope-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    output = join(root, 'output');
  await mkdir(join(workspace, 'openwiki', '.hidden'), { recursive: true });
  await writeFile(join(workspace, 'openwiki', 'index.md'), '# Index\n');
  await writeFile(
    join(workspace, 'openwiki', '.hidden', 'unseen.md'),
    '# Unseen\n',
  );
  await writeFile(output, '');
  const run = (input) =>
    spawnSync(process.execPath, [resolve('dist/action.js')], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: workspace,
        INPUT_ROOT: input,
        GITHUB_OUTPUT: output,
      },
      encoding: 'utf8',
    });
  const empty = run('.');
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout), {
    status: 'empty',
    pagesChecked: 0,
    issues: [],
  });
  const outside = run('..');
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /root must be inside/i);
  assert.deepEqual((await readFile(output, 'utf8')).match(/^status=.*$/gm), [
    'status=empty',
    'status=error',
  ]);
  assert.equal(
    await readFile(join(workspace, 'openwiki', '.hidden', 'unseen.md'), 'utf8'),
    '# Unseen\n',
  );
});
