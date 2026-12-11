import { contains, every } from 'effect/Array';
import { compose, isObject } from 'effect/Predicate';
import { keys } from 'effect/Record';
import {
  is,
  makeFilter,
  ObjectKeyword,
  refine,
  String as StringSchema,
} from 'effect/Schema';
import { toLowerCase, trim } from 'effect/String';
import type { Refinement } from 'effect/Predicate';

const structuralPages = ['index.md', 'log.md', 'instructions.md'];

const asciiControl = /(?=\p{ASCII})\p{Cc}/u;

const claimTextFilter = makeFilter((value: string) => value.length > 0 && trim(value) === value && !containsAsciiControl({ value }),
);

export const claimText = is(StringSchema.check(claimTextFilter));

const nonemptyTextFilter = makeFilter((value: string) => trim(value).length > 0);

export const nonemptyText = is(StringSchema.check(nonemptyTextFilter));

export const objectRecordSchema = ObjectKeyword.pipe(refine(isObject));
export const isRecord = is(objectRecordSchema);

export const isStructuralPage = ({ filename }: { filename: string }): boolean => contains(structuralPages, toLowerCase(filename));

export const containsAsciiControl = ({ value }: { value: string }): boolean => asciiControl.test(value);

export const hasOnlyKeys = ({ allowed }: { allowed: readonly string[] }) =>
  compose<Refinement.In<typeof isRecord>, Refinement.Out<typeof isRecord>>(
    isRecord,
    (value) => every(keys(value), (key) => allowed.includes(key)),
  );
