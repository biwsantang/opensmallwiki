import { Effect } from "effect"

// JSON.parse alone silently accepts duplicate keys, including escaped names.
function parseUniqueJson(text: string): unknown {
  const result: unknown = JSON.parse(text)
  const stack: ({ key: boolean; names: Set<string> } | null)[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      const start = i++
      for (; i < text.length; i++) {
        if (text[i] === "\\") i++
        else if (text[i] === '"') break
      }
      const scope = stack.at(-1)
      if (scope?.key) {
        const name: string = JSON.parse(text.slice(start, i + 1))
        if (scope.names.has(name)) throw new Error("Duplicate JSON property")
        scope.names.add(name)
        scope.key = false
      }
    } else if (ch === "{") stack.push({ key: true, names: new Set() })
    else if (ch === "[") stack.push(null)
    else if (ch === "}" || ch === "]") stack.pop()
    else if (ch === ",") {
      const scope = stack.at(-1)
      if (scope) scope.key = true
    }
  }
  return result
}

export const parseJsonEffect = (text: string) =>
  Effect.try({ try: () => parseUniqueJson(text), catch: (error) => error })

// Preserve original JSON.parse errors at the temporary JS boundary.
export function runParseJson(text: string): unknown {
  const result = Effect.runSync(
    parseJsonEffect(text).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    ),
  )
  if (!result.ok) throw result.error
  return result.value
}
