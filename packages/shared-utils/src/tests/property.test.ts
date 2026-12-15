import { assert, it } from 'vitest';
import { formatPropertyValue } from '../Property.js';

it('formats property values with the same coercion as interpolation', () => {
  const value = {
    [Symbol.toPrimitive](hint: string) {
      assert.strictEqual(hint, 'string');
      return 'property text';
    },
  };

  assert.strictEqual(formatPropertyValue(value), 'property text');
  assert.strictEqual(formatPropertyValue(undefined), 'undefined');
  assert.throws(() => formatPropertyValue(Symbol('not displayable')), TypeError, 'Cannot convert a Symbol value to a string');
});
