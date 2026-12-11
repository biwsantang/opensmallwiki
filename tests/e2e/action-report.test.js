import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { makeTestDirectory } from '../support/node-test-directory.js';
test('fail-on controls findings, not execution errors', async (t) => {
  const root = await makeTestDirectory({ prefix: 'action-policy-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace'),
    output = join(root, 'output'),
    summary = join(root, 'summary');
  await mkdir(join(workspace, 'openwiki'), { recursive: true });
  await writeFile(join(workspace, 'openwiki/a.md'), '# A\n');
  await writeFile(output, '');
  await writeFile(summary, '');
  const run = (fail, rootInput = '.') =>
    spawnSync(process.execPath, [resolve('dist/action.js')], {
      env: {
        ...process.env,
        GITHUB_WORKSPACE: workspace,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        INPUT_ROOT: rootInput,
        INPUT_FAIL_ON: fail,
        INPUT_COMMENT: 'false',
      },
      encoding: 'utf8',
    });
  assert.equal(run('warning').status, 1);
  assert.equal(run('error').status, 1);
  assert.equal(run('none').status, 0);
  await writeFile(join(workspace, 'source.js'), 'original\n');
  const update = spawnSync(
    process.execPath,
    [
      resolve('dist/cli.js'),
      'update',
      '--root',
      workspace,
      '--page',
      '/openwiki/a.md',
      '--json',
    ],
    {
      input: JSON.stringify({
        claims: [
          { statement: 'A', evidence: [{ resource: 'repo://source.js' }] },
        ],
      }),
      encoding: 'utf8',
    },
  );
  assert.equal(update.status, 0, update.stderr);
  await writeFile(join(workspace, 'source.js'), 'changed\n');
  assert.equal(run('warning').status, 1);
  assert.equal(run('error').status, 0);
  assert.equal(run('none').status, 0);
  assert.equal(run('none', '..').status, 1);
  assert.match(await readFile(output, 'utf8'), /error-count=1/);
  assert.match(await readFile(summary, 'utf8'), /materialized/);
});
