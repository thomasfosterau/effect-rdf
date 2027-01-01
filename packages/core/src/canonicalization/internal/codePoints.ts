import * as Array from 'effect/Array';
import * as Order from 'effect/Order';

/** Moves the surrogates above U+E000 to U+FFFF, where the code points they encode sort. */
const rank = (unit: number): number =>
  unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit;

/**
 * Unicode code point order. JavaScript's `<` compares UTF-16 code units,
 * which puts U+10000 and above before U+E000 to U+FFFF.
 *
 * @internal
 */
export const compareCodePoints: Order.Order<string> = Order.make((left, right) => {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const first = left.charCodeAt(index);
    const second = right.charCodeAt(index);
    if (first !== second) return rank(first) < rank(second) ? -1 : 1;
  }
  return Order.Number(left.length, right.length);
});

const SURROGATE = /[\ud800-\udfff]/;

/**
 * Strings sorted in code point order. Code unit order is the same order
 * unless a string holds a surrogate, and is what an argument-less `sort`
 * uses, several times faster than one with a comparator.
 *
 * @internal
 */
export const sortCodePoints = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  values.some((value) => SURROGATE.test(value))
    ? Array.sort(values, compareCodePoints)
    : values.toSorted();
