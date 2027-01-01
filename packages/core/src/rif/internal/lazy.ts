/**
 * A table made when it is first asked for. One made while its module loads
 * would be kept by every bundle, as a bundler can't tell that making it has no
 * effect.
 *
 * @internal
 */
import * as Option from 'effect/Option';

/** @internal */
export const lazy = <A>(make: () => A): (() => A) => {
  let made: Option.Option<A> = Option.none();
  return () => {
    if (Option.isSome(made)) return made.value;
    const value = make();
    made = Option.some(value);
    return value;
  };
};
