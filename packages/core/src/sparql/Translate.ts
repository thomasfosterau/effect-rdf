/**
 * Translation of the SPARQL AST to the SPARQL algebra, following SPARQL 1.1
 * §18.2 (with the SPARQL 1.2 clarifications): blank nodes become fresh
 * internal variables, property paths are expanded to triple patterns where
 * possible, filters apply to their whole group, `OPTIONAL { … FILTER }`
 * becomes a `LeftJoin` with a condition, and grouping, aggregation,
 * `HAVING`, `VALUES`, select expressions and solution modifiers are applied
 * at the query level. The empty-BGP simplification is applied after the
 * whole translation (the "preferred reading" of the specification).
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Match from 'effect/Match';
import * as Predicate from 'effect/Predicate';
import * as Term from '../Term.ts';
import * as Algebra from './Algebra.ts';
import * as Ast from './Ast.ts';
import * as Bindings from './Bindings.ts';
import * as StringMap from './internal/stringMap.ts';

/** Variable names, as a string set. */
type Names = ReadonlyMap<string, true>;

class Translator {
  private counter = 0;

  fresh(kind: string): Term.Variable {
    return Algebra.internalVariable(`${kind}${this.counter++}`);
  }

  // --- terms ----------------------------------------------------------------

  termPattern(termPattern: Ast.TermPattern): Ast.TermPattern {
    return Match.value(termPattern).pipe(
      Match.tag('BlankNode', (blankNode): Ast.TermPattern =>
        Algebra.internalVariable(`b:${blankNode.value}`),
      ),
      Match.tag('Triple', (triple) =>
        Term.triple<any, any, any>(
          this.termPattern(triple.subject),
          this.termPattern(triple.predicate),
          this.termPattern(triple.object),
        ),
      ),
      Match.orElse((item) => item),
    );
  }

  // --- graph patterns -------------------------------------------------------

  /** Translates a group graph pattern (without simplification). */
  group(groupPattern: Ast.GroupPattern): Algebra.Operation {
    const filters: Array<Ast.Expression> = [];
    // Merge adjacent triple blocks (filters do not separate BGPs).
    const elements: Array<Ast.Pattern> = [];
    groupPattern.patterns.forEach((pattern) => {
      if (Predicate.isTagged(pattern, 'Filter')) {
        filters.push(pattern.expression);
        return;
      }
      const last = elements[elements.length - 1];
      if (Predicate.isTagged(pattern, 'Bgp') && Predicate.isTagged(last, 'Bgp')) {
        elements[elements.length - 1] = Ast.bgp([...last.triples, ...pattern.triples]);
      } else elements.push(pattern);
    });
    let result = elements.reduce<Algebra.Operation>(
      (acc, element) =>
        Match.value(element).pipe(
          Match.tag('Optional', (optionalPattern): Algebra.Operation => {
            const operation = this.group(optionalPattern.pattern);
            return Predicate.isTagged(operation, 'Filter')
              ? Algebra.leftJoin(acc, operation.input, operation.expression)
              : Algebra.leftJoin(acc, operation);
          }),
          Match.tag('Minus', (minusPattern) =>
            Algebra.minus(acc, this.group(minusPattern.pattern)),
          ),
          Match.tag('Bind', (bindPattern) =>
            Algebra.extend(acc, bindPattern.variable, this.expression(bindPattern.expression)),
          ),
          Match.orElse((pattern) => Algebra.join(acc, this.pattern(pattern))),
        ),
      Algebra.unit,
    );
    if (Array.isReadonlyArrayNonEmpty(filters)) {
      const conjunction = filters
        .map((filter) => this.expression(filter))
        .reduce((accumulated, expression) => ({
          _tag: 'Operation',
          operator: '&&',
          args: [accumulated, expression],
        }));
      result = Algebra.filter(conjunction, result);
    }
    return result;
  }

  pattern(pattern: Ast.Pattern): Algebra.Operation {
    return Match.value(pattern).pipe(
      Match.tag('Bgp', (bgpPattern): Algebra.Operation => this.triples(bgpPattern.triples)),
      Match.tag('Group', (groupPattern) => this.group(groupPattern)),
      Match.tag('Union', (unionPattern) =>
        unionPattern.patterns
          .map((groupPattern) => this.group(groupPattern))
          .reduce((accumulated, operation) => Algebra.union(accumulated, operation)),
      ),
      Match.tag('Graph', (graphPattern): Algebra.Operation => ({
        _tag: 'Graph',
        name: graphPattern.name,
        input: this.group(graphPattern.pattern),
      })),
      Match.tag('Service', (servicePattern): Algebra.Operation => ({
        _tag: 'Service',
        name: servicePattern.name,
        silent: servicePattern.silent,
        input: this.group(servicePattern.pattern),
        pattern: servicePattern.pattern,
        prefixes: {},
      })),
      Match.tag('Values', (valuesPattern) => values(valuesPattern)),
      Match.tag('SubSelect', (subSelectPattern) => this.query(subSelectPattern.query).input),
      Match.tag('Optional', (optionalPattern) =>
        Algebra.leftJoin(Algebra.unit, this.group(optionalPattern.pattern)),
      ),
      Match.tag('Minus', (minusPattern) =>
        Algebra.minus(Algebra.unit, this.group(minusPattern.pattern)),
      ),
      Match.tag('Filter', (filterPattern) =>
        Algebra.filter(this.expression(filterPattern.expression), Algebra.unit),
      ),
      Match.tag('Bind', (bindPattern) =>
        Algebra.extend(Algebra.unit, bindPattern.variable, this.expression(bindPattern.expression)),
      ),
      Match.exhaustive,
    );
  }

  triples(triples: ReadonlyArray<Ast.TriplePattern | Ast.PathPattern>): Algebra.Operation {
    const parts: Array<Algebra.Operation> = [];
    let current: Array<Ast.TriplePattern> = [];
    const flush = () => {
      if (Array.isReadonlyArrayNonEmpty(current)) parts.push(Algebra.bgp(current));
      current = [];
    };
    const emitPath = (
      firstTermPattern: Ast.TermPattern,
      path: Ast.Path,
      secondTermPattern: Ast.TermPattern,
    ): void => {
      const emitted = Match.value(path).pipe(
        Match.tag('PathLink', (link) => {
          current.push(Ast.triplePattern(firstTermPattern, link.iri, secondTermPattern));
          return true;
        }),
        Match.tag('PathInverse', (inv) => {
          if (!Predicate.isTagged(inv.path, 'PathLink')) return false;
          current.push(Ast.triplePattern(secondTermPattern, inv.path.iri, firstTermPattern));
          return true;
        }),
        Match.tag('PathSequence', (seq) => {
          let from = firstTermPattern;
          seq.paths.forEach((step, index) => {
            const to = index === seq.paths.length - 1 ? secondTermPattern : this.fresh('p');
            emitPath(from, step, to);
            from = to;
          });
          return true;
        }),
        Match.orElse(() => false),
      );
      if (emitted) return;
      flush();
      parts.push({ _tag: 'Path', subject: firstTermPattern, path, object: secondTermPattern });
    };
    triples.forEach((triple) => {
      const firstTermPattern = this.termPattern(triple.subject);
      const secondTermPattern = this.termPattern(triple.object);
      if (Predicate.isTagged(triple, 'TriplePattern'))
        current.push(Ast.triplePattern(firstTermPattern, triple.predicate, secondTermPattern));
      else emitPath(firstTermPattern, triple.path, secondTermPattern);
    });
    flush();
    if (Array.isReadonlyArrayEmpty(parts)) return Algebra.unit;
    return parts.reduce((accumulated, part) => Algebra.join(accumulated, part));
  }

  // --- expressions ----------------------------------------------------------

  expression(
    expression: Ast.Expression,
    aggregates?: (a: Ast.AggregateExpression) => Term.Variable,
  ): Algebra.Expression {
    return Match.value(expression).pipe(
      Match.tag(
        'Variable',
        'NamedNode',
        'Literal',
        'BlankNode',
        'Triple',
        (target): Algebra.Expression => target,
      ),
      Match.tag('Operation', (operationExpression): Algebra.Expression => ({
        _tag: 'Operation',
        operator: operationExpression.operator,
        args: operationExpression.args.map((arg) => this.expression(arg, aggregates)),
      })),
      Match.tag('FunctionCall', (functionCallExpression): Algebra.Expression => ({
        _tag: 'FunctionCall',
        function: functionCallExpression.function,
        args: functionCallExpression.args.map((arg) => this.expression(arg, aggregates)),
      })),
      // Not simplified: the empty BGPs at the start of each group are the
      // "ContextSolution" through which the current solution flows into
      // the pattern (SPARQL 1.2 §18.6).
      Match.tag('Exists', (existsExpression): Algebra.Expression => ({
        _tag: 'Exists',
        negated: existsExpression.negated,
        input: this.group(existsExpression.pattern),
      })),
      Match.tag('Aggregate', (aggregateExpression) => {
        if (aggregates === undefined)
          throw new Cause.IllegalArgumentError('Aggregate outside of an aggregation context');
        return aggregates(aggregateExpression);
      }),
      Match.exhaustive,
    );
  }

  // --- queries --------------------------------------------------------------

  query(query: Ast.Query): Algebra.Query {
    let op = this.group(query.where);
    const projection =
      Predicate.isTagged(query, 'Select') && query.projection !== '*'
        ? query.projection
        : ([] as const);
    const selectExpressions = projection.filter((part): part is Ast.Projection =>
      Predicate.isTagged(part, 'Projection'),
    );
    const grouped =
      Array.isReadonlyArrayNonEmpty(query.groupBy) ||
      selectExpressions.some((selectExpression) =>
        Ast.containsAggregate(selectExpression.expression),
      ) ||
      query.having.some(Ast.containsAggregate) ||
      query.orderBy.some((orderCondition) => Ast.containsAggregate(orderCondition.expression));

    let translateLevel: (e: Ast.Expression, aliases: Names) => Algebra.Expression = (expression) =>
      this.expression(expression);

    if (grouped) {
      const keys: Array<Algebra.GroupKey> = query.groupBy.map((groupCondition) => ({
        expression: this.expression(groupCondition.expression),
        variable:
          groupCondition.variable ??
          (Term.isVariable(groupCondition.expression)
            ? groupCondition.expression
            : this.fresh('g')),
      }));
      const keyNames = StringMap.setOf([
        ...keys.map((key) => key.variable.value),
        ...(query.values?.variables.map((variable) => variable.value) ?? []),
      ]);
      const aggregates: Array<{ variable: Term.Variable; aggregate: Algebra.Aggregate }> = [];
      const aggregateVariable = (aggregateExpression: Ast.AggregateExpression): Term.Variable => {
        const unseparated: Algebra.Aggregate = {
          name: aggregateExpression.name,
          distinct: aggregateExpression.distinct,
          expression:
            aggregateExpression.expression === '*'
              ? '*'
              : this.expression(aggregateExpression.expression),
        };
        const aggregate: Algebra.Aggregate =
          aggregateExpression.separator === undefined
            ? unseparated
            : { ...unseparated, separator: aggregateExpression.separator };
        const variable = this.fresh('agg');
        aggregates.push({ variable, aggregate });
        return variable;
      };
      // Variables outside aggregates that are not group keys are sampled.
      const sampleVariables = (expression: Ast.Expression, aliases: Names): Ast.Expression => {
        return Match.value(expression).pipe(
          Match.tag('Variable', (variable): Ast.Expression =>
            keyNames.has(variable.value) || aliases.has(variable.value)
              ? variable
              : Ast.aggregate('SAMPLE', variable),
          ),
          Match.tag('Operation', (operationExpression) =>
            Ast.operation(
              operationExpression.operator,
              ...operationExpression.args.map((arg) => sampleVariables(arg, aliases)),
            ),
          ),
          Match.tag('FunctionCall', (functionCallExpression) =>
            Ast.functionCall(
              functionCallExpression.function,
              functionCallExpression.args.map((arg) => sampleVariables(arg, aliases)),
              functionCallExpression.distinct,
            ),
          ),
          Match.orElse((item) => item),
        );
      };
      translateLevel = (expression, aliases) =>
        this.expression(sampleVariables(expression, aliases), aggregateVariable);
      // Translate expressions now so that the aggregates are collected before
      // the Group node is built.
      const having = query.having.map((h) => translateLevel(h, StringMap.emptySet()));
      const aliases = StringMap.emptySet();
      const extensions = selectExpressions.map((selectExpression) => {
        const expression = translateLevel(selectExpression.expression, aliases);
        aliases.set(selectExpression.variable.value, true);
        return { variable: selectExpression.variable, expression };
      });
      const order = query.orderBy.map((orderCondition) => ({
        expression: translateLevel(orderCondition.expression, aliases),
        descending: orderCondition.descending,
      }));
      const group: Algebra.Operation = { _tag: 'Group', input: op, keys, aggregates };
      op = having.reduce<Algebra.Operation>((acc, h) => Algebra.filter(h, acc), group);
      if (query.values !== undefined) op = Algebra.join(op, values(query.values));
      op = extensions.reduce<Algebra.Operation>(
        (acc, extension) => Algebra.extend(acc, extension.variable, extension.expression),
        op,
      );
      if (Array.isReadonlyArrayNonEmpty(order))
        op = { _tag: 'OrderBy', input: op, conditions: order };
    } else {
      op = query.having.reduce<Algebra.Operation>(
        (acc, h) => Algebra.filter(this.expression(h), acc),
        op,
      );
      if (query.values !== undefined) op = Algebra.join(op, values(query.values));
      op = selectExpressions.reduce<Algebra.Operation>(
        (acc, selectExpression) =>
          Algebra.extend(
            acc,
            selectExpression.variable,
            translateLevel(selectExpression.expression, StringMap.emptySet()),
          ),
        op,
      );
      if (Array.isReadonlyArrayNonEmpty(query.orderBy)) {
        op = {
          _tag: 'OrderBy',
          input: op,
          conditions: query.orderBy.map((orderCondition) => ({
            expression: this.expression(orderCondition.expression),
            descending: orderCondition.descending,
          })),
        };
      }
    }

    const slice = (input: Algebra.Operation): Algebra.Operation =>
      query.offset !== undefined || query.limit !== undefined
        ? { _tag: 'Slice', input, offset: query.offset ?? 0, limit: query.limit }
        : input;
    const dataset = query.dataset !== undefined ? { dataset: query.dataset } : {};

    return Match.value(query).pipe(
      Match.tag('Select', (selectQuery): Algebra.Query => {
        const variables = Ast.projectedVariables(selectQuery).map((projectedVariable) =>
          Term.variable(projectedVariable),
        );
        op = Algebra.project(op, variables);
        if (selectQuery.distinct) op = { _tag: 'Distinct', input: op };
        else if (selectQuery.reduced) op = { _tag: 'Reduced', input: op };
        return { _tag: 'Select', input: slice(op), variables, ...dataset };
      }),
      Match.tag('Ask', (): Algebra.Query => ({ _tag: 'Ask', input: slice(op), ...dataset })),
      Match.tag('Construct', (constructQuery): Algebra.Query => ({
        _tag: 'Construct',
        input: slice(op),
        template: constructQuery.template,
        ...dataset,
      })),
      Match.tag('Describe', (describeQuery): Algebra.Query => {
        const terms =
          describeQuery.terms === '*'
            ? Ast.inScopeVariables(describeQuery.where).map((inScopeVariable) =>
                Term.variable(inScopeVariable),
              )
            : describeQuery.terms;
        const vars = terms.filter(Term.isVariable);
        return {
          _tag: 'Describe',
          input: slice(Algebra.project(op, vars)),
          terms,
          ...dataset,
        };
      }),
      Match.exhaustive,
    );
  }
}

const values = (valuesPattern: Ast.ValuesPattern): Algebra.Values => ({
  _tag: 'Values',
  variables: valuesPattern.variables,
  bindings: valuesPattern.rows.map((row) =>
    Bindings.fromEntries(
      valuesPattern.variables.map((variable, index) => [variable.value, row[index]] as const),
    ),
  ),
});

const isUnit = (op: Algebra.Operation): boolean =>
  Predicate.isTagged(op, 'Bgp') && Array.isReadonlyArrayEmpty(op.patterns);

/**
 * Removes joins with the empty BGP (`Join(Z, A)` → `A`).
 *
 * @since 0.1.0
 * @category simplification
 */
export const simplify = (op: Algebra.Operation): Algebra.Operation =>
  Algebra.transform(op, (operation) => {
    if (Predicate.isTagged(operation, 'Join')) {
      if (isUnit(operation.left)) return operation.right;
      if (isUnit(operation.right)) return operation.left;
    }
    return operation;
  });

/**
 * Translates a query to the algebra.
 *
 * @since 0.1.0
 * @category translation
 */
export const translateQuery = (query: Ast.Query): Algebra.Query => {
  const queryResult = new Translator().query(query);
  return { ...queryResult, input: simplify(queryResult.input) };
};

/**
 * Translates a group graph pattern (e.g. the `WHERE` clause of an update) to
 * the algebra.
 *
 * @since 0.1.0
 * @category translation
 */
export const translatePattern = (pattern: Ast.GroupPattern): Algebra.Operation =>
  simplify(new Translator().group(pattern));

/**
 * Translates an expression (which must not contain aggregates) to the
 * algebra.
 *
 * @since 0.1.0
 * @category translation
 */
export const translateExpression = (expression: Ast.Expression): Algebra.Expression =>
  new Translator().expression(expression);
