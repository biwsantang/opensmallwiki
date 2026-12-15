export type Command = 'init' | 'list' | 'show' | 'update' | 'check' | 'changes';

export type CliArguments = readonly string[];

export type OptionTokens = readonly (string | undefined)[];

export interface Options {
  '--json'?: boolean;
  '--all'?: boolean;
  '--root'?: string;
  '--page'?: string;
  '--since'?: string;
}

export type Parsed =
  | { kind: 'help' }
  | { kind: 'version' }
  | {
      kind: 'command';
      command: Command;
      opts: Options;
      positional: string[];
    };

interface Finding {
  code: string;
  page?: string;
  path?: string;
  message?: string;
  claimId?: string;
  resource?: string;
}

interface InitResult {
  created: string[];
  updated: string[];
  preserved: string[];
}

interface ChangesResult {
  baseline: string;
  shallow: boolean;
  changes: {
    scope: string;
    status: string;
    from?: string;
    path?: string;
  }[];
}

interface ListResult {
  pages: { page: string; sidecar: string; claims: number | null }[];
  issues: Finding[];
}

interface ShowResult {
  page: string;
  sidecar: {
    pageVersion: string;
    claims: {
      id: string;
      statement: string;
      evidence: { resource: string; version: string }[];
    }[];
  } | null;
}

interface CheckResult {
  page?: string;
  pagesChecked?: number;
  status: string;
  issues: Finding[];
}

export type Summary = Record<string, string[]>;

export type CommandResult =
  | { command: 'init'; value: InitResult }
  | { command: 'changes'; value: ChangesResult }
  | { command: 'list'; value: ListResult }
  | { command: 'show'; value: ShowResult }
  | { command: 'update'; value: { page: string } }
  | { command: 'check'; value: CheckResult };

export interface CommandExecution {
  result: CommandResult['value'];
  output: CommandResult;
  summary: Summary | undefined;
  exitCode: number;
}

export type StdinIterator = Pick<AsyncIterator<Uint8Array, void>, 'next' | 'return'>;

export type ParsedCommand = Extract<Parsed, { kind: 'command' }>;

export interface CommandOutcome {
  output: CommandResult;
  summary?: Summary;
}

export interface CliOutputWriter<Version> {
  stdout(value: string | Version): void;
  stderr(value: string): void;
}
