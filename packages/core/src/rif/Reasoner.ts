/**
 * Reasoning with RIF Core rules: everything that follows from a combination of
 * documents and graphs is worked out once, by applying the rules until
 * nothing new does, and can then be asked about.
 *
 * @since 0.9.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as Dataset from '../Dataset.ts';
import type * as Term from '../Term.ts';
import type { Combination } from './Combination.ts';
import { type Formula, RifError } from './Document.ts';
import { Rejected } from './internal/compiler.ts';
import { Budget, type Solution, solve } from './internal/engine.ts';
import { Knowledge } from './internal/knowledge.ts';
import { LimitExceeded, type Value, type Values } from './internal/values.ts';

/**
 * Reasoning was given up at one of the limits in `Options`, or because a rule
 * made a number or a string that is too long.
 *
 * @since 0.9.0
 * @category errors
 */
export class RifLimitError extends Schema.TaggedError<
  RifLimitError,
  { readonly brand: unique symbol }
>()('RifLimitError', { message: Schema.String }) {}

/**
 * @since 0.9.0
 * @category models
 */
export interface Options {
  /**
   * How many facts there can be, those given included. Rules that compute new
   * values can go on making facts without end, as `p(x + 1) :- p(x)` does.
   * Defaults to 1,000,000.
   */
  readonly maxFacts?: number;
  /**
   * How much work to put into applying the rules, and into each question
   * asked after that. Defaults to 50,000,000 steps, some seconds.
   */
  readonly maxSteps?: number;
  /**
   * What to do with a graph that is imported under an OWL profile. It is
   * rejected unless this is `rdfs`, which reads it under RDFS instead. Answers
   * then miss what only OWL entails, and can have what OWL does not: under
   * RDFS a rule also sees the ontology's annotations and declarations.
   */
  readonly owlProfiles?: 'reject' | 'rdfs';
}

/**
 * What a variable stands for: a term, or a list of them.
 *
 * @since 0.9.0
 * @category models
 */
export type Answer = Term.GroundTerm | ReadonlyArray<Answer>;

/**
 * @since 0.9.0
 * @category models
 */
export interface Reasoner {
  /**
   * The triples that follow from the combination and that its graphs don't
   * state, in the default graph. A `rif:local` constant is a blank node in
   * them, as is a list a rule made. What RDF has no triple for, such as one
   * with a literal for its subject, is left out.
   */
  readonly inferred: Dataset.Dataset;
  /**
   * Whether a condition holds. Its free variables are taken as existential,
   * and its `rif:local` constants are its own, so none is in the combination.
   */
  readonly entails: (condition: Formula) => Effect.Effect<boolean, RifError | RifLimitError>;
  /** The values of a condition's free variables for which it holds. */
  readonly solutions: (
    condition: Formula,
  ) => Effect.Effect<ReadonlyArray<Readonly<Record<string, Answer>>>, RifError | RifLimitError>;
}

const MAX_FACTS = 1_000_000;

const MAX_STEPS = 50_000_000;

const attempt = <A>(run: () => A): Effect.Effect<A, RifError | RifLimitError> =>
  Effect.suspend(() =>
    Effect.fromResult(
      Result.try({
        try: run,
        catch: (cause) => {
          if (cause instanceof Rejected) return new RifError({ message: cause.message });
          if (cause instanceof LimitExceeded) return new RifLimitError({ message: cause.message });
          throw cause;
        },
      }),
    ),
  );

/** Runs work that is done in slices, letting other fibers run between them. */
const finish = <A>(work: Iterator<void, A>): Effect.Effect<A, RifError | RifLimitError> =>
  Effect.flatMap(
    attempt(() => work.next()),
    (slice) =>
      slice.done === true
        ? Effect.succeed(slice.value)
        : Effect.flatMap(Effect.yieldNow, () => finish(work)),
  );

const knowledgeOf = (combination: Combination, options: Options) =>
  attempt(
    () =>
      new Knowledge(combination, {
        maxFacts: options.maxFacts ?? MAX_FACTS,
        owlAsRdfs: options.owlProfiles === 'rdfs',
      }),
  );

const answerOf = (values: Values, value: Value): Answer => {
  // A list whose tail is not one is only known by its node.
  return Option.match(values.items(value), {
    onNone: () => values.term(value),
    onSome: Array.map((item) => answerOf(values, item)),
  });
};

/**
 * Works out everything that follows from a combination.
 *
 * It fails with a `RifError` for what RIF says to reject: a rule that is not
 * safe, a constant that is used in two ways, a graph with literals that RIF
 * writes otherwise, or a profile that is not supported.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { Combination, Reasoner, RifXml } from '@thomasfosterau/effect-rdf/rif'
 *
 * const program = Effect.fn(function* (rules: string, question: string) {
 *   const document = yield* RifXml.parse(rules)
 *   const reasoner = yield* Reasoner.make(yield* Combination.make([document]))
 *   return yield* reasoner.entails(yield* RifXml.parseFormula(question))
 * })
 * ```
 *
 * @since 0.9.0
 * @category constructors
 */
export const make = (
  combination: Combination,
  options: Options = {},
): Effect.Effect<Reasoner, RifError | RifLimitError> =>
  Effect.gen(function* () {
    const maxSteps = options.maxSteps ?? MAX_STEPS;
    const knowledge = yield* knowledgeOf(combination, options);
    yield* finish(knowledge.saturate(new Budget(maxSteps)));
    const { values } = knowledge;

    /** Passes on the solutions of a condition until `found` returns false. */
    const ask = (
      condition: Formula,
      found: (row: Solution, names: ReadonlyArray<readonly [string, number]>) => boolean,
    ) =>
      Effect.flatMap(
        attempt(() => knowledge.question(condition)),
        ({ plans, names }) => {
          const budget = new Budget(maxSteps);
          let isOver = false;
          return Effect.forEach(
            plans,
            ({ steps }) =>
              Effect.suspend(() =>
                isOver
                  ? Effect.void
                  : finish(
                      solve(steps, values, budget, (row) => {
                        isOver = !found(row, names);
                        return !isOver;
                      }),
                    ),
              ),
            { concurrency: 1, discard: true },
          );
        },
      );

    return {
      inferred: knowledge.inferred(),
      entails: (condition) =>
        Effect.suspend(() => {
          let holds = false;
          return Effect.map(
            ask(condition, () => {
              holds = true;
              return false;
            }),
            () => holds,
          );
        }),
      solutions: (condition) =>
        Effect.suspend(() => {
          const solutions = new Map<string, Readonly<Record<string, Answer>>>();
          return Effect.map(
            ask(condition, (row, names) => {
              const bound = Array.flatMap(names, ([name, variable]) => {
                const value = row[variable];
                return value === undefined ? [] : [[name, value] as const];
              });
              const key = bound.map(([, { id }]) => id).join();
              if (!solutions.has(key))
                solutions.set(
                  key,
                  Record.fromEntries(
                    bound.map(([name, value]) => [name, answerOf(values, value)] as const),
                  ),
                );
              return true;
            }),
            () => [...solutions.values()],
          );
        }),
    };
  });

/**
 * Whether a combination entails a condition, as `Reasoner.entails` says it
 * does. This answers as soon as the condition holds, so it can also say yes
 * where the rules go on for ever. Use `make` to ask more than one question.
 *
 * @since 0.9.0
 * @category reasoning
 */
export const entails = (
  combination: Combination,
  condition: Formula,
  options: Options = {},
): Effect.Effect<boolean, RifError | RifLimitError> =>
  Effect.gen(function* () {
    const knowledge = yield* knowledgeOf(combination, options);
    const { clauses } = yield* attempt(() => knowledge.question(condition));
    return yield* finish(knowledge.saturate(new Budget(options.maxSteps ?? MAX_STEPS), clauses));
  });
