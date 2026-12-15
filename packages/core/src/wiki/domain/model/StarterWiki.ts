import { match as matchBoolean } from 'effect/Boolean';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import { endsWith, includes, indexOf, slice } from 'effect/String';
import { InitError } from './WikiError.js';

const currentMarkers = {
  start: '<!-- OPENWIKI:START -->',
  end: '<!-- OPENWIKI:END -->',
};

const legacyMarkers = {
  start: '<!-- OPENSMALLWIKI:START -->',
  end: '<!-- OPENSMALLWIKI:END -->',
};

export const instructionBlocks = {
  'AGENTS.md': `${currentMarkers.start}\nWhen repository context is needed, consult the relevant pages under openwiki/ and verify important details against source. Start with openwiki/quickstart.md or openwiki/index.md when available.\n${currentMarkers.end}`,
  'CLAUDE.md': `${currentMarkers.start}\n@AGENTS.md\n${currentMarkers.end}`,
};

export const starterPages = [
  { name: 'index.md', content: '# Wiki\n' },
  { name: 'INSTRUCTIONS.md', content: '# Wiki instructions\n' },
] as const;

export function updateInstructionText({ content, name }: { content: string; name: keyof typeof instructionBlocks }) {
  function findBlock(markers: { start: string; end: string }) {
    const begin = indexOf(content, markers.start);
    const finish = indexOf(content, markers.end);

    return matchBoolean(Option.isNone(begin) && Option.isNone(finish), {
      onTrue: () => Result.succeed(Option.none()),
      onFalse: () =>
        Option.product(begin, finish).pipe(
          Option.filter(
            ([start, end]) =>
              end >= start &&
              !includes(content, markers.start, start + markers.start.length) &&
              !includes(content, markers.end, end + markers.end.length),
          ),
          Result.fromOption(() => InitError.make({ message: `${name} has malformed or duplicate Wiki markers` })),
          Result.map(([start, end]) => Option.some({ begin: start, end: end + markers.end.length })),
        ),
    });
  }

  return Result.gen(function* () {
    const current = yield* findBlock(currentMarkers);
    const legacy = yield* Result.filterOrFail(
      findBlock(legacyMarkers),
      (block) => Option.isNone(current) || Option.isNone(block),
      () => InitError.make({ message: `${name} has conflicting Wiki marker blocks` }),
    );

    return current.pipe(
      Option.orElse(() => legacy),
      Option.match({
        onNone: () => `${content}${content.length > 0 && !endsWith(content, '\n') ? '\n' : ''}${instructionBlocks[name]}\n`,
        onSome: ({ begin, end }) => `${slice(content, 0, begin)}${instructionBlocks[name]}${slice(content, end)}`,
      }),
    );
  });
}
