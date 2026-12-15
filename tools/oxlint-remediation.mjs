import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = realpathSync(dirname(import.meta.dirname));
const config = 'oxlint.config.mjs';
const projectPaths = ['apps', 'packages', 'tools', 'tests'];
const sortRule = 'perfectionist(sort-imports)';
const sortConfigKey = 'perfectionist/sort-imports';
const predicateRule = 'effecttsgo(prefer-effect-string)';
const predicateAlias = 'EffectString';

const help = `Usage: node tools/oxlint-remediation.mjs <command> [options]

  collect                         Run real type-aware project lint; emit raw JSON.
  report --baseline PATH          Summarize saved JSON by rule and file.
  verify --baseline PATH          Lint again; fail on new diagnostics or reduced coverage.
  fix --baseline PATH --file FILE --rule CODE
                                  Dry-run: preview a reviewed fix.

Options:
  --file FILE       Repeat to select exact project-relative source files.
  --rule CODE       Repeat to filter report; fix requires the exact allowed rule.
  --details         Include individual diagnostics in report.
  --clean           In verify, also require that there are no remaining diagnostics.
  --candidates PATH Reviewed JSON array of {file, offset, expression} entries for string predicates.
  --apply SHA256    In fix, apply only the exact preview identified by this digest.
  --help            Show usage.

Fix rules: ${sortRule}, ${predicateRule}.
String predicates require --candidates with the method's Oxlint byte offset and exact
source expression, such as text.endsWith("suffix"). Only endsWith/includes/startsWith
with an identifier receiver and one string literal are supported.

collect/report/verify write JSON to stdout; command logs go to stderr.
Exit codes: 0 success, 1 verification found diagnostics, 2 invalid input or failed command.
`;

function run(command, args, options = {}) {
  const { cwd = root, input, statuses = [0] } = options;
  process.stderr.write(`${JSON.stringify([command, ...args])} (cwd: ${cwd})\n`);
  const result = spawnSync(command, args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (result.error) {
    throw result.error;
  }
  if (!statuses.includes(result.status)) {
    throw new Error(
      `${command} ${result.signal ?? `exited ${result.status}`}: ${result.stdout.trim()}`,
    );
  }
  return result;
}

function lintOutput(text, label) {
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(
      `${label} did not return Oxlint JSON: ${text.trim().slice(0, 600)}`,
    );
  }
  if (
    !Array.isArray(result?.diagnostics) ||
    !Number.isInteger(result.number_of_files) ||
    result.number_of_files < 1 ||
    !Number.isInteger(result.number_of_rules) ||
    result.number_of_rules < 1 ||
    result.diagnostics.some(
      (item) =>
        !item ||
        typeof item.filename !== 'string' ||
        typeof item.message !== 'string' ||
        (item.code !== undefined && typeof item.code !== 'string') ||
        !['error', 'warning'].includes(item.severity),
    )
  ) {
    throw new Error(
      `${label} has invalid diagnostics or contains no linted files`,
    );
  }
  return result;
}

function lint(command, args, options = {}) {
  const { stdout, status } = run(command, args, {
    ...options,
    statuses: [0, 1],
  });
  const output = lintOutput(stdout, command);
  const hasErrors = output.diagnostics.some(
    (item) => item.severity === 'error',
  );
  if (hasErrors !== (status === 1)) {
    throw new Error(
      `${command} exit status ${status} disagrees with its JSON diagnostics`,
    );
  }
  return output;
}

function projectLint(files) {
  const output = lint(join(root, 'node_modules/.bin/effect-tsgo'), [
    'oxlint',
    '--type-aware',
    '-c',
    config,
    '--threads=1',
    '--format=json',
    ...(files.length ? files : projectPaths),
  ]);
  if (
    files.length &&
    (output.number_of_files !== files.length ||
      output.diagnostics.some((item) => !files.includes(item.filename)))
  ) {
    throw new Error('Project lint did not cover exactly the requested files');
  }
  return output;
}

function validateFile(file) {
  if (
    !/^(apps|packages|tools|tests)\/(?:[A-Za-z0-9_-][\w.-]*\/)*[A-Za-z0-9_-][\w.-]*\.(?:[cm]?[jt]s|[jt]sx)$/.test(
      file,
    )
  ) {
    throw new Error(`Expected an exact project-relative source file: ${file}`);
  }
  const path = join(root, file);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) {
    throw new Error(
      `Refusing a non-regular, linked, or redirected file: ${file}`,
    );
  }
  return path;
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function countsBy(diagnostics, key) {
  const counts = new Map();
  for (const item of diagnostics) {
    const value = item[key] ?? '(no rule code)';
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].sort(
    ([left, a], [right, b]) => b - a || left.localeCompare(right),
  );
}

function selectDiagnostics(output, options) {
  return output.diagnostics.filter(
    (item) =>
      (!options.file.length || options.file.includes(item.filename)) &&
      (!options.rule.length || options.rule.includes(item.code)),
  );
}

function classification(code) {
  if (code === sortRule) {
    return 'guarded-standard-fix';
  }
  if (code === predicateRule) {
    return 'reviewed-predicate-candidates';
  }
  if (code.startsWith('effecttsgo(') || code.startsWith('linteffect(')) {
    return 'manual-effect-review';
  }
  if (code.startsWith('arch(')) {
    return 'manual-architecture-review';
  }
  return 'manual-review';
}

function diagnosticKey(item) {
  // Line numbers move after edits. Count duplicates instead of collapsing them.
  return JSON.stringify([
    item.filename,
    item.severity,
    item.code,
    item.message,
  ]);
}

function excessDiagnostics(reference, current) {
  const counts = new Map();
  for (const item of reference) {
    const key = diagnosticKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return current.filter((item) => {
    const key = diagnosticKey(item);
    const remaining = counts.get(key) ?? 0;
    if (remaining === 0) {
      return true;
    }
    counts.set(key, remaining - 1);
    return false;
  });
}

function runtimeImports(lines) {
  return lines.filter((line) => !line.startsWith('import type '));
}

function importOrderIsSafe(before, after) {
  // Only an uninterrupted, comment-free header of single-line named imports.
  // Runtime imports retain their exact order; type imports may move among them.
  const original = before.split('\n');
  const proposed = after.split('\n');
  const headerEnd = original.findIndex((line) => line === '' || line === '\r');
  const namedImport =
    /^import (?:type )?\{[ \w$,]+\} from (?:"[^"\\]+"|'[^'\\]+');?\r?$/;
  if (
    headerEnd < 2 ||
    !original.slice(0, headerEnd).every((line) => namedImport.test(line))
  ) {
    return false;
  }
  if (
    original.slice(headerEnd).join('\n') !==
    proposed.slice(headerEnd).join('\n')
  ) {
    return false;
  }
  const originalImports = original.slice(0, headerEnd);
  const proposedImports = proposed.slice(0, headerEnd);
  return (
    originalImports.toSorted().join('\n') ===
      proposedImports.toSorted().join('\n') &&
    runtimeImports(originalImports).join('\n') ===
      runtimeImports(proposedImports).join('\n')
  );
}

function writeScratch(cwd, path, content) {
  const target = join(cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function isolatedConfig(oxlint, scratch) {
  const { stdout } = run(oxlint, ['-c', config, '--print-config']);
  const project = JSON.parse(stdout);
  const plugins = project.jsPlugins.filter(
    (plugin) =>
      typeof plugin === 'string' &&
      plugin.includes('/eslint-plugin-perfectionist/'),
  );
  const definitions = [project, ...(project.overrides ?? [])].flatMap(
    (section) => {
      const rule = section.rules?.[sortConfigKey];
      return rule === undefined ? [] : [rule];
    },
  );
  if (plugins.length !== 1 || definitions.length !== 1) {
    throw new Error(
      `Could not isolate the project's ${sortConfigKey} configuration`,
    );
  }
  const filename = join(scratch, 'only-reviewed-rule.json');
  writeFileSync(
    filename,
    JSON.stringify({
      categories: { correctness: 'off' },
      jsPlugins: plugins,
      rules: { [sortConfigKey]: definitions[0] },
    }),
  );
  return filename;
}

function readCandidates(path, files) {
  const entries = JSON.parse(readFileSync(resolve(path), 'utf8'));
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) =>
        !entry ||
        !files.includes(entry.file) ||
        !Number.isSafeInteger(entry.offset) ||
        entry.offset < 0 ||
        typeof entry.expression !== 'string',
    ) ||
    files.some((file) => !entries.some((entry) => entry.file === file)) ||
    new Set(entries.map(({ file, offset }) => `${file}:${offset}`)).size !==
      entries.length
  ) {
    throw new Error(
      'Candidates must list unique method offsets and cover exactly the selected files',
    );
  }
  return entries;
}

function predicateImport(text, file) {
  // Only edit an existing, unambiguous named import in the leading imports.
  const header = /^(?:import [^\r\n]*(?:\r?\n|$))+/.exec(text)?.[0] ?? '';
  const imports = [
    ...header.matchAll(
      /^import \{ ([A-Za-z][A-Za-z0-9]*(?:, [A-Za-z][A-Za-z0-9]*)*) \} from "effect";?\r?$/gm,
    ),
  ];
  // Refuse both an existing use of the alias and identifiers hidden by escapes.
  if (
    imports.length !== 1 ||
    text.includes(predicateAlias) ||
    text.includes(String.raw`\u`)
  ) {
    throw new Error(
      `Need a simple Effect import and an unused ${predicateAlias} name: ${file}`,
    );
  }
  const [clause] = imports;
  const names = clause[1].split(', ');
  // Perfectionist orders named imports by local name. Insert without moving any binding.
  const next = names.findIndex(
    (name) => name.toLowerCase() > predicateAlias.toLowerCase(),
  );
  names.splice(
    next === -1 ? names.length : next,
    0,
    `String as ${predicateAlias}`,
  );
  const start = Buffer.byteLength(
    text.slice(0, clause.index + 'import { '.length),
  );
  return {
    start,
    end: start + clause[1].length,
    replacement: names.join(', '),
  };
}

function stagePredicates({ snapshots, entries, baseline, before, scratch }) {
  const selected = new Set();
  // The pattern validates a full reviewed expression; it never scans source for edits.
  const predicate =
    /^([A-Za-z_$][\w$]*)\.(endsWith|includes|startsWith)\(("(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*')\)$/;
  for (const { file, before: bytes, text } of snapshots) {
    const edits = [predicateImport(text, file)];
    for (const { offset, expression } of entries.filter(
      (entry) => entry.file === file,
    )) {
      const match = predicate.exec(expression);
      if (!match) {
        throw new Error(
          `Unsupported reviewed expression at ${file}:${offset}: ${expression}`,
        );
      }
      const [, receiver, method, literal] = match;
      const start = offset - receiver.length - 1;
      const end = start + Buffer.byteLength(expression);
      const previous = bytes
        .subarray(0, start)
        .toString('utf8')
        .trimEnd()
        .at(-1);
      const following = bytes.subarray(end).toString('utf8').trimStart();
      const matchingDiagnostic = (item) =>
        item.filename === file &&
        item.code === predicateRule &&
        item.message ===
          `Consider effect/String.${method} instead of native String.${method}. Same runtime behavior.` &&
        item.labels?.[0]?.span?.offset === offset &&
        item.labels?.[0]?.span?.length === method.length;
      const live = before.filter(matchingDiagnostic);
      if (
        start < 0 ||
        !bytes.subarray(start, end).equals(Buffer.from(expression)) ||
        !['(', ':', ',', ';', '=', '!', '?', '{', '['].includes(previous) ||
        following.startsWith('?.') ||
        baseline.filter(matchingDiagnostic).length !== 1 ||
        live.length !== 1
      ) {
        throw new Error(
          `Stale or unsafe reviewed expression at ${file}:${offset}`,
        );
      }
      selected.add(live[0]);
      edits.push({
        start,
        end,
        replacement: `${predicateAlias}.${method}(${receiver}, ${literal})`,
      });
    }
    let cursor = 0;
    const parts = [];
    for (const { start, end, replacement } of edits.sort(
      (left, right) => left.start - right.start,
    )) {
      if (start < cursor) {
        throw new Error(`Overlapping reviewed edits: ${file}`);
      }
      parts.push(bytes.subarray(cursor, start), Buffer.from(replacement));
      cursor = end;
    }
    parts.push(bytes.subarray(cursor));
    writeScratch(scratch, file, Buffer.concat(parts));
  }
  return selected;
}

function formatScratch(scratch, files, mode) {
  run(
    join(root, 'node_modules/.bin/oxfmt'),
    [
      mode,
      '--disable-nested-config',
      '--threads=1',
      '-c',
      join(root, '.oxfmtrc.json'),
      ...files,
    ],
    { cwd: scratch },
  );
}

function stageSort(scratch, files) {
  const oxlint = join(root, 'node_modules/.bin/oxlint');
  const isolated = isolatedConfig(oxlint, scratch);
  const linted = lint(
    oxlint,
    [
      '-c',
      isolated,
      '--disable-nested-config',
      '--threads=1',
      '--format=json',
      '--fix',
      ...files,
    ],
    { cwd: scratch },
  );
  if (
    linted.number_of_files !== files.length ||
    linted.number_of_rules !== 1 ||
    linted.diagnostics.length
  ) {
    throw new Error(
      'Isolated standard fix did not resolve exactly the selected rule and files',
    );
  }
}

function assertSnapshots(snapshots, field) {
  for (const snapshot of snapshots) {
    if (!readFileSync(validateFile(snapshot.file)).equals(snapshot[field])) {
      throw new Error(`File changed during the batch: ${snapshot.file}`);
    }
  }
}

function applyPatch(patch, snapshots, expected) {
  const args = [
    'apply',
    '--no-index',
    '--no-ignore-whitespace',
    '--whitespace=nowarn',
  ];
  run('git', [...args, '--check', '-'], { input: patch });
  assertSnapshots(snapshots, 'before');
  run('git', [...args, '-'], { input: patch });
  try {
    assertSnapshots(snapshots, 'after');
    const after = projectLint(snapshots.map(({ file }) => file)).diagnostics;
    const unexpected = excessDiagnostics(expected, after);
    const missing = excessDiagnostics(after, expected);
    if (unexpected.length || missing.length) {
      process.stderr.write(
        `${JSON.stringify({ unexpected, missing }, null, 2)}\n`,
      );
      throw new Error(
        'Verification found diagnostics outside the expected result',
      );
    }
    assertSnapshots(snapshots, 'after');
    process.stderr.write(
      `Verified ${snapshots.length} changed files with type-aware project lint.\n`,
    );
  } catch (error) {
    try {
      run('git', [...args, '--reverse', '--check', '-'], { input: patch });
      assertSnapshots(snapshots, 'after');
      run('git', [...args, '--reverse', '-'], { input: patch });
      assertSnapshots(snapshots, 'before');
    } catch (rollbackError) {
      throw new Error(
        `${error.message}; reverse patch not verified: ${rollbackError.message}`,
        { cause: rollbackError },
      );
    }
    throw new Error(`${error.message}; reversed the batch`, { cause: error });
  }
}

function fix(options, baseline) {
  const files = options.file;
  const [rule] = options.rule;
  const entries =
    rule === predicateRule ? readCandidates(options.candidates, files) : [];
  const snapshots = files.map((file) => {
    const bytes = readFileSync(validateFile(file));
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes)) {
      throw new Error(`Expected UTF-8 source: ${file}`);
    }
    return { file, before: bytes, text };
  });
  const before = projectLint(files).diagnostics;
  assertSnapshots(snapshots, 'before');
  for (const file of files) {
    const matches = (item) => item.filename === file && item.code === rule;
    if (
      !baseline.diagnostics.some(matches) ||
      !before.some(matches) ||
      before.some((item) => item.filename === file && !item.code)
    ) {
      throw new Error(
        `Need a baseline and live ${rule} diagnostic and parseable source: ${file}`,
      );
    }
  }

  const scratch = mkdtempSync(join(tmpdir(), 'oxlint-remediation-'));
  try {
    for (const { file, before: content } of snapshots) {
      writeScratch(scratch, `before/${file}`, content);
      writeScratch(scratch, file, content);
    }
    let selected;
    if (rule === sortRule) {
      stageSort(scratch, files);
      selected = new Set(before.filter(({ code }) => code === rule));
    } else {
      // Refuse unrelated formatting changes by starting from already formatted files.
      formatScratch(scratch, files, '--check');
      selected = stagePredicates({
        snapshots,
        entries,
        baseline: baseline.diagnostics,
        before,
        scratch,
      });
      formatScratch(scratch, files, '--write');
    }
    const patch = snapshots
      .map((snapshot) => {
        const { file } = snapshot;
        snapshot.after = readFileSync(join(scratch, file));
        const newText = snapshot.after.toString('utf8');
        if (
          !Buffer.from(newText).equals(snapshot.after) ||
          snapshot.text === newText ||
          (rule === sortRule && !importOrderIsSafe(snapshot.text, newText))
        ) {
          throw new Error(
            `Fix is absent or goes beyond the reviewed change: ${file}`,
          );
        }
        return run(
          'diff',
          ['-u', '-L', `a/${file}`, '-L', `b/${file}`, `before/${file}`, file],
          { cwd: scratch, statuses: [1] },
        ).stdout;
      })
      .join('');
    formatScratch(scratch, files, '--check');
    assertSnapshots(snapshots, 'before');
    const approval = createHash('sha256').update(
      JSON.stringify([root, rule, patch]),
    );
    for (const { before: content } of snapshots) {
      approval.update(content);
    }
    const digest = approval.digest('hex');
    process.stdout.write(patch);
    if (options.apply === undefined) {
      process.stderr.write(
        `Dry-run only. For this exact batch, rerun with --apply ${digest}\n`,
      );
      return;
    }
    if (options.apply !== digest) {
      throw new Error(`Preview has changed; current digest: ${digest}`);
    }
    applyPatch(
      patch,
      snapshots,
      before.filter((item) => !selected.has(item)),
    );
  } finally {
    rmSync(scratch, { recursive: true });
  }
}

function main() {
  const parsed = parseArgs({
    allowPositionals: true,
    options: {
      baseline: { type: 'string' },
      file: { type: 'string', multiple: true, default: [] },
      rule: { type: 'string', multiple: true, default: [] },
      details: { type: 'boolean' },
      clean: { type: 'boolean' },
      candidates: { type: 'string' },
      apply: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  const {
    values: options,
    positionals: [command, ...extra],
  } = parsed;
  if (options.help || (!command && process.argv.length === 2)) {
    process.stdout.write(help);
    return;
  }
  if (
    extra.length ||
    !['collect', 'report', 'verify', 'fix'].includes(command)
  ) {
    throw new Error('Choose collect, report, verify or fix (see --help)');
  }
  if (
    (command === 'collect'
      ? options.baseline !== undefined
      : !options.baseline) ||
    (options.apply !== undefined &&
      (command !== 'fix' || !/^[a-f0-9]{64}$/.test(options.apply))) ||
    (options.clean && command !== 'verify') ||
    (options.details && command !== 'report') ||
    (options.candidates !== undefined && command !== 'fix') ||
    (options.rule.length && !['report', 'fix'].includes(command))
  ) {
    throw new Error(`Invalid options for ${command}; see --help`);
  }
  options.file = [...new Set(options.file)].sort((left, right) =>
    left.localeCompare(right),
  );
  if (command !== 'report') {
    options.file.forEach(validateFile);
  }
  if (command === 'collect') {
    print(projectLint(options.file));
    return;
  }
  const baseline = lintOutput(
    readFileSync(resolve(options.baseline), 'utf8'),
    'Baseline',
  );
  if (command === 'fix') {
    const [rule] = options.rule;
    if (
      !options.file.length ||
      options.rule.length !== 1 ||
      ![sortRule, predicateRule].includes(rule) ||
      (rule === predicateRule
        ? !options.candidates
        : options.candidates !== undefined)
    ) {
      throw new Error(
        'Fix requires explicit --file and an allowed --rule; string predicates require --candidates',
      );
    }
    fix(options, baseline);
    return;
  }
  const selected = selectDiagnostics(baseline, options);
  if (command === 'report') {
    const report = {
      diagnostics: selected.length,
      severity: Object.fromEntries(countsBy(selected, 'severity')),
      rules: countsBy(selected, 'code').map(([code, count]) => ({
        code,
        count,
        classification: classification(code),
      })),
      files: Object.fromEntries(countsBy(selected, 'filename')),
    };
    if (options.details) {
      report.details = selected;
    }
    print(report);
    return;
  }
  const live = projectLint(options.file);
  const current = live.diagnostics;
  const added = excessDiagnostics(selected, current);
  const resolved = excessDiagnostics(current, selected);
  const coverage = {
    scope: options.file.length ? 'selected-files' : 'project',
    baseline: {
      files: baseline.number_of_files,
      rules: baseline.number_of_rules,
    },
    current: { files: live.number_of_files, rules: live.number_of_rules },
  };
  const coverageChanged =
    coverage.scope === 'project' &&
    (coverage.current.files < coverage.baseline.files ||
      coverage.current.rules !== coverage.baseline.rules);
  print({
    baseline: selected.length,
    current: current.length,
    coverage,
    added,
    resolved,
  });
  if (coverageChanged) {
    process.stderr.write(
      'Project lint file count fell or rule count changed.\n',
    );
  }
  if (coverageChanged || added.length || (options.clean && current.length)) {
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`Oxlint remediation: ${error.message}\n`);
  process.exitCode = 2;
}
