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
  assert.ok(
    !namespaceFormDiagnostics.some(
      (diagnostic) => diagnostic.code === 'arch(boundaries-deny)',
    ),
    'Allow Effect namespace subpath imports so syntax-based diagnostics still run',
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
  await writeFile(file, 'import "zod"\nimport "effect"\n');
  const otherBoundary = lint();
  assert.equal(otherBoundary.status, 1, otherBoundary.stderr);
  assert.ok(
    otherBoundary.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'arch(boundaries-deny)',
    ).length === 2,
    'Reject the Effect root and other forbidden imports',
  );

  // Arch groups larger domain type imports into a type-only namespace.
  await mkdir(join(root, core, 'evidence'));
  await mkdir(join(root, core, 'types'));
  await writeFile(
    join(root, core, 'types', 'evidence.types.ts'),
    'export type A = string\nexport type B = string\nexport type C = string\nexport type D = string\n',
  );
  await writeFile(
    join(root, core, 'evidence', 'evidence.ts'),
    'import type { A, B, C, D } from "../types/evidence.types.js"\nimport * as Effect from "effect/Effect"\nexport const value: [A, B, C, D] = ["a", "b", "c", "d"]\nvoid Effect\n',
  );
  const namespaceRules = lint(`${core}/evidence/evidence.ts`);
  assert.equal(namespaceRules.status, 1, namespaceRules.stderr);
  assert.ok(
    namespaceRules.diagnostics.some(
      (diagnostic) => diagnostic.code === 'arch(types-namespace-import)',
    ),
  );

  await writeFile(
    file,
    'function boundary(): unknown { return "value" }\nvoid boundary()\n',
  );
  const unknownReturn = lint();
  assert.equal(unknownReturn.status, 1, unknownReturn.stderr);
  assert.ok(
    unknownReturn.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'dillon-anti-slop(no-unknown-returns)',
    ),
  );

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
});

test('core resolves only declared package exports', () => {
  assert.match(
    import.meta.resolve('@opensmallwiki/core/json'),
    /\/src\/shared\/json\.ts$/u,
  );
  assert.match(
    import.meta.resolve('@opensmallwiki/core/wiki'),
    /\/src\/wiki\/operations\.ts$/u,
  );
  for (const source of [
    '@opensmallwiki/core',
    '@opensmallwiki/core/src/shared/json',
    '@opensmallwiki/core/claims/save/deep',
  ]) {
    assert.throws(() => import.meta.resolve(source), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    });
  }
});
