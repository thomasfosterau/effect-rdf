import * as Arr from 'effect/Array';
import * as Order from 'effect/Order';

const fastest = (run: () => void): number =>
  Arr.reduce(
    Arr.makeBy(3, () => {
      const start = performance.now();
      run();
      return performance.now() - start;
    }),
    Number.POSITIVE_INFINITY,
    Order.min(Order.Number),
  );

/**
 * How much longer `run(8 * n)` takes than `run(n)`, each timed as the fastest of three runs.
 * Linear work gives about 8 and quadratic about 64, on a slow runner as on a fast one, so a
 * test asserts the ratio rather than an absolute budget. Pick `n` so `run(n)` takes a few
 * milliseconds: below that, timer resolution dominates.
 */
export const growth = (run: (n: number) => void, n: number): number => {
  run(n); // warm the JIT
  return (
    fastest(() => run(8 * n)) /
    Math.max(
      fastest(() => run(n)),
      0.5,
    )
  );
};

/** Linear (or n log n) growth stays under this ratio; quadratic is about 64. */
export const LINEAR = 24;
