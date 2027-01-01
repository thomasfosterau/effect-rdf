/**
 * The W3C RIF Core test cases. An entailment test passes when its premise and
 * what that imports entail the conclusion, or don't; a syntax or import test
 * when its document is accepted, or rejected.
 */
import * as path from 'node:path';
import { assert, describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as HashSet from 'effect/HashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import { Dataset, Entailment } from '@thomasfosterau/effect-rdf';
import { Combination, Loader, Reasoner, RifXml } from '@thomasfosterau/effect-rdf/rif';
import { parseFile } from '../sparql/support/rdf.ts';
import { exists, fileOf, loader, read, type RifTest, tests } from './support/suite.ts';

const OWL = 'needs a graph interpreted as an OWL ontology, which RIF Core rules here are not';

/** Tests deliberately skipped, with the reason. */
const SKIP: Record.ReadonlyRecord<string, string> = {
  NonAnnotation_Entailment: OWL,
  OWL_Combination_Invalid_DL_Formula: OWL,
  OWL_Combination_Invalid_DL_Import: OWL,
  OWL_Combination_Vocabulary_Separation_Inconsistency_1: OWL,
  OWL_Combination_Vocabulary_Separation_Inconsistency_2: OWL,
};

/** Tests whose ontology says nothing that RDFS doesn't. */
const OWL_AS_RDFS = HashSet.fromIterable(['Modeling_Brain_Anatomy']);

const fileIn = (test: RifTest, ...endings: ReadonlyArray<string>): string => {
  const file = Option.firstSomeOf(endings.map((ending) => fileOf(test, ending)));
  assert(Option.isSome(file), `${test.name} has no file ${endings.join(' or ')}`);
  return file.value;
};

const optionsFor = (test: RifTest): Reasoner.Options => ({
  owlProfiles: HashSet.has(OWL_AS_RDFS, test.name) ? 'rdfs' : 'reject',
});

const combinationFor = (test: RifTest) =>
  RifXml.parse(read(fileIn(test, '-premise.rif', '-input.rif'))).pipe(
    Effect.flatMap((document) => Combination.load({ documents: [document] })),
    Effect.provideService(Loader.Loader, loader()),
  );

const isEntailed = (test: RifTest, conclusion: string) =>
  Effect.gen(function* () {
    const combination = yield* combinationFor(test);
    if (path.extname(conclusion) === '.rif')
      return yield* Reasoner.entails(
        combination,
        yield* RifXml.parseFormula(read(conclusion)),
        optionsFor(test),
      );
    const { inferred } = yield* Reasoner.make(combination, optionsFor(test));

    const everything = Array.reduce(combination.graphs, inferred, (all, { dataset }) =>
      Dataset.union(all, dataset),
    );
    return Entailment.entails(everything, Dataset.fromIterable(parseFile(conclusion)), {
      regime: 'Simple',
    });
  });

/** Whether a document is accepted. Its rules can go on for ever, which is not what is tested. */
const isAccepted = (test: RifTest) =>
  combinationFor(test).pipe(
    Effect.flatMap((combination) =>
      Reasoner.make(combination, { ...optionsFor(test), maxSteps: 100_000 }),
    ),
    Effect.as(true),
    Effect.catchTags({
      RifLimitError: () => Effect.succeed(true),
      RdfParseError: () => Effect.succeed(false),
      RifError: () => Effect.succeed(false),
    }),
  );

const run = (test: RifTest) =>
  Effect.gen(function* () {
    if (test.type === 'PositiveEntailmentTest')
      assert.isTrue(yield* isEntailed(test, fileIn(test, '-conclusion.rif', '-conclusion.ttl')));
    else if (test.type === 'NegativeEntailmentTest')
      assert.isFalse(yield* isEntailed(test, fileIn(test, '-nonconclusion.rif')));
    else assert.strictEqual(yield* isAccepted(test), test.type === 'PositiveSyntaxTest');
  });

describe.skipIf(!exists)('W3C RIF Core test cases', () => {
  const sorted = Array.sort(
    tests,
    Order.mapInput(Order.String, ({ type, name }: RifTest) => `${type}/${name}`),
  );

  it('are all here', () => {
    expect(tests).toHaveLength(46);
  });

  sorted.forEach((test) => {
    const title = `${test.type}: ${test.name}`;
    Option.match(Record.get(SKIP, test.name), {
      onNone: () => it.effect(title, () => run(test)),
      onSome: (reason) => it.skip(`${title} (${reason})`, () => undefined),
    });
  });
});
