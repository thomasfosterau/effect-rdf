/**
 * Schema indexing and the ShEx structural requirements: every reference
 * resolves, inclusions name triple expressions, shape expressions do not
 * refer to themselves except through triple constraints, there is no
 * reference cycle through negation (`NOT` or `EXTRA`), and the extension
 * hierarchy is acyclic.
 *
 * @since 0.1.0
 */
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashMap from 'effect/HashMap';
import * as Iterable from 'effect/Iterable';
import * as Match from 'effect/Match';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import { iterate } from './internal/iterate.ts';
import { ShExStructureError } from './ShExError.ts';
import type * as ShExJ from './ShExJ.ts';
import * as Predicate from 'effect/Predicate';

/**
 * An index of the declarations of a schema.
 *
 * @since 0.1.0
 * @category models
 */
export interface SchemaIndex {
  readonly schema: ShExJ.Schema;
  /** Shape declarations by label. */
  readonly shapes: HashMap.HashMap<string, ShExJ.ShapeDecl>;
  /** Labelled triple expressions by label. */
  readonly tripleExprs: HashMap.HashMap<string, ShExJ.TripleExpr>;
  /**
   * The extension hierarchy: for each label, the labels of the declarations
   * that (directly or transitively) extend it.
   */
  readonly descendants: HashMap.HashMap<string, ReadonlyArray<string>>;
}

const forEachShapeExprChild: (
  e: ShExJ.ShapeExpr,
  f: (child: ShExJ.ShapeExprOrRef) => void,
) => void = Match.fn(
  (shapeExpr: ShExJ.ShapeExpr, _f: (child: ShExJ.ShapeExprOrRef) => void) => shapeExpr,
).pipe(
  Match.when({ type: Match.is('ShapeAnd', 'ShapeOr') }, (entry, _e, transform) =>
    entry.shapeExprs.forEach(transform),
  ),
  Match.when({ type: 'ShapeNot' }, (shapeNot, _e, transform) => transform(shapeNot.shapeExpr)),
  Match.orElse(() => undefined),
);

type Labels<A> = MutableHashMap.MutableHashMap<string, A>;

/** Collects the labelled triple expressions of a shape expression tree. */
const collectTripleExprs = (
  root: ShExJ.ShapeExprOrRef,
  out: Labels<ShExJ.TripleExpr>,
  duplicates: Array<string>,
): void => {
  const visitShape = (shapeExprOrRef: ShExJ.ShapeExprOrRef): void => {
    if (Predicate.isString(shapeExprOrRef)) return;
    if (shapeExprOrRef.type === 'Shape') {
      shapeExprOrRef.extends?.forEach(visitShape);
      if (shapeExprOrRef.expression !== undefined) visitTriple(shapeExprOrRef.expression);
      return;
    }
    forEachShapeExprChild(shapeExprOrRef, visitShape);
  };
  const visitTriple = (tripleExprOrRef: ShExJ.TripleExprOrRef): void => {
    if (Predicate.isString(tripleExprOrRef)) return;
    if (tripleExprOrRef.id !== undefined) {
      const id = tripleExprOrRef.id;
      if (Option.exists(MutableHashMap.get(out, id), (existing) => existing !== tripleExprOrRef))
        duplicates.push(id);
      MutableHashMap.set(out, id, tripleExprOrRef);
    }
    if (tripleExprOrRef.type === 'TripleConstraint') {
      if (tripleExprOrRef.valueExpr !== undefined) visitShape(tripleExprOrRef.valueExpr);
    } else {
      tripleExprOrRef.expressions.forEach(visitTriple);
    }
  };
  visitShape(root);
};

/** The labelled triple expressions of a schema, and the labels declared more than once. */
interface TripleExprIndex {
  readonly tripleExprs: Labels<ShExJ.TripleExpr>;
  readonly duplicates: Array<string>;
}

const tripleExprsOf = (schema: ShExJ.Schema): TripleExprIndex => {
  const tripleExprs = MutableHashMap.empty<string, ShExJ.TripleExpr>();
  const duplicates: Array<string> = [];
  schema.shapes?.forEach((shape) => {
    collectTripleExprs(shape.shapeExpr, tripleExprs, duplicates);
    shape.restricts?.forEach((restrict) => collectTripleExprs(restrict, tripleExprs, duplicates));
  });
  if (schema.start !== undefined) collectTripleExprs(schema.start, tripleExprs, duplicates);
  return { tripleExprs, duplicates };
};

/** `nestedShapes`, with the declarations looked up by `declOf`. */
const nestedShapesBy = (
  declOf: (label: string) => Option.Option<ShExJ.ShapeDecl>,
  shapeExprOrRef: ShExJ.ShapeExprOrRef,
): ReadonlyArray<ShExJ.Shape> => {
  const out: Array<ShExJ.Shape> = [];
  const seen = MutableHashSet.empty<string>();
  const go = (item: ShExJ.ShapeExprOrRef): void => {
    if (Predicate.isString(item)) {
      if (MutableHashSet.has(seen, item)) return;
      MutableHashSet.add(seen, item);
      Option.map(declOf(item), (decl) => go(decl.shapeExpr));
      return;
    }
    if (item.type === 'Shape') out.push(item);
    else forEachShapeExprChild(item, go);
  };
  go(shapeExprOrRef);
  return out;
};

/**
 * The shapes nested in a shape expression (following references but not
 * triple constraints), per the ShEx 2.2 `nestedShapes` definition.
 *
 * @since 0.1.0
 * @category utils
 */
export const nestedShapes = (
  shapes: ReadonlyMap<string, ShExJ.ShapeDecl>,
  shapeExprOrRef: ShExJ.ShapeExprOrRef,
): ReadonlyArray<ShExJ.Shape> =>
  nestedShapesBy((label) => Option.fromUndefinedOr(shapes.get(label)), shapeExprOrRef);

/** All shape labels referenced inside a shape expression (anywhere). */
const refsOf = (shapeExprOrRef: ShExJ.ShapeExprOrRef, out: Array<string>): void => {
  if (Predicate.isString(shapeExprOrRef)) {
    out.push(shapeExprOrRef);
    return;
  }
  if (shapeExprOrRef.type === 'Shape') {
    // only the extends clause, not the triple expression
    shapeExprOrRef.extends?.forEach((extend) => refsOf(extend, out));
    return;
  }
  forEachShapeExprChild(shapeExprOrRef, (current) => refsOf(current, out));
};

/** The labels a declaration extends: the references in the `EXTENDS` of its nested shapes. */
const parentsOf = (
  declOf: (label: string) => Option.Option<ShExJ.ShapeDecl>,
  shapeDecl: ShExJ.ShapeDecl,
): Array<string> => {
  const parents: Array<string> = [];
  nestedShapesBy(declOf, shapeDecl.shapeExpr).forEach((shape) =>
    shape.extends?.forEach((ext) => refsOf(ext, parents)),
  );
  return parents;
};

/** Appends `value` to the list of `key`, starting the list if there is none. */
const append = <A>(map: Labels<Array<A>>, key: string, value: A): void =>
  Option.match(MutableHashMap.get(map, key), {
    onNone: () => {
      MutableHashMap.set(map, key, [value]);
    },
    onSome: (list) => {
      list.push(value);
    },
  });

/** The labels reachable from `label` in `children` (depth first, each once). */
const descendantsOf = (children: Labels<Array<string>>, label: string): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const seen = MutableHashSet.make(label);
  const stack = [label];
  iterate(stack, (pending) => {
    const popText = pending.pop();
    if (popText === undefined) return Option.none();
    Option.getOrElse(MutableHashMap.get(children, popText), () => []).forEach((character) => {
      if (MutableHashSet.has(seen, character)) return;
      MutableHashSet.add(seen, character);
      out.push(character);
      pending.push(character);
    });
    return Option.some(pending);
  });
  return out;
};

/**
 * Builds the index of a schema (which should already include the
 * declarations of its imports).
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeIndex = (schema: ShExJ.Schema): SchemaIndex => {
  const decls = MutableHashMap.fromIterable(
    Array.map(schema.shapes ?? [], (shapeDecl) => [shapeDecl.id, shapeDecl] as const),
  );
  const declOf = (label: string) => MutableHashMap.get(decls, label);
  const { tripleExprs } = tripleExprsOf(schema);
  // Extension hierarchy: parent label -> direct children (each once, in order).
  const children = MutableHashMap.empty<string, Array<string>>();
  schema.shapes?.forEach((shape) =>
    parentsOf(declOf, shape).forEach((path) => {
      if (!Option.exists(MutableHashMap.get(children, path), (lower) => lower.includes(shape.id)))
        append(children, path, shape.id);
    }),
  );
  return {
    schema,
    shapes: HashMap.fromIterable(decls),
    tripleExprs: HashMap.fromIterable(tripleExprs),
    descendants: HashMap.fromIterable(
      Array.map(Array.fromIterable(MutableHashMap.keys(children)), (label) => [
        label,
        descendantsOf(children, label),
      ]),
    ),
  };
};

// -----------------------------------------------------------------------------
// Structural checks
// -----------------------------------------------------------------------------

interface Edge {
  readonly to: string;
  readonly negative: boolean;
}

/** The cycles of a dependency graph, each rendered as `a -> b -> a`. */
const cyclesOf = (graph: Labels<ReadonlyArray<string>>): ReadonlyArray<string> => {
  // 1: on the current path; 2: done.
  const state = MutableHashMap.empty<string, number>();
  const found: Array<string> = [];
  const visit = (name: string, path: Array<string>): void => {
    const option = MutableHashMap.get(state, name);
    if (Option.contains(option, 2)) return;
    if (Option.contains(option, 1)) {
      found.push([...path.slice(path.indexOf(name)), name].join(' -> '));
      return;
    }
    MutableHashMap.set(state, name, 1);
    path.push(name);
    Option.getOrElse(MutableHashMap.get(graph, name), () => []).forEach((message) =>
      visit(message, path),
    );
    path.pop();
    MutableHashMap.set(state, name, 2);
  };
  Iterable.forEach(MutableHashMap.keys(graph), (key) => visit(key, []));
  return found;
};

/**
 * Returns the structural problems of a schema (empty when it is
 * well-formed). When `allowUnresolved` is set, references to undeclared
 * labels are tolerated (e.g. before imports have been loaded).
 *
 * @since 0.1.0
 * @category checks
 */
export const problems = (
  schema: ShExJ.Schema,
  options: { readonly allowUnresolved?: boolean } = {},
): ReadonlyArray<string> => {
  const errors: Array<string> = [];
  const shapes = MutableHashMap.empty<string, ShExJ.ShapeDecl>();
  schema.shapes?.forEach((shape) => {
    if (MutableHashMap.has(shapes, shape.id))
      errors.push(`shape ${shape.id} is declared more than once`);
    MutableHashMap.set(shapes, shape.id, shape);
  });
  const isShape = (label: string) => MutableHashMap.has(shapes, label);
  const { tripleExprs, duplicates } = tripleExprsOf(schema);
  duplicates.forEach((duplicate) =>
    errors.push(`triple expression ${duplicate} is declared more than once`),
  );
  Iterable.forEach(MutableHashMap.keys(tripleExprs), (key) => {
    if (isShape(key)) errors.push(`${key} labels both a shape and a triple expression`);
  });

  const checkRef = (label: string) => {
    if (!isShape(label) && options.allowUnresolved !== true)
      errors.push(`reference to undeclared shape ${label}`);
  };
  const checkInclude = (label: string) => {
    if (MutableHashMap.has(tripleExprs, label)) return;
    if (isShape(label)) errors.push(`inclusion &${label} names a shape, not a triple expression`);
    else if (options.allowUnresolved !== true)
      errors.push(`inclusion of undeclared triple expression ${label}`);
  };

  // Dependency graph with polarity, and the direct (non-triple) reference graph.
  const deps = MutableHashMap.empty<string, Array<Edge>>();
  const direct = MutableHashMap.empty<string, Array<string>>();

  const walkShape = (
    from: string,
    shapeExprOrRef: ShExJ.ShapeExprOrRef,
    negative: boolean,
    isDirect: boolean,
    visitingIncludes: MutableHashSet.MutableHashSet<string>,
  ): void => {
    if (Predicate.isString(shapeExprOrRef)) {
      checkRef(shapeExprOrRef);
      append(deps, from, { to: shapeExprOrRef, negative });
      if (isDirect) append(direct, from, shapeExprOrRef);
      return;
    }
    Match.value(shapeExprOrRef).pipe(
      Match.discriminator('type')('ShapeAnd', 'ShapeOr', (expr) =>
        expr.shapeExprs.forEach((shapeExpr) =>
          walkShape(from, shapeExpr, negative, isDirect, visitingIncludes),
        ),
      ),
      Match.discriminator('type')('ShapeNot', (expr) =>
        walkShape(from, expr.shapeExpr, true, isDirect, visitingIncludes),
      ),
      Match.discriminator('type')('Shape', (expr) => {
        expr.extends?.forEach((extend) =>
          walkShape(from, extend, negative, false, visitingIncludes),
        );
        const extra = MutableHashSet.fromIterable(expr.extra ?? []);
        if (expr.expression !== undefined)
          walkTriple(from, expr.expression, negative, extra, visitingIncludes);
      }),
      Match.orElse(() => undefined),
    );
  };
  const walkTriple = (
    from: string,
    tripleExprOrRef: ShExJ.TripleExprOrRef,
    negative: boolean,
    extra: MutableHashSet.MutableHashSet<string>,
    visitingIncludes: MutableHashSet.MutableHashSet<string>,
  ): void => {
    if (Predicate.isString(tripleExprOrRef)) {
      checkInclude(tripleExprOrRef);
      if (MutableHashSet.has(visitingIncludes, tripleExprOrRef)) return;
      Option.map(MutableHashMap.get(tripleExprs, tripleExprOrRef), (target) => {
        MutableHashSet.add(visitingIncludes, tripleExprOrRef);
        walkTriple(from, target, negative, extra, visitingIncludes);
        MutableHashSet.remove(visitingIncludes, tripleExprOrRef);
      });
      return;
    }
    if (tripleExprOrRef.type === 'TripleConstraint') {
      if (tripleExprOrRef.valueExpr !== undefined) {
        const neg =
          negative ||
          (MutableHashSet.has(extra, tripleExprOrRef.predicate) &&
            tripleExprOrRef.inverse !== true);
        walkShape(from, tripleExprOrRef.valueExpr, neg, false, visitingIncludes);
      }
      return;
    }
    tripleExprOrRef.expressions.forEach((expression) =>
      walkTriple(from, expression, negative, extra, visitingIncludes),
    );
  };

  const roots = Array.flatMap(schema.shapes ?? [], (shapeDecl) => [
    [shapeDecl.id, shapeDecl.shapeExpr] as const,
    ...Array.map(
      shapeDecl.restricts ?? [],
      (shapeExprOrRef) => [shapeDecl.id, shapeExprOrRef] as const,
    ),
  ]);
  roots.forEach(([label]) => {
    MutableHashMap.set(deps, label, []);
    MutableHashMap.set(direct, label, []);
  });
  roots.forEach(([label, expr]) => walkShape(label, expr, false, true, MutableHashSet.empty()));
  if (schema.start !== undefined) {
    MutableHashMap.set(deps, '\u0000start', []);
    MutableHashMap.set(direct, '\u0000start', []);
    walkShape('\u0000start', schema.start, false, true, MutableHashSet.empty());
  }

  // Direct self-reference cycles.
  cyclesOf(direct).forEach((character) =>
    errors.push(`shape expression refers to itself: ${character}`),
  );

  // Negation requirement: no strongly connected component contains a negative edge.
  const sccOf = tarjan(Array.fromIterable(MutableHashMap.keys(deps)), (name) =>
    Array.map(
      Option.getOrElse(MutableHashMap.get(deps, name), () => []),
      (edge) => edge.to,
    ),
  );
  Iterable.forEach(deps, ([from, edges]) =>
    edges.forEach((edge) => {
      const component = MutableHashMap.get(sccOf, from);
      if (
        edge.negative &&
        Option.exists(component, (code) =>
          Option.contains(MutableHashMap.get(sccOf, edge.to), code),
        )
      ) {
        errors.push(`reference cycle through negation between ${from} and ${edge.to}`);
      }
    }),
  );

  // Acyclic extension hierarchy.
  const declOf = (label: string) => MutableHashMap.get(shapes, label);
  const extendsGraph = MutableHashMap.empty<string, ReadonlyArray<string>>();
  schema.shapes?.forEach((shape) =>
    MutableHashMap.set(extendsGraph, shape.id, parentsOf(declOf, shape)),
  );
  cyclesOf(extendsGraph).forEach((character) =>
    errors.push(`cyclic extension hierarchy: ${character}`),
  );
  return Array.dedupe(errors);
};

/** Tarjan's bookkeeping for one node. */
interface Visited {
  readonly index: number;
  low: number;
  onStack: boolean;
}

/** The strongly connected component of every node, by Tarjan's algorithm. */
const tarjan = (
  nodes: ReadonlyArray<string>,
  succ: (n: string) => ReadonlyArray<string>,
): Labels<number> => {
  let index = 0;
  let component = 0;
  const visited = MutableHashMap.empty<string, Visited>();
  const stack: Array<string> = [];
  const result = MutableHashMap.empty<string, number>();
  const strong = (value: string): Visited => {
    const nv: Visited = { index, low: index, onStack: true };
    MutableHashMap.set(visited, value, nv);
    index++;
    stack.push(value);
    succ(value).forEach((word) =>
      Option.match(MutableHashMap.get(visited, word), {
        onNone: () => {
          nv.low = Math.min(nv.low, strong(word).low);
        },
        onSome: (nw) => {
          if (nw.onStack) nv.low = Math.min(nv.low, nw.index);
        },
      }),
    );
    if (nv.low === nv.index) {
      // Pop the component, down to and including `v`.
      iterate(stack, (pending) => {
        const popText = pending.pop();
        if (popText === undefined) return Option.none();
        Option.map(MutableHashMap.get(visited, popText), (nw) => {
          nw.onStack = false;
        });
        MutableHashMap.set(result, popText, component);
        return popText === value ? Option.none() : Option.some(pending);
      });
      component++;
    }
    return nv;
  };
  nodes.forEach((node) => {
    if (!MutableHashMap.has(visited, node)) strong(node);
  });
  return result;
};

/**
 * Checks the structural requirements of a schema, failing with a
 * `ShExStructureError` listing the problems.
 *
 * @since 0.1.0
 * @category checks
 */
export const check = (
  schema: ShExJ.Schema,
  options: { readonly allowUnresolved?: boolean } = {},
): Effect.Effect<ShExJ.Schema, ShExStructureError> =>
  Effect.suspend(() => {
    const errs = problems(schema, options);
    return Array.isReadonlyArrayEmpty(errs)
      ? Effect.succeed(schema)
      : Effect.fail(new ShExStructureError({ message: errs.join('; ') }));
  });
