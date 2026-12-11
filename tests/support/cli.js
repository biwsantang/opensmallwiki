import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

function invoke(command, root, page, decisions) {
  const result = spawnSync(
    process.execPath,
    [resolve('dist/cli.js'), command, '--root', root, '--page', page, '--json'],
    {
      input: decisions === undefined ? undefined : JSON.stringify(decisions),
      encoding: 'utf8',
    },
  );
  assert.ifError(result.error);
  if (result.status !== 0 && !(command === 'check' && result.status === 2)) {
    const detail = JSON.parse(result.stderr);
    const error = new Error(detail.error);
    error.code = detail.code;
    throw error;
  }
  return JSON.parse(result.stdout);
}

export async function show(root, page) {
  return invoke('show', root, page);
}

export async function check(root, page) {
  return invoke('check', root, page);
}

export async function update(root, page, decisions) {
  return invoke('update', root, page, decisions);
}
