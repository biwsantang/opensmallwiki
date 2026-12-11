import { systemError } from 'effect/PlatformError';
import { describe, expect, it } from 'vitest';
import { errorMessage, originalPlatformError } from '../platform-error.js';

describe('originalPlatformError', () => {
  it('preserves the original value when no platform cause is available', () => {
    // oxlint-disable-next-line arch/code-constructor -- Verify an untagged host Error is returned as-is.
    const value = new Error('host error');
    expect(originalPlatformError(value)).toBe(value);

    const platformError = systemError({
      _tag: 'Unknown',
      module: 'FileSystem',
      method: 'readFile',
      pathOrDescriptor: '/file',
    });

    expect(originalPlatformError(platformError)).toBe(platformError);
  });

  it('returns the platform cause without altering its identity', () => {
    // oxlint-disable-next-line arch/code-constructor -- Verify the native cause is returned as-is.
    const cause = new Error('permission denied');

    const platformError = systemError({
      _tag: 'Unknown',
      module: 'FileSystem',
      method: 'readFile',
      pathOrDescriptor: '/file',
      cause,
    });

    expect(originalPlatformError(platformError)).toBe(cause);
  });

  it('preserves cause getter access when unwrapping a platform error', () => {
    // oxlint-disable-next-line arch/code-constructor -- Simulate successive native causes from one getter.
    const first = new Error('first');
    // oxlint-disable-next-line arch/code-constructor -- Check that the second native cause is returned as-is.
    const second = new Error('second');

    const platformError = systemError({
      _tag: 'Unknown',
      module: 'FileSystem',
      method: 'readFile',
      pathOrDescriptor: '/file',
    });

    let reads = 0;
    Object.defineProperty(platformError, 'cause', {
      get: () => (++reads === 1 ? first : second),
    });
    expect(originalPlatformError(platformError)).toBe(second);
    expect(reads).toBe(2);
  });
});

describe('errorMessage', () => {
  it('retains inherited, array and getter message behavior', () => {
    const inherited = {};
    Object.setPrototypeOf(inherited, { message: 'inherited' });
    expect(errorMessage(inherited)).toBe('inherited');

    const array = Object.assign([], { message: 'array' });
    expect(errorMessage(array)).toBe('array');

    let reads = 0;

    const value = {
      get message() {
        return ++reads === 1 ? 'first' : 'second';
      },
    };

    expect(errorMessage(value)).toBe('second');
    expect(reads).toBe(2);
    expect(errorMessage(null)).toBeUndefined();
    expect(errorMessage({ message: 123 })).toBeUndefined();
  });
});
