import { Match, Option } from "effect"
import { isSymbol } from "effect/Predicate"
import type { Unknown } from "effect/Schema"

export const formatPropertyValue = Match.type().pipe(
  Match.when(isSymbol, () => {
    throw new TypeError("Cannot convert a Symbol value to a string")
  }),
  Match.orElse(String),
)

export function readProperty({
  source,
  key,
  required = false,
}: {
  source: typeof Unknown.Type
  key: string
  required?: boolean
}) {
  const fields: Partial<Record<string, typeof Unknown.Type>> | undefined =
    required
      ? Option.getOrThrowWith(
          Option.fromNullishOr(source),
          () =>
            new TypeError(
              `Cannot read properties of ${source === null ? "null" : "undefined"} (reading '${key}')`,
            ),
        )
      : (source ?? undefined)
  return fields?.[key]
}
