import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { makeTestDirectory } from '../support/node-test-directory.js';

test('Oxlint runs Effect and type-aware rules', async (t) => {
  const root = await makeTestDirectory({ prefix: 'smallwiki-lint-' });
  t.after(() => rm(root, { recursive: true, force: true }));
  await copyFile('oxlint.config.mjs', join(root, 'oxlint.config.mjs'));
  await copyFile('package.json', join(root, 'package.json'));
  await copyFile('tsconfig.json', join(root, 'tsconfig.json'));
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  await Promise.all(
    ['apps/action', 'apps/cli', 'packages/core'].map(async (workspace) => {
      await mkdir(join(root, workspace, 'src'), { recursive: true });
      await copyFile(
        join(workspace, 'package.json'),
        join(root, workspace, 'package.json'),
      );
    }),
  );
  const core = 'packages/core/src';
  const probe = `${core}/probe.ts`;
  const file = join(root, probe);
  const lint = (target = probe, patched = false) => {
    const result = spawnSync(
      resolve(
        patched ? 'node_modules/.bin/oxlint' : 'node_modules/.bin/effect-tsgo',
      ),
      [
        ...(patched ? [] : ['oxlint']),
        '--type-aware',
        '-c',
        'oxlint.config.mjs',
        '--format=json',
        target,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.ifError(result.error);
    assert.ok(result.status === 0 || result.status === 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.number_of_files, 1, `Expected to lint ${target}`);
    assert.ok(
      report.diagnostics.every((diagnostic) => diagnostic.filename === target),
      `Unexpected lint target: ${result.stdout}`,
    );
    return { ...result, diagnostics: report.diagnostics };
  };

  const verifyFloatingEffect = async (source, expected) => {
    await writeFile(file, source);
    const runners =
      process.env.OPENCODE_TEST_EFFECT_PATCH === '1' ? [false, true] : [false];
    for (const patched of runners) {
      const result = lint(probe, patched);
      const found = result.diagnostics.some(
        (diagnostic) => diagnostic.code === 'effecttsgo(floating-effect)',
      );
      assert.equal(found, expected, result.stdout);
      if (expected) {
        assert.equal(result.status, 1, result.stderr);
      }
    }
    if (runners.length === 1) {
      return;
    }
    const typescript = spawnSync(
      resolve('node_modules/.bin/tsc'),
      ['--noEmit', '-p', 'tsconfig.json'],
      { cwd: root, encoding: 'utf8' },
    );
    assert.ifError(typescript.error);
    assert.equal(typescript.signal, null);
    if (expected) {
      assert.notEqual(typescript.status, 0, typescript.stderr);
      assert.match(typescript.stdout, /effect\(floatingEffect\)/u);
    } else {
      assert.equal(typescript.status, 0, typescript.stdout + typescript.stderr);
      assert.doesNotMatch(typescript.stdout, /effect\(floatingEffect\)/u);
    }
  };

  await verifyFloatingEffect(
    'import * as Effect from "effect/Effect"\nEffect.log("hello")\n',
    true,
  );
  await verifyFloatingEffect(
    'import * as Effect from "effect/Effect"\nconst program = Effect.log("hello")\nvoid program\n',
    false,
  );

  // The Effect plugin has syntax-based rules. Check whether a named import
  // receives the same rule as the documented Effect.gen form.
  await writeFile(
    file,
    'import * as Effect from "effect/Effect"\nexport const program = Effect.gen(function* () { try { yield* Effect.succeed(1) } catch { return 0 } })\n',
  );
  const namespaceForm = lint();
  assert.equal(namespaceForm.status, 1, namespaceForm.stderr);
  const namespaceFormDiagnostics = namespaceForm.diagnostics;
  assert.ok(
    namespaceFormDiagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'linteffect(no-try-catch-in-effect-logic)',
    ),
    'Expected the Effect.gen control to report try/catch',
  );
  await writeFile(
    file,
    'import { gen, succeed } from "effect/Effect"\nexport const program = gen(function* () { try { yield* succeed(1) } catch { return 0 } })\n',
  );
  const namedForm = lint();
  const namedTryCatchReported = namedForm.diagnostics.some(
    (diagnostic) =>
      diagnostic.code === 'linteffect(no-try-catch-in-effect-logic)',
  );
  t.diagnostic(
    `Named Effect imports ${namedTryCatchReported ? 'are' : 'are not'} covered by the try/catch rule`,
  );
  for (const [options, expected] of [
    [', { concurrency: "unbounded" }', true],
    [', { concurrency: 2 }', false],
    ['', false],
  ]) {
    await writeFile(
      file,
      `import * as Effect from "effect/Effect"\nexport const program = Effect.all({ first: Effect.succeed(1), second: Effect.succeed(2) }${options})\n`,
    );
    const result = lint();
    assert.equal(
      result.diagnostics.some(
        ({ code }) => code === 'linteffect(no-unbounded-effect-all)',
      ),
      expected,
      result.stdout,
    );
  }

  // Resolve the value's type through another module so the probe checks the
  // type-aware backend, rather than just the syntax of the linted file.
  await mkdir(join(root, 'tests', 'support'), { recursive: true });
  const dependency = join(root, core, 'dependency.ts');
  const typeProbe =
    'const text: string = getValue().trim()\nvoid text\ngetPromise()\n';
  await writeFile(
    file,
    `import { getValue, getPromise } from "./dependency.js"\n${typeProbe}`,
  );
  await writeFile(
    join(root, 'tests', 'support', 'probe.ts'),
    `import { getValue, getPromise } from "../../packages/core/src/dependency.js"\n${typeProbe}`,
  );
  const targets = [probe, 'tests/support/probe.ts'];
  await writeFile(
    dependency,
    'export declare function getValue(): any\nexport declare function getPromise(): Promise<void>\n',
  );
  const protectedRules = [
    'typescript(no-unsafe-assignment)',
    'typescript(no-unsafe-call)',
    'typescript(no-floating-promises)',
  ];
  for (const target of targets) {
    const result = lint(target);
    assert.equal(result.status, 1, result.stderr);
    const codes = result.diagnostics.map(({ code }) => code);
    assert.ok(
      protectedRules.every((rule) => codes.includes(rule)),
      result.stdout,
    );
  }
  await writeFile(
    dependency,
    'export declare function getValue(): string\nexport declare function getPromise(): void\n',
  );
  for (const target of targets) {
    const result = lint(target);
    assert.ok(
      result.diagnostics.every(({ code }) => !protectedRules.includes(code)),
      result.stdout,
    );
  }

  const focusProbes = [
    { path: `${core}/focused.test.ts`, method: '.only' },
    { path: `${core}/ordinary.test.ts`, method: '' },
  ];
  await Promise.all(
    focusProbes.map(({ path, method }) =>
      writeFile(
        join(root, path),
        `import { it } from "vitest"\nit${method}("a test", () => {})\n`,
      ),
    ),
  );
  for (const { path, method } of focusProbes) {
    const result = lint(path);
    assert.equal(
      result.diagnostics.some(
        ({ code }) => code === 'vitest(no-focused-tests)',
      ),
      method === '.only',
      result.stdout,
    );
  }

  const actionProbe = 'apps/action/src/probe.ts';
  await Promise.all([
    writeFile(
      file,
      'export type { FileSystem } from "effect/FileSystem"\nexport { readFile } from "node:fs/promises"\nexport { main } from "../../../apps/cli/src/infrastructure/main.js"\n',
    ),
    writeFile(
      join(root, actionProbe),
      'export { ClaimCommitter } from "@opensmallwiki/core/wiki/ports/claim-committer"\nexport { main } from "../../cli/src/infrastructure/main.js"\n',
    ),
  ]);
  for (const [target, expected] of [
    [probe, 3],
    [actionProbe, 2],
  ]) {
    const result = lint(target);
    assert.equal(
      result.diagnostics.filter(({ code }) =>
        code.endsWith('(no-restricted-imports)'),
      ).length,
      expected,
      result.stdout,
    );
  }
});

test('core resolves only declared package exports', () => {
  assert.match(
    import.meta.resolve('@opensmallwiki/core'),
    /\/packages\/core\/src\/index\.ts$/u,
  );
  assert.match(
    import.meta.resolve('@opensmallwiki/core/wiki'),
    /\/src\/wiki\/read\.ts$/u,
  );
  for (const source of [
    '@opensmallwiki/core/json',
    '@opensmallwiki/core/src/shared/json',
    '@opensmallwiki/core/claims/save/deep',
  ]) {
    assert.throws(() => import.meta.resolve(source), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    });
  }
});
