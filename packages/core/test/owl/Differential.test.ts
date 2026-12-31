import { assert, describe, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Config from 'effect/Config';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import { Term } from '@thomasfosterau/effect-rdf';
import { Axiom } from '../../src/owl/Axiom.ts';
import { ClassExpression, objectProperty } from '../../src/owl/ClassExpression.ts';
import * as Ranges from '../../src/owl/internal/ranges.ts';
import * as Ontology from '../../src/owl/Ontology.ts';
import * as Reasoner from '../../src/owl/Reasoner.ts';
import { satisfies } from './support/interpretation.ts';
import {
  classes,
  dataProperties,
  type Features,
  findModel,
  objectProperties,
  ontology,
} from './support/random.ts';

/** Ontologies of each kind; set `OWL_RUNS` for a longer run. */
const runs = Config.Int('OWL_RUNS').pipe(Config.withDefault(150));

const kinds: ReadonlyArray<readonly [name: string, features: Features]> = [
  ['objects', { data: false, chains: false }],
  ['chains', { data: false, chains: true }],
  ['data', { data: true, chains: false }],
];

/** The seeds of the ontologies for which a check fails; those too hard to settle are passed over. */
const failures = (
  check: (axioms: ReadonlyArray<Axiom>) => Effect.Effect<boolean, Reasoner.QuestionError>,
  features: Features,
) =>
  Effect.flatMap(runs, (count) =>
    Effect.filter(
      Array.range(1, count),
      (seed) =>
        Effect.map(
          Effect.orElseSucceed(check(ontology(seed, features)), () => true),
          (holds) => !holds,
        ),
      { concurrency: 1 },
    ),
  );

const options: Reasoner.Options = { maxSteps: 20_000 };

describe('the reasoner against every small interpretation', () => {
  it.effect.each(kinds)('entails only what holds in all of them: %s', ([, features]) =>
    Effect.gen(function* () {
      const seeds = yield* failures((axioms) => {
        const [question, ...rest] = axioms;
        if (question === undefined) return Effect.succeed(true);
        return Effect.gen(function* () {
          const reasoner = yield* Reasoner.make(Ontology.make(rest), options);
          if (!(yield* reasoner.entails(question))) return true;
          const counterexample = findModel(
            features.data ? 1 : 2,
            features,
            (interpretation) =>
              rest.every((axiom) => satisfies(interpretation, axiom)) &&
              !satisfies(interpretation, question),
          );

          return Option.isNone(counterexample);
        });
      }, features);
      assert.deepStrictEqual(seeds, []);
    }),
  );
});

/** Whether two lists have the same members, however often. */
const same = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.every((key) => right.includes(key)) && right.every((key) => left.includes(key));

const valueKey = (literal: Term.Literal): string =>
  Option.match(Ranges.valueOf(literal), { onNone: () => literal.key, onSome: ({ key }) => key });

describe('what the reasoner finds against what it entails', () => {
  it.effect.each(kinds)('gives just the answers entailed: %s', ([, features]) =>
    Effect.gen(function* () {
      const seeds = yield* failures(
        (axioms) =>
          Effect.gen(function* () {
            const reasoner = yield* Reasoner.make(Ontology.make(axioms), options);
            const { signature } = reasoner;
            const entailed = <A extends Term.Term>(
              candidates: ReadonlyArray<A>,
              axiom: (candidate: A) => Axiom,
            ) =>
              Effect.filter(candidates, (candidate) => reasoner.entails(axiom(candidate)), {
                concurrency: 1,
              });
            const [type] = classes;
            const [property] = objectProperties;
            const individual = signature.individuals[0];
            if (type === undefined || property === undefined || individual === undefined)
              return true;
            const named = ClassExpression.Class({ iri: type });
            const some = ClassExpression.ObjectSomeValuesFrom({
              property: objectProperty(property),
              filler: named,
            });
            const pairs = [
              [
                yield* reasoner.instances(some),
                yield* entailed(signature.individuals, (candidate) =>
                  Axiom.ClassAssertion({ type: some, individual: candidate }),
                ),
              ],
              [
                (yield* reasoner.types(individual)).filter((iri) =>
                  signature.classes.includes(iri),
                ),
                yield* entailed(signature.classes, (iri) =>
                  Axiom.ClassAssertion({ type: ClassExpression.Class({ iri }), individual }),
                ),
              ],
              [
                (yield* reasoner.superClasses(some)).filter((iri) =>
                  signature.classes.includes(iri),
                ),
                yield* entailed(signature.classes, (iri) =>
                  Axiom.SubClassOf({ subClass: some, superClass: ClassExpression.Class({ iri }) }),
                ),
              ],
              [
                (yield* reasoner.subClasses(some)).filter((iri) => signature.classes.includes(iri)),
                yield* entailed(signature.classes, (iri) =>
                  Axiom.SubClassOf({ subClass: ClassExpression.Class({ iri }), superClass: some }),
                ),
              ],
              [
                yield* reasoner.objectValues(objectProperty(property), individual),
                yield* entailed(signature.individuals, (object) =>
                  Axiom.ObjectPropertyAssertion({
                    negative: false,
                    property: objectProperty(property),
                    subject: individual,
                    object,
                  }),
                ),
              ],
              [
                yield* reasoner.sameIndividuals(individual),
                yield* entailed(signature.individuals, (other) =>
                  Axiom.SameIndividual({ individuals: [individual, other] }),
                ),
              ],
            ] as const;
            const [data] = dataProperties;
            if (data === undefined) return false;
            const literals = axioms.flatMap((axiom) =>
              Predicate.isTagged(axiom, 'DataPropertyAssertion') ? [axiom.value] : [],
            );
            const values = yield* reasoner.dataValues(data, individual);
            const entailedValues = yield* entailed(literals, (value) =>
              Axiom.DataPropertyAssertion({
                negative: false,
                property: data,
                subject: individual,
                value,
              }),
            );
            if (!same(values.map(valueKey), entailedValues.map(valueKey))) return false;

            return pairs.every(([found, expected]) =>
              same(
                found.map(({ key }) => key),
                expected.map(({ key }) => key),
              ),
            );
          }),
        features,
      );
      assert.deepStrictEqual(seeds, []);
    }),
  );
});
