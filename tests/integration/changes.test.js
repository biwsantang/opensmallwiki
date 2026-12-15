import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { makeTestDirectory } from '../support/node-test-directory.js';

async function changes(root, baseline) {
  const result = spawnSync(
    process.execPath,
    [
      resolve('dist/cli.js'),
      'changes',
      '--since',
      baseline,
      '--root',
      root,
      '--json',
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    const stderr = result.stderr ?? '';
    throw new Error(stderr.length === 0 ? String(result.error) : stderr);
  }
  return JSON.parse(result.stdout);
}

test('change report separates committed, staged, unstaged and untracked changes', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-changes-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  await writeFile(join(root, 'tracked'), 'first\n');
  git('add', 'tracked');
  git('commit', '-m', 'initial');
  const baseline = git('rev-parse', 'HEAD');
  await writeFile(join(root, 'committed with spaces'), 'committed\n');
  git('add', 'committed with spaces');
  git('commit', '-m', 'next');
  await writeFile(join(root, 'tracked'), 'staged\n');
  git('add', 'tracked');
  await writeFile(join(root, 'tracked'), 'unstaged\n');
  await writeFile(join(root, 'new'), 'new\n');
  await writeFile(join(root, 'secret'), 'secret\n');
  await writeFile(join(root, '.openwikiignore'), 'secret\n');
  const result = await changes(root, baseline);
  assert.deepEqual(result.changes, [
    { scope: 'committed', status: 'A', path: 'committed with spaces' },
    { scope: 'staged', status: 'M', path: 'tracked' },
    { scope: 'unstaged', status: 'M', path: 'tracked' },
    { scope: 'untracked', status: '?', path: '.openwikiignore' },
    { scope: 'untracked', status: '?', path: 'new' },
  ]);
  await assert.rejects(changes(root, 'not-a-real-revision'));
});

test('change report handles renames, deletions and ignored rename endpoints', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-renames-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  await writeFile(join(root, 'before'), 'renamed content\n');
  await writeFile(join(root, 'delete-me'), 'deleted content\n');
  await writeFile(join(root, 'hide-old'), 'hidden origin content\n');
  await writeFile(join(root, 'visible-old'), 'hidden destination content\n');
  await writeFile(join(root, 'hide-both-old'), 'both hidden content\n');
  git('add', '.');
  git('commit', '-m', 'initial');
  const baseline = git('rev-parse', 'HEAD');
  await rename(join(root, 'before'), join(root, 'after'));
  await rename(join(root, 'hide-old'), join(root, 'visible'));
  await rename(join(root, 'visible-old'), join(root, 'hide-new'));
  await rename(join(root, 'hide-both-old'), join(root, 'hide-both-new'));
  await rm(join(root, 'delete-me'));
  await writeFile(
    join(root, '.openwikiignore'),
    'hide-old\nhide-new\nhide-both-old\nhide-both-new\n',
  );
  git('add', '-A');

  const result = await changes(root, baseline);
  const visibleRename = result.changes.find(
    (x) => x.scope === 'staged' && x.from === 'before',
  );
  assert.deepEqual(visibleRename, {
    scope: 'staged',
    status: 'R100',
    from: 'before',
    path: 'after',
  });
  assert.deepEqual(Object.keys(visibleRename), [
    'scope',
    'status',
    'from',
    'path',
  ]);
  assert.ok(
    result.changes.some(
      (x) => x.scope === 'staged' && x.status === 'D' && x.path === 'delete-me',
    ),
  );
  const hiddenOrigin = result.changes.find(
    (x) => x.scope === 'staged' && x.path === 'visible',
  );
  assert.ok(hiddenOrigin?.status.startsWith('R'));
  assert.equal(Object.hasOwn(hiddenOrigin, 'from'), false);
  const hiddenDestination = result.changes.find(
    (x) => x.scope === 'staged' && x.from === 'visible-old',
  );
  assert.ok(hiddenDestination?.status.startsWith('R'));
  assert.equal(Object.hasOwn(hiddenDestination, 'path'), false);
  assert.ok(
    !result.changes.some(
      (x) => x.from === 'hide-both-old' || x.path === 'hide-both-new',
    ),
  );
});

test('CLI reports shallow history and refuses a missing baseline', async (t) => {
  const parent = await makeTestDirectory({ prefix: 'smallwiki-shallow-' });
  t.after(() => rm(parent, { recursive: true, force: true }));
  const source = join(parent, 'source'),
    clone = join(parent, 'clone');
  execFileSync('git', ['init', source], { stdio: 'pipe' });
  const git = (...args) =>
    execFileSync('git', args, { cwd: source, stdio: 'pipe' }).toString().trim();
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  await writeFile(join(source, 'page'), 'first\n');
  git('add', '.');
  git('commit', '-m', 'initial');
  const missing = git('rev-parse', 'HEAD');
  await writeFile(join(source, 'page'), 'second\n');
  git('commit', '-am', 'second');
  execFileSync(
    'git',
    ['clone', '--depth', '1', pathToFileURL(source).href, clone],
    { stdio: 'pipe' },
  );
  const cli = resolve('dist/cli.js');
  const invoke = (revision) =>
    spawnSync(
      process.execPath,
      [cli, 'changes', '--since', revision, '--root', clone, '--json'],
      {
        encoding: 'utf8',
      },
    );
  const result = invoke('HEAD');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).shallow, true);
  const unavailable = invoke(missing);
  assert.equal(unavailable.status, 1);
  assert.match(
    JSON.parse(unavailable.stderr).error,
    /Git exited with status 128:/u,
  );
});

test('CLI preserves host errors from Git and ignore loading', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-git-errors-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const args = [
    resolve('dist/cli.js'),
    'changes',
    '--since',
    'HEAD',
    '--root',
    root,
    '--json',
  ];
  const missingGit = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, PATH: root },
  });
  assert.equal(missingGit.status, 1);
  assert.equal(missingGit.stdout, '');
  const gitError = JSON.parse(missingGit.stderr);
  assert.equal(gitError.code, 'ENOENT');
  assert.match(gitError.error, /spawn git ENOENT/u);

  execFileSync('git', ['init', root], { stdio: 'pipe' });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'initial',
    ],
    { cwd: root, stdio: 'pipe' },
  );
  await mkdir(join(root, '.openwikiignore'));
  const invalidIgnore = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(invalidIgnore.status, 1);
  assert.equal(invalidIgnore.stdout, '');
  const ignoreError = JSON.parse(invalidIgnore.stderr);
  assert.equal(ignoreError.code, 'EISDIR');
  assert.match(ignoreError.error, /EISDIR/u);
});

test('CLI bounds Git output streams independently and validates stdout as UTF-8', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-git-output-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'git'),
    `#!${process.execPath}
const stream = process.env.TEST_GIT_STREAM
if (
  process.env.GIT_OPTIONAL_LOCKS !== "0" ||
  process.env.GIT_TERMINAL_PROMPT !== "0" ||
  process.argv[2] !== "--no-optional-locks"
) {
  process.exit(65)
}
if (stream === "invalid-utf8") {
  process.stdout.write(Buffer.from([0xff]))
} else {
  process[stream].write(Buffer.alloc(16 * 1024 * 1024 + 1, 65))
}
`,
    { mode: 0o755 },
  );
  for (const [stream, error] of [
    ['stdout', 'Git stdout exceeded the output limit'],
    ['stderr', 'Git stderr exceeded the output limit'],
    ['invalid-utf8', /encoded data was not valid for encoding utf-8/iu],
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        resolve('dist/cli.js'),
        'changes',
        '--since',
        'HEAD',
        '--root',
        root,
        '--json',
      ],
      {
        encoding: 'utf8',
        timeout: 10_000,
        env: {
          ...process.env,
          PATH: root,
          GIT_OPTIONAL_LOCKS: '1',
          GIT_TERMINAL_PROMPT: '1',
          TEST_GIT_STREAM: stream,
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(JSON.parse(result.stderr).error, new RegExp(error, 'iu'));
  }
});
