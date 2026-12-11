import { contains, every } from "effect/Array"
import { isObject } from "effect/Predicate"
import { keys } from "effect/Record"
import {
  is,
  makeFilter,
  ObjectKeyword,
  refine,
  String as StringSchema,
} from "effect/Schema"
import { toLowerCase, trim } from "effect/String"

const structuralPages = ["index.md", "log.md", "instructions.md"]

const asciiControl = /(?=\p{ASCII})\p{Cc}/u

export const claimText = is(
  StringSchema.check(
    makeFilter(
      (value) =>
        value.length > 0 &&
        trim(value) === value &&
        !containsAsciiControl(value),
    ),
  ),
)

const nonemptyTextSchema = StringSchema.check(
  makeFilter((value) => trim(value).length > 0),
)
export const nonemptyText = is(nonemptyTextSchema)

const objectRecordSchema = ObjectKeyword.pipe(refine(isObject))
export const isRecord = is(objectRecordSchema)

export const isStructuralPage = (filename: string): boolean =>
  contains(structuralPages, toLowerCase(filename))

export const containsAsciiControl = (value: string): boolean =>
  asciiControl.test(value)

export const hasOnlyKeys = <const Key extends string>(
  value: unknown,
  allowed: ReadonlyArray<Key>,
): value is Partial<Record<Key, unknown>> => {
  const allowedKeys: ReadonlyArray<string> = allowed
  return (
    isRecord(value) && every(keys(value), (key) => allowedKeys.includes(key))
  )
}
