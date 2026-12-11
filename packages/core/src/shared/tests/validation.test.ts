import { assert, it } from 'vitest';
import { formatPropertyValue } from '../property.js';
import {
  claimText,
  containsAsciiControl,
  hasOnlyKeys,
  isRecord,
  nonemptyText,
} from '../validation.js';

it('formats property values with the same coercion as interpolation', () => {
  const value = {
    [Symbol.toPrimitive](hint: string) {
      assert.strictEqual(hint, 'string');
      return 'property text';
    },
  };

  assert.strictEqual(formatPropertyValue(value), 'property text');
  assert.strictEqual(formatPropertyValue(undefined), 'undefined');
  assert.throws(
    () => formatPropertyValue(Symbol('not displayable')),
    TypeError,
    'Cannot convert a Symbol value to a string',
  );
});

it('preserves the distinct Claim and metadata text rules', () => {
  const cases = [
    [undefined, false, false],
    [null, false, false],
    [0, false, false],
    ['', false, false],
    [' ', false, false],
    ['a', true, true],
    [' a ', false, true],
    ['a\nb', false, true],
    ['a\u007fb', false, true],
    ['a\u0080b', true, true],
    ['a\u0085b', true, true],
    ['a\u009fb', true, true],
    ['\u00a0', false, false],
    ['\ufeff', false, false],
    ['\u2028a', false, true],
    ['\u200b', true, true],
    ['é', true, true],
    ['🚀', true, true],
  ] as const;

  for (const [value, expectedClaim, expectedNonempty] of cases) {
    assert.equal(claimText(value), expectedClaim);
    assert.equal(nonemptyText(value), expectedNonempty);
  }

  for (let code = 0; code < 128; code++) {
    const value = `a${String.fromCharCode(code)}b`;
    const hasControl = code < 32 || code === 127;
    assert.equal(containsAsciiControl({ value }), hasControl, `ASCII ${code}`);
    assert.equal(claimText(value), !hasControl, `ASCII ${code}`);
  }
});

it('checks allowed keys without reading unexpected values', () => {
  const unexpected = Object.defineProperty({}, 'unexpected', {
    enumerable: true,
    get() {
      assert.fail('unexpected property was read');
    },
  });

  const cases = [
    [null, false, false],
    [[], false, false],
    [Object.freeze([1]), false, false],
    [new Proxy([], {}), false, false],
    [{ 0: 'array-like', length: 1 }, true, false],
    [() => undefined, false, false],
    [{}, true, true],
    [{ id: 'one' }, true, true],
    [{ extra: true }, true, false],
    // oxlint-disable-next-line effecttsgo/global-date -- A native Date is part of the object classification contract.
    [new Date(0), true, true],
    [Object.create(null), true, true],
    [{ [Symbol('ignored')]: true }, true, true],
    [unexpected, true, false],
  ] as const;

  for (const [value, expectedRecord, expectedKeys] of cases) {
    assert.equal(isRecord(value), expectedRecord);
    assert.equal(hasOnlyKeys({ allowed: ['id'] })(value), expectedKeys);
  }

  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  assert.throws(() => isRecord(revoked.proxy), /Type guard adapter can only return false for schema issues/u);
});
