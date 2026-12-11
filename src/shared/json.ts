import { Effect } from "effect"
import { isString } from "effect/Predicate"
import { Literals, TaggedError } from "effect/Schema"
import { slice } from "effect/String"
import { readProperty } from "./property.js"

export class JsonPropertyError extends TaggedError<
  JsonPropertyError,
  { readonly brand: unique symbol }
>()("JsonPropertyError", {
  message: Literals(["Invalid JSON property", "Duplicate JSON property"]),
}) {}

export function parseUniqueJson(text: string): unknown {
  const result: unknown = JSON.parse(text)
  const objectKeys: Array<Set<string>> = []
  const keySeparator = /[ \t\r\n]*:/uy

  for (let i = 0; i < text.length; i++) {
    switch (text[i]) {
      case '"': {
        const start = i
        while (++i < text.length && text[i] !== '"') {
          i += text[i] === "\\" ? 1 : 0
        }

        const names = objectKeys.at(-1)
        keySeparator.lastIndex = i + 1
        if (names === undefined || !keySeparator.test(text)) {
          break
        }

        const name: unknown = JSON.parse(slice(text, start, i + 1))
        if (!isString(name)) {
          throw JsonPropertyError.make({ message: "Invalid JSON property" })
        }
        if (names.has(name)) {
          throw JsonPropertyError.make({ message: "Duplicate JSON property" })
        }
        names.add(name)
        break
      }
      case "{":
        objectKeys.push(new Set())
        break
      case "}":
        objectKeys.pop()
        break
    }
  }

  return result
}

export const parseJsonEffect = (text: string) =>
  Effect.try({
    try: () => parseUniqueJson(text),
    catch: (cause) => cause,
  })

export const parsePackageVersion = (text: string): unknown =>
  readProperty({ source: JSON.parse(text), key: "version" })
