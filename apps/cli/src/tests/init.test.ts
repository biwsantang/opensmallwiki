import { layer as nodeFileSystem } from '@effect/platform-node/NodeFileSystem';
import { layer as nodePath } from '@effect/platform-node/NodePath';
import { assert, it } from '@effect/vitest';
import { match as matchBoolean } from 'effect/Boolean';
import { layerWebCrypto } from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Path from 'effect/Path';
import * as PlatformError from 'effect/PlatformError';
import * as String from 'effect/String';
import { expect } from 'vitest';
import { scopedTestDirectory } from '../../../../tests/support/effect-test-directory.js';
import { fileInfo } from '../../../../tests/support/file-info.js';
import { initializeWiki } from '../adapters/outbound/checkout/CheckoutWikiScaffolder.js';
import { replaceInstruction } from '../adapters/outbound/checkout/NodeInstructions.js';

const directoryOptions = { prefix: 'effect-init-' };
const initTestPlatform = [nodeFileSystem, nodePath, layerWebCrypto] as const;

it.effect('initializes once and preserves authored instructions on rerun', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const instructions = join(root, 'CLAUDE.md');
      yield* fs.writeFileString(instructions, 'Existing guidance\n');
      const first = yield* initializeWiki({ path: root });
      assert.deepStrictEqual(first.created, ['openwiki/index.md', 'openwiki/INSTRUCTIONS.md', 'AGENTS.md']);
      assert.deepStrictEqual(first.updated, ['CLAUDE.md']);
      assert.deepStrictEqual(first.preserved, []);
      const content = yield* fs.readFileString(instructions);
      assert.ok(String.startsWith(content, 'Existing guidance\n'));
      assert.ok(String.includes(content, '@AGENTS.md'));
      const second = yield* initializeWiki({ path: root });
      assert.deepStrictEqual(second.updated, []);
      assert.deepStrictEqual(second.created, []);
      assert.deepStrictEqual(second.preserved, ['openwiki/index.md', 'openwiki/INSTRUCTIONS.md', 'AGENTS.md', 'CLAUDE.md']);
      const value = yield* fs.readFileString(instructions);
      assert.strictEqual(value, content);
    }),
    [...initTestPlatform],
  ),
);

it.effect.each([
  {
    scenario: 'missing end marker',
    content: '<!-- OPENWIKI:START -->\n',
    detail: 'malformed or duplicate Wiki markers',
  },
  {
    scenario: 'duplicate current end marker',
    content: '<!-- OPENWIKI:START -->\n<!-- OPENWIKI:END -->\n<!-- OPENWIKI:END -->\n',
    detail: 'malformed or duplicate Wiki markers',
  },
  {
    scenario: 'reversed marker pair',
    content: '<!-- OPENWIKI:END -->\n<!-- OPENWIKI:START -->\n',
    detail: 'malformed or duplicate Wiki markers',
  },
  {
    scenario: 'valid current block followed by malformed legacy block',
    content: '<!-- OPENWIKI:START -->\n<!-- OPENWIKI:END -->\n<!-- OPENSMALLWIKI:START -->\n',
    detail: 'malformed or duplicate Wiki markers',
  },
  {
    scenario: 'valid current and legacy blocks',
    content: '<!-- OPENWIKI:START -->\n<!-- OPENWIKI:END -->\n<!-- OPENSMALLWIKI:START -->\n<!-- OPENSMALLWIKI:END -->\n',
    detail: 'conflicting Wiki marker blocks',
  },
])('rejects $scenario before writing instructions', ({ content, detail }) =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const instructions = join(root, 'CLAUDE.md');
      yield* fs.writeFileString(instructions, content);

      const failure = yield* Effect.flip(initializeWiki({ path: root }));
      assert.instanceOf(failure, Error);
      assert.strictEqual(failure.message, `CLAUDE.md has ${detail}`);
      const entries = yield* fs.readDirectory(root);
      assert.deepStrictEqual(entries, ['CLAUDE.md']);
      const unchanged = yield* fs.readFileString(instructions);
      assert.strictEqual(unchanged, content);
    }),
    [...initTestPlatform],
  ),
);

it.effect('preserves both files when the temporary path already exists', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const targetPath = join(root, 'AGENTS.md');
      const temporaryPath = join(root, 'instruction.tmp');
      yield* fs.writeFileString(targetPath, 'Existing guidance\n');
      yield* fs.writeFileString(temporaryPath, "Another writer's file\n");

      const failure = yield* Effect.flip(
        replaceInstruction({
          temporaryPath,
          targetPath,
          content: 'New guidance\n',
          mode: 0o600,
        }),
      );

      assert.strictEqual(failure.operation, 'open');
      expect(failure.cause).toMatchObject({
        code: 'EEXIST',
        path: temporaryPath,
      });
      const temporary = yield* fs.readFileString(temporaryPath);
      const target = yield* fs.readFileString(targetPath);
      assert.strictEqual(temporary, "Another writer's file\n");
      assert.strictEqual(target, 'Existing guidance\n');
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);

it.effect('cleans up the staged instruction after a failed rename', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const targetPath = join(root, 'AGENTS.md');
      const temporaryPath = join(root, 'instruction.tmp');
      yield* fs.makeDirectory(targetPath);

      const failure = yield* Effect.flip(
        replaceInstruction({
          temporaryPath,
          targetPath,
          content: 'New guidance\n',
          mode: 0o600,
        }),
      );

      assert.strictEqual(failure.operation, 'rename');
      expect(failure.cause).toMatchObject({
        syscall: 'rename',
        path: temporaryPath,
      });
      const entries = yield* fs.readDirectory(root);
      assert.deepStrictEqual(entries, ['AGENTS.md']);
      const target = yield* fs.lstat(targetPath);
      assert.strictEqual(target.type, 'Directory');
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);

it.effect('removes an empty replacement directory without hiding the rename failure', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { root, fs, join } = yield* scopedTestDirectory(directoryOptions);
      const targetPath = join(root, 'AGENTS.md');
      const temporaryPath = join(root, 'instruction.tmp');

      const renameFailure = PlatformError.systemError({
        _tag: 'PermissionDenied',
        module: 'FileSystem',
        method: 'rename',
      });

      const rename = Effect.fn('replaceStagedFileWithDirectory')(function* (source: string) {
        yield* fs.remove(source);
        yield* fs.makeDirectory(source);

        return yield* renameFailure;
      });

      const replace = replaceInstruction({
        temporaryPath,
        targetPath,
        content: 'New guidance\n',
        mode: 0o600,
      });

      const failure = yield* replace.pipe(Effect.provideService(FileSystem.FileSystem, { ...fs, rename }), Effect.flip);

      assert.strictEqual(failure.operation, 'rename');
      assert.strictEqual(failure.cause, renameFailure);
      const temporaryExists = yield* fs.exists(temporaryPath);
      assert.isFalse(temporaryExists);
    }),
    Layer.merge(nodeFileSystem, nodePath),
  ),
);

it.effect('initializes through the provided filesystem', () =>
  Effect.provide(
    Effect.gen(function* () {
      const { join } = yield* Path.Path;
      const root = join('/', 'virtual-repository');
      const wiki = join(root, 'openwiki');
      const writes: string[] = [];
      const existingIndex = join(wiki, 'index.md');

      const alreadyExists = PlatformError.systemError({
        _tag: 'AlreadyExists',
        module: 'FileSystem',
        method: 'writeFileString',
        pathOrDescriptor: existingIndex,
      });

      const fs = FileSystem.makeNoop({
        realPath: () => Effect.succeed(root),
        lstat: (path) =>
          matchBoolean(path === wiki, {
            onTrue: () => Effect.succeed(fileInfo('Directory')),
            onFalse: () =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: 'NotFound',
                  module: 'FileSystem',
                  method: 'lstat',
                  pathOrDescriptor: path,
                }),
              ),
          }),
        makeDirectory: () => Effect.void,
        writeFileString: (path) => {
          writes.push(path);
          return path === existingIndex ? Effect.fail(alreadyExists) : Effect.void;
        },
      });

      const result = yield* initializeWiki({ path: root }).pipe(Effect.provideService(FileSystem.FileSystem, fs));

      assert.deepStrictEqual(result.created, ['openwiki/INSTRUCTIONS.md', 'AGENTS.md']);
      assert.deepStrictEqual(result.preserved, ['openwiki/index.md']);
      assert.deepStrictEqual(writes, [existingIndex, join(wiki, 'INSTRUCTIONS.md'), join(root, 'AGENTS.md')]);
    }),
    Layer.merge(nodePath, layerWebCrypto),
  ),
);
