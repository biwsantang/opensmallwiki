import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  constants,
  copyFile,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { makeTestDirectory } from '../support/node-test-directory.js';

test(
  'offline installed CLI and packaged Action work on a disposable Wiki',
  {
    timeout: 60_000,
  },
  async (t) => {
    const root = await makeTestDirectory({ prefix: 'claims-installed-' });
    t.after(() => rm(root, { recursive: true, force: true }));
    const workspace = join(root, 'workspace'),
      install = join(root, 'install');
    const home = join(root, 'home'),
      cache = join(root, 'cache'),
      output = join(root, 'output');
    await Promise.all(
      [workspace, install, home, cache].map((path) => mkdir(path)),
    );
    await mkdir(join(workspace, 'openwiki'));
    await writeFile(join(workspace, 'openwiki', 'a.md'), '# Initial\n');
    await writeFile(join(workspace, 'source.js'), 'first\n');
    await writeFile(output, '');
    const env = {
      ...process.env,
      HOME: home,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      npm_config_cache: cache,
      npm_config_offline: 'true',
      npm_config_userconfig: join(home, 'npmrc'),
      npm_config_globalconfig: join(home, 'global-npmrc'),
      npm_config_update_notifier: 'false',
    };
    const npm = (args) => {
      const result = spawnSync('npm', args, {
        cwd: resolve('.'),
        env,
        encoding: 'utf8',
        timeout: 30_000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    const packed = JSON.parse(
      npm([
        'run',
        '--silent',
        'pack:cli',
        '--',
        '--json',
        '--pack-destination',
        root,
      ]),
    );
    assert.equal(packed.length, 1);
    assert.equal(basename(packed[0].filename), packed[0].filename);
    const packedFiles = packed[0].files.map((file) => file.path).sort();
    const distribution = JSON.parse(
      await readFile(resolve('dist/manifest.json'), 'utf8'),
    );
    assert.deepEqual(
      packedFiles,
      [
        'CHANGELOG.md',
        'LICENSE',
        'README.md',
        'action.yml',
        'dist/LICENSE.effect',
        'dist/LICENSE.github',
        'dist/LICENSE.yaml',
        'dist/manifest.json',
        ...Object.keys(distribution.files).map((name) => `dist/${name}`),
        'docs/architecture.md',
        'docs/licenses/OpenWiki.txt',
        'package.json',
        'packages/shared-utils/src/Json.ts',
        'packages/shared-utils/src/PlatformError.ts',
        'packages/shared-utils/src/Property.ts',
        'packages/shared-utils/src/Utf8.ts',
        'packages/shared-utils/src/index.ts',
        'apps/action/src/adapters/ActionErrors.ts',
        'apps/action/src/adapters/ActionServices.ts',
        'apps/action/src/adapters/ActionTypes.ts',
        'apps/action/src/adapters/inbound/runner/Action.ts',
        'apps/action/src/adapters/inbound/runner/ActionReport.ts',
        'apps/action/src/adapters/outbound/checkout/CheckoutPageCatalog.ts',
        'apps/action/src/adapters/outbound/checkout/CheckoutClaims.ts',
        'apps/action/src/adapters/outbound/github/PullRequestComments.ts',
        'apps/action/src/index.ts',
        'apps/action/src/infrastructure/ActionConfig.ts',
        'apps/action/src/infrastructure/action.layer.ts',
        'apps/action/src/infrastructure/main.ts',
        'apps/cli/src/adapters/inbound/terminal/Arguments.ts',
        'apps/cli/src/adapters/inbound/terminal/ClaimUpdateCommand.ts',
        'apps/cli/src/adapters/inbound/terminal/TerminalErrors.ts',
        'apps/cli/src/adapters/inbound/terminal/Cli.ts',
        'apps/cli/src/adapters/inbound/terminal/TerminalOutput.ts',
        'apps/cli/src/adapters/inbound/terminal/TerminalTypes.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutWikiScaffolder.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutClaimCommitter.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutClaimReader.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutEvidence.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutPageCatalog.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutSidecar.ts',
        'apps/cli/src/adapters/outbound/checkout/save.errors.ts',
        'apps/cli/src/adapters/outbound/checkout/EvidenceErrors.ts',
        'apps/cli/src/adapters/outbound/checkout/NodeInstructions.ts',
        'apps/cli/src/adapters/outbound/checkout/CheckoutEvidenceFiles.ts',
        'apps/cli/src/adapters/outbound/checkout/StagedFile.ts',
        'apps/cli/src/adapters/outbound/checkout/YamlPageMetadata.ts',
        'apps/cli/src/adapters/outbound/WikiErrors.ts',
        'apps/cli/src/adapters/outbound/git/WorkingTreeChanges.ts',
        'apps/cli/src/index.ts',
        'apps/cli/src/infrastructure/CliConfig.ts',
        'apps/cli/src/infrastructure/cli.layer.ts',
        'apps/cli/src/infrastructure/main.ts',
        ...[
          'index.ts',
          'shared/sha256.ts',
          'shared/validation.ts',
          'wiki/application/ClaimDecisions.ts',
          'wiki/application/EvidenceChecks.ts',
          'wiki/application/DiscoverWikiPages.ts',
          'wiki/application/claim-update.service.ts',
          'wiki/application/ports/PageMetadataProjector.ts',
          'wiki/application/wiki-read.service.ts',
          'wiki/catalog.ts',
          'wiki/checkout-format.ts',
          'wiki/domain/model/ClaimSidecar.ts',
          'wiki/domain/model/ClaimsError.ts',
          'wiki/domain/model/FrontmatterValidationError.ts',
          'wiki/domain/model/ClaimTypes.ts',
          'wiki/domain/model/EvidenceTypes.ts',
          'wiki/domain/model/WikiTypes.ts',
          'wiki/domain/model/EvidenceReference.ts',
          'wiki/domain/model/EvidenceVersion.ts',
          'wiki/domain/model/RepositoryEvidenceResource.ts',
          'wiki/domain/model/RepositoryPath.ts',
          'wiki/domain/model/WikiIgnore.ts',
          'wiki/domain/model/PageMetadata.ts',
          'wiki/domain/model/PageId.ts',
          'wiki/domain/model/StarterWiki.ts',
          'wiki/domain/model/WikiChange.ts',
          'wiki/domain/ports/ClaimReader.ts',
          'wiki/domain/ports/ClaimCommitter.ts',
          'wiki/domain/ports/EvidenceSource.ts',
          'wiki/domain/ports/PageCatalog.ts',
          'wiki/read.ts',
          'wiki/domain/model/WikiError.ts',
          'wiki/domain/errors.ts',
          'wiki/page-metadata.ts',
        ].map((file) => `packages/core/src/${file}`),
      ].sort(),
    );
    npm([
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefix',
      install,
      join(root, packed[0].filename),
    ]);
    const installedDist = join(
      install,
      'node_modules',
      'opensmallwiki',
      'dist',
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(installedDist, 'manifest.json'), 'utf8')),
      distribution,
    );
    await Promise.all(
      Object.entries(distribution.files).map(async ([name, expected]) => {
        const actual = await readFile(join(installedDist, name));
        assert.equal(
          createHash('sha256').update(actual).digest('hex'),
          expected,
          name,
        );
      }),
    );
    const cli = join(install, 'node_modules', '.bin', 'opensmallwiki');
    const action = join(installedDist, 'action.js');
    const run = (command, args, input, extra = {}) =>
      spawnSync(command, args, {
        cwd: workspace,
        env: { ...env, ...extra },
        input,
        encoding: 'utf8',
        timeout: 10_000,
      });
    const invoke = (operation, decisions) =>
      run(
        cli,
        [operation, '--json', '--root', workspace, '--page', '/openwiki/a.md'],
        decisions === undefined ? undefined : JSON.stringify(decisions),
      );
    assert.match(run(cli, ['--help']).stdout, /check/u);
    const version = run(cli, ['--version']);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), packed[0].version);
    const initialized = run(cli, ['init', '--json']);
    assert.equal(initialized.status, 0, initialized.stderr);
    assert.ok(JSON.parse(initialized.stdout).created.includes('AGENTS.md'));
    assert.match(
      await readFile(join(workspace, 'AGENTS.md'), 'utf8'),
      /OPENWIKI:START/u,
    );
    assert.match(run(cli, ['list']).stdout, /\/openwiki\/a.md/u);
    assert.equal(
      JSON.parse(run(cli, ['check', '--all', '--json']).stdout).status,
      'issues',
    );
    const added = invoke('update', {
      claims: [
        { statement: 'Keep', evidence: [{ resource: 'repo://source.js' }] },
        { statement: 'Change', evidence: [{ resource: 'repo://source.js' }] },
      ],
    });
    assert.equal(added.status, 0, added.stderr);
    const untouched = JSON.parse(added.stdout).sidecar.claims[0];
    const changeId = JSON.parse(added.stdout).sidecar.claims[1].id;
    assert.match(
      untouched.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    await writeFile(join(workspace, 'openwiki', 'a.md'), '# Edited directly\n');
    assert.equal(invoke('check').status, 2);
    const revised = invoke('update', {
      claims: [
        {
          id: changeId,
          statement: 'Revised',
          evidence: [{ resource: 'repo://source.js' }],
        },
      ],
    });
    assert.equal(revised.status, 0, revised.stderr);
    const shown = invoke('show');
    assert.equal(shown.status, 0, shown.stderr);
    assert.deepEqual(
      JSON.parse(shown.stdout).sidecar.claims.map((claim) => [
        claim.id,
        claim.statement,
      ]),
      [
        [untouched.id, 'Keep'],
        [changeId, 'Revised'],
      ],
    );
    assert.equal(invoke('check').status, 0);
    assert.equal(
      JSON.parse(run(cli, ['check', '--all', '--json']).stdout).status,
      'ok',
    );
    const retracted = invoke('update', { retractedClaimIds: [changeId] });
    assert.equal(retracted.status, 0, retracted.stderr);
    assert.deepEqual(JSON.parse(retracted.stdout).sidecar.claims, [untouched]);
    const afterRetraction = invoke('show');
    assert.equal(afterRetraction.status, 0, afterRetraction.stderr);
    assert.deepEqual(JSON.parse(afterRetraction.stdout).sidecar.claims, [
      untouched,
    ]);
    assert.equal(invoke('check').status, 0);
    assert.ok(
      (await readFile(join(workspace, 'openwiki', 'a.md'), 'utf8')).endsWith(
        '# Edited directly\n',
      ),
    );
    const page = await readFile(join(workspace, 'openwiki', 'a.md'));
    const sidecar = await readFile(
      join(workspace, 'openwiki', '.claims', 'a.json'),
    );
    const actionEnv = {
      GITHUB_WORKSPACE: workspace,
      INPUT_ROOT: '.',
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: '',
    };
    const checked = run(process.execPath, [action], undefined, actionEnv);
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(JSON.parse(checked.stdout).status, 'ok');
    const distOutput = join(root, 'dist-output');
    await writeFile(distOutput, '');
    const distChecked = run(
      process.execPath,
      [resolve('dist/action.js')],
      undefined,
      {
        ...actionEnv,
        GITHUB_OUTPUT: distOutput,
      },
    );
    assert.equal(distChecked.status, checked.status, distChecked.stderr);
    assert.equal(distChecked.stdout, checked.stdout);
    assert.equal(distChecked.stderr, checked.stderr);
    assert.deepEqual(await readFile(join(workspace, 'openwiki', 'a.md')), page);
    assert.deepEqual(
      await readFile(join(workspace, 'openwiki', '.claims', 'a.json')),
      sidecar,
    );
    await writeFile(join(workspace, 'source.js'), 'changed\n');
    const stale = run(process.execPath, [action], undefined, actionEnv);
    assert.equal(stale.status, 1);
    assert.ok(
      JSON.parse(stale.stdout).issues.some(
        (issue) => issue.code === 'evidence_changed',
      ),
    );
    assert.deepEqual((await readFile(output, 'utf8')).match(/^status=.*$/gm), [
      'status=ok',
      'status=issues',
    ]);

    // Release preparation can retain the exact archive after all checks pass.
    const artifactDir = process.env.OPENSMALLWIKI_PACK_OUTPUT;
    if (artifactDir) {
      await copyFile(
        join(root, packed[0].filename),
        join(artifactDir, packed[0].filename),
        constants.COPYFILE_EXCL,
      );
    }
  },
);
