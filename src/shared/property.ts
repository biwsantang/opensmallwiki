import { isNullish } from "effect/Predicate"

export function readProperty({
  source,
  key,
}: {
  source: unknown
  key: string
}): unknown {
  if (isNullish(source)) {
    throw new TypeError(
      `Cannot read properties of ${source} (reading '${key}')`,
    )
  }
  return Reflect.get(new Object(source), key, source)
}
