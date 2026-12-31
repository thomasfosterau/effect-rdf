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
