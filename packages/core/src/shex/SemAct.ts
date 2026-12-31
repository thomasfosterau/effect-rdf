/**
 * Semantic actions: a pluggable `SemActHandler` service consulted by the
 * validator for every semantic action it encounters, and an implementation
 * of the ShEx Test extension (`http://shex.io/extensions/Test/`).
 *
 * Actions whose name no handler recognises are ignored (they succeed), as
 * the ShEx specification recommends.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Term from '../Term.ts';
import type * as ShExJ from './ShExJ.ts';

/**
 * Where a semantic action was found.
 *
 * @since 0.1.0
 * @category models
 */
export type SemActSite =
  | 'start'
  | 'shape'
  | 'tripleExpression'
  | 'tripleConstraint'
  | 'nodeConstraint';

/**
 * The context a semantic action is evaluated in.
 *
 * @since 0.1.0
 * @category models
 */
export interface SemActContext {
  readonly site: SemActSite;
  /** The node being validated (the focus node, or the value node for node constraints). */
  readonly node: Option.Option<Term.Term>;
  /** For triple constraint actions: the matched triple (as written in the data). */
  readonly triple?: Term.Triple;
  /** For shape and triple expression actions: the triples matched. */
  readonly triples?: ReadonlyArray<Term.Triple>;
}

/**
 * Evaluates a semantic action: `Option.some(true)` for success,
 * `Option.some(false)` for failure, `Option.none()` when the action is not
 * handled (it is then ignored).
 *
 * @since 0.1.0
 * @category models
 */
export type Handler = (action: ShExJ.SemAct, context: SemActContext) => Option.Option<boolean>;

/**
 * The semantic action handler used by the validator. Defaults to ignoring
 * every action.
 *
 * @since 0.1.0
 * @category services
 */
export const SemActHandler: Context.Reference<Handler> = Context.Reference<Handler>(
  '@thomasfosterau/effect-rdf/shex/SemActHandler',
  { defaultValue: () => () => Option.none() },
);

/**
 * Builds a handler dispatching on action names. A handler registered for a
 * name ending in `/` or `#` also handles every name it is a prefix of.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make = (
  handlers: Record.ReadonlyRecord<
    string,
    (code: Option.Option<string>, context: SemActContext) => boolean
  >,
): Handler => {
  const prefixes = Array.filter(
    Record.toEntries(handlers),
    ([name]) => name.endsWith('/') || name.endsWith('#'),
  );
  return (action, context) => {
    const exact = handlers[action.name];
    if (exact !== undefined) {
      return Option.some(exact(Option.fromUndefinedOr(action.code), context));
    }
    return Option.map(
      Array.findFirst(prefixes, ([name]) => action.name.startsWith(name)),
      ([, h]) => h(Option.fromUndefinedOr(action.code), context),
    );
  };
};

/**
 * Combines handlers: the first one that handles an action wins.
 *
 * @since 0.1.0
 * @category combinators
 */
export const combine =
  (...handlers: ReadonlyArray<Handler>): Handler =>
  (action, context) =>
    Array.findFirst(handlers, (h) => h(action, context));

/**
 * Supplies code for actions written without code (`%<name>%`), e.g. from an
 * external semantic actions file. Actions are matched by name.
 *
 * @since 0.1.0
 * @category combinators
 */
export const withExternalCode =
  (handler: Handler, external: ReadonlyArray<ShExJ.SemAct>): Handler =>
  (action, context) => {
    if (action.code === undefined) {
      const ext = external.find(
        (semAct) => semAct.name === action.name && semAct.code !== undefined,
      );
      if (ext !== undefined) return handler(ext, context);
    }
    return handler(action, context);
  };

/**
 * A layer providing a handler.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer = (handler: Handler): Layer.Layer<never> =>
  Layer.succeed(SemActHandler, handler);

// -----------------------------------------------------------------------------
// The Test extension
// -----------------------------------------------------------------------------

/**
 * The namespace of the ShEx Test extension.
 *
 * @since 0.1.0
 * @category constants
 */
export const testExtensionIri = 'http://shex.io/extensions/Test/';

const termText = (term: Term.Term): string =>
  Term.isLiteral(term)
    ? term.language !== ''
      ? `"${term.value}"@${term.language}`
      : term.datatype.value === 'http://www.w3.org/2001/XMLSchema#string'
        ? term.value
        : `"${term.value}"^^${term.datatype.value}`
    : Term.isResource(term)
      ? term.value
      : term.key;

const unescapeBackslashes = (text: string) => text.replace(/\\(.)/gs, '$1');

/**
 * The ShEx Test extension: `print(s|p|o|n|"text")` records a line and
 * succeeds, `fail(...)` records a line and fails. The `onPrint` callback
 * receives each line together with the action name.
 *
 * @since 0.1.0
 * @category test extension
 */
export const testExtension = (
  onPrint: (line: string, name: string) => void = () => {},
): Handler => {
  const re =
    /^\s*(print|fail|p)\s*\(\s*(?:([spon])|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*\)\s*$/s;
  return (action, context) => {
    if (!action.name.startsWith(testExtensionIri)) return Option.none();
    if (action.code === undefined) return Option.some(true);
    const match = re.exec(action.code);
    if (match === null) return Option.some(true);
    const [, fn, value, dq, sq] = match;
    let line: string;
    if (value !== undefined) {
      const triple = context.triple;
      const orNode = (pick: Option.Option<Term.Term>): Option.Option<Term.Term> =>
        Option.orElse(pick, () => context.node);
      line = Option.match(
        value === 's'
          ? orNode(Option.fromUndefinedOr(triple?.subject))
          : value === 'p'
            ? Option.fromUndefinedOr(triple?.predicate)
            : value === 'o'
              ? orNode(Option.fromUndefinedOr(triple?.object))
              : context.node,
        { onNone: () => '', onSome: termText },
      );
    } else line = unescapeBackslashes(dq ?? sq ?? '');
    onPrint(line, action.name);
    return Option.some(fn !== 'fail');
  };
};
