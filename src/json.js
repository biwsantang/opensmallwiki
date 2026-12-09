// JSON.parse alone silently accepts duplicate object keys. Detect them before
// trusting Claims or decisions, including names spelled with escapes.
export function parseJson(text) {
  const result = JSON.parse(text)
  const stack = []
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
        const name = JSON.parse(text.slice(start, i + 1))
        if (scope.names.has(name)) throw new Error("Duplicate JSON property")
        scope.names.add(name)
        scope.key = false
      }
    } else if (ch === "{") stack.push({ key: true, names: new Set() })
    else if (ch === "[") stack.push(null)
    else if (ch === "}" || ch === "]") stack.pop()
    else if (ch === "," && stack.at(-1)) stack.at(-1).key = true
  }
  return result
}
