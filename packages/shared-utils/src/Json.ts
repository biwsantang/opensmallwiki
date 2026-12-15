import { match as matchBoolean } from 'effect/Boolean';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import { isString } from 'effect/Predicate';
import * as Result from 'effect/Result';
import {
  decodeEffect,
  decodeResult,
  encodeEffect,
  fromJsonString,
  Literal,
  SchemaError,
  TaggedError,
  String as Text,
  Unknown,
} from 'effect/Schema';
import { parseJson, run } from 'effect/SchemaGetter';
import { includes, slice } from 'effect/String';
import { readProperty } from './Property.js';
import { decodeUtf8 } from './Utf8.js';

export class JsonPropertyError extends TaggedError<JsonPropertyError, { readonly brand: unique symbol }>()('JsonPropertyError', {
  message: Literal('Duplicate JSON property'),
}) {}

export class JsonParseFailure extends TaggedError<JsonParseFailure, { readonly brand: unique symbol }>()('JsonParseFailure', {
  cause: Unknown,
}) {}

const decodeJsonText = decodeEffect(fromJsonString(Unknown));
const readJsonValue = parseJson<string>();
const parsePropertyName = decodeResult(fromJsonString(Text));

export const parseJsonText = Effect.fn('parseJsonText')(({ text }: { text: string }) => decodeJsonText(text));

export const serializeJsonText = Effect.fn('serializeJsonText')(encodeEffect(fromJsonString(Unknown)));

export const serializeIndentedJsonText = Effect.fn('serializeIndentedJsonText')(encodeEffect(fromJsonString(Unknown, { space: 2 })));

function recordProperty({ names, spelling }: { names: Set<string>; spelling: string }) {
  const recordName = (key: string) =>
    matchBoolean(names.has(key), {
      onTrue: () => JsonPropertyError.make({ message: 'Duplicate JSON property' }),
      onFalse: () => {
        names.add(key);
      },
    });

  return matchBoolean(includes(spelling, '\\'), {
    onTrue: () =>
      Result.match(parsePropertyName(spelling), {
        onSuccess: recordName,
        onFailure: (error): SchemaError => error,
      }),
    onFalse: () => recordName(slice(spelling, 1, -1)),
  });
}

function checkUniqueProperties({ text }: { text: string }) {
  const objectKeys: Set<string>[] = [];
  const keySeparator = /[ \t\r\n]*:/uy;
  const tokens = /[{}]|"[^"\\]*(?:\\[\s\S][^"\\]*)*"/gu;

  const visitToken = Match.type<RegExpExecArray>().pipe(
    Match.when(
      (token) => token[0] === '{',
      () => {
        objectKeys.push(new Set());
      },
    ),
    Match.when(
      (token) => token[0] === '}',
      () => {
        objectKeys.pop();
      },
    ),
    Match.orElse((token) => {
      const spelling = token[0];
      const names = objectKeys.at(-1);
      keySeparator.lastIndex = token.index + spelling.length;

      return names === undefined || !keySeparator.test(text) ? undefined : recordProperty({ names, spelling });
    }),
  );

  let token = tokens.exec(text);
  let failure: ReturnType<typeof visitToken> = undefined;

  while (token !== null && failure === undefined) {
    failure = visitToken(token);
    token = failure === undefined ? tokens.exec(text) : null;
  }

  return failure;
}

export const parseUniqueJson = Effect.fn('parseUniqueJson')(function* ({ text }: { text: string }) {
  const value = yield* readJsonValue.pipe(
    run(Option.some(text), {}),
    Effect.mapError((issue) => new SchemaError(issue)),
  );

  const failure = checkUniqueProperties({ text });
  return failure === undefined ? Option.getOrThrow(value) : yield* failure;
});

export const decodeJsonEffect = Effect.fn('decodeJson')(function* ({ input }: { input: string | Uint8Array }) {
  const text = yield* Match.value(input).pipe(
    Match.when(isString, (decoded) => Effect.succeed(decoded)),
    Match.orElse((bytes) =>
      Effect.try({
        try: () => decodeUtf8({ bytes, bom: 'preserve' }),
        catch: (cause) => JsonParseFailure.make({ cause }),
      }),
    ),
  );

  return yield* parseUniqueJson({ text }).pipe(Effect.mapError((cause) => JsonParseFailure.make({ cause })));
});

export const parseJsonEffect = Effect.fn('parseJson')(function* ({ text }: { text: string }) {
  return yield* decodeJsonEffect({ input: text });
});

export const parsePackageVersion = Effect.fn('parsePackageVersion')(function* ({ text }: { text: string }) {
  const source = yield* decodeJsonText(text).pipe(Effect.mapError((cause) => JsonParseFailure.make({ cause })));

  return yield* Effect.try({
    try: () =>
      readProperty({
        source,
        key: 'version',
        required: true,
      }),
    catch: (cause) => JsonParseFailure.make({ cause }),
  });
});
