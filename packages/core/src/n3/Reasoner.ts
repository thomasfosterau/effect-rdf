/**
 * A simple forward-chaining N3 reasoner.
 *
 * Rules are the top-level statements `{ premise } => { conclusion }` (and
 * `{ conclusion } <= { premise }`). The reasoner repeatedly matches every
 * rule premise against the current statements — joining triple patterns with
 * backtracking and evaluating builtins — and adds the instantiated
 * conclusions, until a fixpoint is reached.
 *
 * - Variables (`?x`) and blank nodes in a premise are matched like query
 *   variables; blank nodes that occur only in a conclusion are instantiated
 *   with fresh blank nodes for each distinct set of bindings (so the closure
 *   is finite whenever the rules do not keep inventing new terms).
 * - Rules inferred by other rules are applied too.
 * - A conclusion `false` signals an inconsistency and fails with
 *   `ReasonerError`.
 * - Builtins: a pragmatic subset of `math:` (arithmetic, comparisons,
 *   trigonometry), `string:` (concatenation, comparisons, regular
 *   expressions), `list:` (`in`, `member`, `length`, `first`, `last`, `rest`,
 *   `append`, `iterate`, `memberAt`, `remove`) and `log:` (`equalTo`,
 *   `notEqualTo`, `includes`, `notIncludes`, `conjunction`, `uri`, `dtlit`,
 *   `langlit`, `rawType`, `collectAllIn`, `forAllIn`). Builtins whose inputs
 *   are not yet bound are deferred until the other premise statements have
 *   been matched.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Schema from 'effect/Schema';
import * as Term from '../Term.ts';
import { rdf, xsd } from '../Vocab.ts';
import * as Builtins from './internal/builtins.ts';
import * as Guards from './internal/guards.ts';
import * as Isomorphism from './Isomorphism.ts';
import * as Model from './Model.ts';
import { log } from './Vocab.ts';

/**
 * Reasoning failed: an inconsistency was derived or a limit was exceeded.
 *
 * @since 0.1.0
 * @category errors
 */
export class ReasonerError extends Schema.TaggedError<
  ReasonerError,
  { readonly brand: unique symbol }
>()('N3ReasonerError', {
  message: Schema.String,
}) {}

/**
 * @since 0.1.0
 * @category models
 */
export interface Options {
  /** Maximum number of forward-chaining rounds (default 1000). */
  readonly maxRounds?: number;
  /** Maximum number of statements in the closure (default 1 000 000). */
  readonly maxStatements?: number;
  /** Whether to evaluate builtins (default `true`). */
  readonly builtins?: boolean;
}

/**
 * A rule extracted from a formula.
 *
 * @since 0.1.0
 * @category models
 */
export interface Rule {
  readonly premise: ReadonlyArray<Model.Statement>;
  readonly conclusion: Model.N3Term;
  /** The statement the rule was read from. */
  readonly source: Model.Statement;
}

/**
 * The result of reasoning.
 *
 * @since 0.1.0
 * @category models
 */
export interface Result {
  /** The input statements together with everything inferred. */
  readonly closure: Model.Formula;
  /** Only the newly inferred statements. */
  readonly inferred: Model.Formula;
  /** The number of rounds until the fixpoint was reached. */
  readonly rounds: number;
}

const TRUE_KEY = Term.literal('true', xsd.boolean).key;
const FALSE_KEY = Term.literal('false', xsd.boolean).key;

const noGoals: ReadonlyArray<Model.Statement> = [];

const goalsOf = (n3Term: Model.N3Term): Option.Option<ReadonlyArray<Model.Statement>> =>
  Model.isFormula(n3Term)
    ? Option.some(n3Term.statements)
    : n3Term.key === TRUE_KEY
      ? Option.some(noGoals)
      : Option.none();

/** Premise blank nodes become rule-local variables. */
const BLANK_VAR = '\u0000b:';

/** Blank nodes at the top level of statements (not inside nested formulas). */
const topBlanks = (
  statements: ReadonlyArray<Model.Statement>,
): MutableHashSet.MutableHashSet<string> => {
  const out = MutableHashSet.empty<string>();
  const go = (n3Term: Model.N3Term) => {
    if (Guards.isBlankNode(n3Term)) MutableHashSet.add(out, n3Term.value);
    else if (Model.isCollection(n3Term)) n3Term.items.forEach(go);
  };
  statements.forEach((statement) => {
    go(statement.subject);
    go(statement.predicate);
    go(statement.object);
  });
  return out;
};

/** Replaces the given blank nodes (outside nested formulas) by variables. */
const blanksToVariables = (
  n3Term: Model.N3Term,
  blanks: MutableHashSet.MutableHashSet<string>,
): Model.N3Term =>
  Guards.isBlankNode(n3Term) && MutableHashSet.has(blanks, n3Term.value)
    ? new Term.Variable(BLANK_VAR + n3Term.value)
    : Model.isCollection(n3Term)
      ? new Model.Collection(n3Term.items.map((item) => blanksToVariables(item, blanks)))
      : n3Term;

const statementBlanksToVariables = (
  statement: Model.Statement,
  blanks: MutableHashSet.MutableHashSet<string>,
) =>
  new Model.Statement(
    blanksToVariables(statement.subject, blanks),
    blanksToVariables(statement.predicate, blanks),
    blanksToVariables(statement.object, blanks),
  );

/**
 * Extracts the rules (`=>` and `<=` statements between formulas) of a
 * formula's top level.
 *
 * @since 0.1.0
 * @category rules
 */
export const rules = (formula: Model.Formula): ReadonlyArray<Rule> =>
  Array.getSomes(
    formula.statements.map((statement): Option.Option<Rule> => {
      if (!Guards.isNamedNode(statement.predicate)) return Option.none();
      const forward = statement.predicate.value === log.implies.value;
      const backward = statement.predicate.value === log.isImpliedBy.value;
      if (!forward && !backward) return Option.none();
      const premiseTerm = forward ? statement.subject : statement.object;
      const conclusion = forward ? statement.object : statement.subject;
      return Option.map(goalsOf(premiseTerm), (premise): Rule => {
        // Blank nodes of the premise are query variables, also in the conclusion.
        const blanks = topBlanks(premise);
        return {
          premise: premise.map((part) => statementBlanksToVariables(part, blanks)),
          conclusion: Model.isFormula(conclusion)
            ? new Model.Formula(
                conclusion.statements.map((current) => statementBlanksToVariables(current, blanks)),
              )
            : conclusion,
          source: statement,
        };
      });
    }),
  );

// -----------------------------------------------------------------------------
// Matching
// -----------------------------------------------------------------------------

type Bindings = Builtins.Bindings;

/** The bindings that bind nothing. */
const noBindings: Bindings = new Map<string, Model.N3Term>();

/** `bindings` with `name` bound to `value` (a copy: bindings are shared between solutions). */
const extend = (bindings: Bindings, name: string, value: Model.N3Term): Bindings => {
  const next = new Map(bindings);
  next.set(name, value);
  return next;
};

const noStatements: ReadonlyArray<Model.Statement> = [];

class Store {
  readonly all: Array<Model.Statement> = [];
  readonly keys = MutableHashSet.empty<string>();
  readonly byPredicate = new Map<string, Array<Model.Statement>>();
  constructor(statements: Iterable<Model.Statement> = []) {
    Array.fromIterable(statements).forEach((statement) => this.add(statement));
  }
  has(statement: Model.Statement): boolean {
    return MutableHashSet.has(this.keys, statement.key);
  }
  add(statement: Model.Statement): boolean {
    if (this.has(statement)) return false;
    MutableHashSet.add(this.keys, statement.key);
    this.all.push(statement);
    const key = statement.predicate.key;
    const statements = this.byPredicate.get(key);
    if (statements === undefined) this.byPredicate.set(key, [statement]);
    else statements.push(statement);
    return true;
  }
  /** The statements with the predicate `key`. */
  withPredicate(key: string): ReadonlyArray<Model.Statement> {
    return this.byPredicate.get(key) ?? noStatements;
  }
}

/** The term a variable is bound to, through chains of variables (it recurses once per link). */
const walk = (n3Term: Model.N3Term, bindings: Bindings): Model.N3Term => {
  if (!Guards.isVariable(n3Term)) return n3Term;
  const next = bindings.get(n3Term.value);
  return next === undefined ? n3Term : walk(next, bindings);
};

const resolve = (n3Term: Model.N3Term, bindings: Bindings): Model.N3Term =>
  bindings.size === 0 ? n3Term : Model.substitute(n3Term, bindings);

const unify = (pattern: Model.N3Term, term: Model.N3Term, bindings: Bindings): Array<Bindings> => {
  const n3Term = walk(pattern, bindings);
  if (Guards.isVariable(n3Term)) {
    if (Guards.isVariable(term) && term.value === n3Term.value) return [bindings];
    return [extend(bindings, n3Term.value, term)];
  }
  const currentTerm = Guards.isVariable(term) ? walk(term, bindings) : term;
  if (n3Term instanceof Model.Collection) {
    if (
      !(currentTerm instanceof Model.Collection) ||
      currentTerm.items.length !== n3Term.items.length
    )
      return [];
    return n3Term.items.reduce<Array<Bindings>>(
      (results, item, index) => {
        const other = currentTerm.items[index];
        return other === undefined ? [] : results.flatMap((result) => unify(item, other, result));
      },
      [bindings],
    );
  }
  if (n3Term instanceof Model.Formula) {
    if (
      !(currentTerm instanceof Model.Formula) ||
      currentTerm.statements.length !== n3Term.statements.length
    )
      return [];
    if (Model.isGround(n3Term))
      return n3Term.key === currentTerm.key || Isomorphism.isomorphic(n3Term, currentTerm)
        ? [bindings]
        : [];
    return matchFormula(n3Term.statements, currentTerm.statements, bindings);
  }
  return n3Term.key === currentTerm.key ? [bindings] : [];
};

/** Matches each pattern statement to a distinct statement of `target`. */
const matchFormula = (
  patterns: ReadonlyArray<Model.Statement>,
  target: ReadonlyArray<Model.Statement>,
  bindings: Bindings,
): Array<Bindings> => {
  const out: Array<Bindings> = [];
  const used = new Uint8Array(target.length);
  const go = (index: number, cur: Bindings) => {
    const pattern = patterns[index];
    if (pattern === undefined) {
      out.push(cur);
      return;
    }
    target.forEach((statement, innerIndex) => {
      if (used[innerIndex] === 1) return;
      used[innerIndex] = 1;
      unifyStatement(pattern, statement, cur).forEach((result) => go(index + 1, result));
      used[innerIndex] = 0;
    });
  };
  go(0, bindings);
  return out;
};

const unifyStatement = (
  firstStatement: Model.Statement,
  secondStatement: Model.Statement,
  bindings: Bindings,
): Array<Bindings> =>
  unify(firstStatement.predicate, secondStatement.predicate, bindings)
    .flatMap((result) => unify(firstStatement.subject, secondStatement.subject, result))
    .flatMap((result) => unify(firstStatement.object, secondStatement.object, result));

interface Engine {
  readonly builtins: boolean;
  readonly document: () => Model.Formula;
  readonly conclusion: (formula: Model.Formula) => Model.Formula;
}

const solve = (
  store: Store,
  goals: ReadonlyArray<Model.Statement>,
  other: Bindings,
  engine: Engine,
): Array<Bindings> => {
  const out: Array<Bindings> = [];
  const ctx: Builtins.Context = {
    unify,
    query: (scope, scopeGoals, bindings, builtins) => {
      const blanks = topBlanks(scopeGoals);
      return solve(
        new Store(scope.statements),
        scopeGoals.map((scopeGoal) => statementBlanksToVariables(scopeGoal, blanks)),
        bindings,
        { ...engine, builtins: engine.builtins && builtins },
      );
    },
    document: engine.document,
    conclusion: engine.conclusion,
  };
  const go = (remaining: ReadonlyArray<Model.Statement>, cur: Bindings, deferred: number) => {
    if (!Array.isReadonlyArrayNonEmpty(remaining)) {
      out.push(cur);
      return;
    }
    const [goal, ...rest] = remaining;
    const builtin = engine.builtins
      ? Builtins.builtinFor(walk(goal.predicate, cur))
      : Option.none<Builtins.Builtin>();
    if (Option.isSome(builtin)) {
      const results = builtin.value(
        resolve(goal.subject, cur),
        resolve(goal.object, cur),
        cur,
        ctx,
      );
      if (Option.isNone(results)) {
        // Not ready: try the other goals first (once around the remaining goals).
        if (deferred < remaining.length) go([...rest, goal], cur, deferred + 1);
        return;
      }
      results.value.forEach((bindings) => go(rest, bindings, 0));
      return;
    }
    const predicate = walk(goal.predicate, cur);
    const subject = walk(goal.subject, cur);
    const listPredicate = predicate.key === rdf.first.key || predicate.key === rdf.rest.key;
    if (listPredicate && Guards.isVariable(subject) && deferred < remaining.length) {
      // The subject may become bound to a collection by a later goal.
      go([...rest, goal], cur, deferred + 1);
      return;
    }
    if (
      listPredicate &&
      subject instanceof Model.Collection &&
      Array.isReadonlyArrayNonEmpty(subject.items)
    ) {
      // Collections are lists: answer rdf:first / rdf:rest structurally.
      const value =
        predicate.key === rdf.first.key
          ? subject.items[0]
          : subject.items.length === 1
            ? rdf.nil
            : new Model.Collection(subject.items.slice(1));
      unify(goal.object, value, cur).forEach((bindings) => go(rest, bindings, 0));
      return;
    }
    const candidates = Guards.isVariable(predicate)
      ? store.all
      : store.withPredicate(predicate.key);
    candidates.forEach((candidate) => {
      unifyStatement(goal, candidate, cur).forEach((bindings) => go(rest, bindings, 0));
    });
  };
  go(goals, other, 0);
  return out;
};

// -----------------------------------------------------------------------------
// Forward chaining
// -----------------------------------------------------------------------------

const hash = (text: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
};

class Inconsistency {
  readonly rule: Model.Statement;
  constructor(rule: Model.Statement) {
    this.rule = rule;
  }
}

const instantiate = (rule: Rule, bindings: Bindings): ReadonlyArray<Model.Statement> => {
  const conclusion = walk(rule.conclusion, bindings);
  if (conclusion.key === FALSE_KEY) throw new Inconsistency(rule.source);
  // A conclusion bound through a variable is asserted as it is.
  if (conclusion !== rule.conclusion) {
    return Option.getOrElse(goalsOf(resolve(conclusion, bindings)), () => noGoals);
  }
  const goals = goalsOf(conclusion);
  if (Option.isNone(goals)) return noGoals;
  // Fresh blank nodes depend only on the bindings used by the conclusion.
  const used = MutableHashSet.fromIterable(
    Model.variables(conclusion).map((variable) => variable.value),
  );
  const entries = Array.fromIterable(bindings)
    .filter(([key]) => MutableHashSet.has(used, key))
    .map(([key, value]) => `${key}=${resolve(value, bindings).key}`);
  const signature = Array.sort(entries, Order.String).join('|');
  const fresh = new Map<string, Term.BlankNode>();
  const skolem = (label: string): Term.BlankNode => {
    const known = fresh.get(label);
    if (known !== undefined) return known;
    const node = new Term.BlankNode(`sk${hash(`${rule.source.key}|${signature}|${label}`)}`);
    fresh.set(label, node);
    return node;
  };
  // Blank nodes at the top level of the conclusion are instantiated per
  // firing (before the bindings are applied).
  const top = (n3Term: Model.N3Term): Model.N3Term =>
    Guards.isBlankNode(n3Term)
      ? skolem(n3Term.value)
      : Model.isCollection(n3Term)
        ? new Model.Collection(n3Term.items.map(top))
        : n3Term;
  return goals.value.map(
    (statement) =>
      new Model.Statement(
        resolve(top(statement.subject), bindings),
        resolve(top(statement.predicate), bindings),
        resolve(top(statement.object), bindings),
      ),
  );
};

class LimitExceeded {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

/** Forward chaining to a fixpoint; throws `Inconsistency` / `LimitExceeded`. */
const closureOf = (input: Model.Formula, options?: Options, depth = 0): Result => {
  const maxRounds = options?.maxRounds ?? 1000;
  const maxStatements = options?.maxStatements ?? 1_000_000;
  const store = new Store(input.statements);
  const inferred: Array<Model.Statement> = [];
  // The formula of the store as it stood at the start of the round, made on first use
  let snapshot = Option.none<Model.Formula>();
  const engine: Engine = {
    builtins: options?.builtins ?? true,
    document: () => {
      if (Option.isSome(snapshot)) return snapshot.value;
      const formula = new Model.Formula(store.all);
      snapshot = Option.some(formula);
      return formula;
    },
    conclusion: (formula) => {
      if (depth > 8) throw new LimitExceeded('log:conclusion nested too deeply');
      return closureOf(formula, options, depth + 1).closure;
    },
  };
  let result = Option.none<Result>();
  for (let index = 0; ; index++) {
    const round = index + 1;
    if (round > maxRounds) break;
    snapshot = Option.none();
    const fresh: Array<Model.Statement> = [];
    rules(new Model.Formula(store.all)).forEach((rule) => {
      solve(store, rule.premise, noBindings, engine).forEach((bindings) => {
        instantiate(rule, bindings).forEach((statement) => {
          if (!store.has(statement)) fresh.push(statement);
        });
      });
    });
    let added = 0;
    fresh.forEach((statement) => {
      if (store.add(statement)) {
        inferred.push(statement);
        added++;
      }
    });
    if (store.all.length > maxStatements) {
      throw new LimitExceeded(`Closure exceeds ${maxStatements} statements`);
    }
    if (added > 0) continue;
    result = Option.some({
      closure: new Model.Formula(store.all),
      inferred: new Model.Formula(inferred),
      rounds: round,
    });
    break;
  }
  if (Option.isSome(result)) return result.value;
  throw new LimitExceeded(`No fixpoint after ${maxRounds} rounds`);
};

/**
 * Computes the deductive closure of a formula under its rules.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { N3, Reasoner } from '@thomasfosterau/effect-rdf/n3'
 *
 * const program = Effect.gen(function* () {
 *   const doc = yield* N3.parse(`@prefix : <http://example.org/> .
 *     :socrates a :Man .
 *     { ?x a :Man } => { ?x a :Mortal } .`)
 *   const { inferred } = yield* Reasoner.reason(doc.formula)
 *   return N3.serializeDocument(inferred) // :socrates a :Mortal .
 * })
 * ```
 *
 * @since 0.1.0
 * @category reasoning
 */
export const reason = (
  formula: Model.Formula | Model.Document,
  options?: Options,
): Effect.Effect<Result, ReasonerError> =>
  Effect.sync(() => closureOf(Model.isFormula(formula) ? formula : formula.formula, options)).pipe(
    Effect.catchDefect((entry) =>
      entry instanceof Inconsistency
        ? Effect.fail(
            new ReasonerError({ message: `Inconsistency derived by rule ${entry.rule.key}` }),
          )
        : entry instanceof LimitExceeded
          ? Effect.fail(new ReasonerError({ message: entry.message }))
          : Effect.die(entry),
    ),
    Effect.tap((result) => Effect.annotateCurrentSpan('n3.statements', result.closure.size)),
    Effect.withSpan('Reasoner.reason', {
      attributes: {
        'n3.input.statements': (Model.isFormula(formula) ? formula : formula.formula).size,
      },
    }),
  );

/**
 * Answers a query: all bindings of the variables (and blank nodes) of
 * `pattern` under which every statement of `pattern` holds in `formula`
 * (builtins are evaluated).
 *
 * @since 0.1.0
 * @category reasoning
 */
export const query = (
  formula: Model.Formula,
  pattern: Model.Formula,
): ReadonlyArray<ReadonlyMap<string, Model.N3Term>> => {
  const store = new Store(formula.statements);
  const blanks = topBlanks(pattern.statements);
  const goals = pattern.statements.map((statement) =>
    statementBlanksToVariables(statement, blanks),
  );
  return solve(store, goals, noBindings, {
    builtins: true,
    document: () => formula,
    conclusion: (field) => closureOf(field).closure,
  }).map((bindings) => {
    const answer = new Map<string, Model.N3Term>();
    bindings.forEach((n3Term, key) => {
      if (!key.startsWith(BLANK_VAR)) answer.set(key, resolve(n3Term, bindings));
    });
    return answer;
  });
};
