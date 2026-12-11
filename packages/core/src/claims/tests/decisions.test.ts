import { assert, it } from 'vitest';
import { validDecisions } from '../decisions.js';

it('preserves decision shape validation including unknown and inherited keys', () => {
  const unexpected = Object.defineProperty({ extra: true }, 'claims', {
    enumerable: true,
    get() {
      assert.fail('read a Claim decision before checking its keys');
    },
  });

  const cases = [
    [null, false],
    [[], false],
    [{}, true],
    [{ claims: undefined }, true],
    [{ claims: [] }, true],
    [
      { claims: [null], confirmedClaimIds: ['one'], retractedClaimIds: [] },
      true,
    ],
    [{ claims: 'not an array' }, false],
    [{ claims: null }, false],
    [{ extra: true }, false],
    [{ [Symbol('ignored')]: true }, true],
    [Object.create({ claims: [] }), true],
    [Object.create({ claims: 'invalid' }), false],
    [unexpected, false],
  ] as const;

  for (const [value, expected] of cases) {
    assert.equal(validDecisions(value), expected);
  }
});
