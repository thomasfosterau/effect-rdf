/**
 * The entailment regimes of imported graphs, as rules.
 *
 * @internal
 */
import * as Array from 'effect/Array';
import * as Result from 'effect/Result';
import { rdfAxioms, rdfsAxioms } from '../../Rdfs.ts';
import * as Term from '../../Term.ts';
import { rdf, rdfs } from '../../Vocab.ts';
import { profiles } from '../Combination.ts';
import type { Expression as Argument, Formula as Body, Frame, Rule } from '../Document.ts';
import { Expression, Formula } from '../Document.ts';

/** @internal */
export type Regime = 'Simple' | 'RDF' | 'RDFS';

const OWL: ReadonlySet<string> = new Set([
  'http://www.w3.org/ns/entailment/OWL-Direct',
  'http://www.w3.org/ns/entailment/OWL-RDF-Based',
]);

const regimeOf = (profile: string, owlAsRdfs: boolean): Result.Result<Regime, string> => {
  if (profile === profiles.Simple) return Result.succeed('Simple');
  if (profile === profiles.RDF) return Result.succeed('RDF');
  return profile === profiles.RDFS || (owlAsRdfs && OWL.has(profile))
    ? Result.succeed('RDFS')
    : Result.fail(`The profile <${profile}> is not supported`);
};

/**
 * The regime all graphs are interpreted under: the strongest any asks for.
 *
 * @internal
 */
export const strongest = (
  asked: ReadonlyArray<string>,
  owlAsRdfs: boolean,
): Result.Result<Regime, string> =>
  Result.map(Result.all(asked.map((profile) => regimeOf(profile, owlAsRdfs))), (regimes) =>
    regimes.includes('RDFS') ? 'RDFS' : regimes.includes('RDF') ? 'RDF' : 'Simple',
  );

/** @internal */
export const axiomsOf = (regime: Regime): ReadonlyArray<Term.Quad> =>
  regime === 'Simple' ? [] : regime === 'RDF' ? rdfAxioms() : rdfsAxioms();

const variable = (name: string): Argument => Expression.Variable({ name });
const [subject, property, object, other] = [
  variable('subject'),
  variable('property'),
  variable('object'),
  variable('other'),
] as const;
const iri = (term: Term.NamedNode): Argument => Expression.Constant({ term });

const triple = (of: Argument, key: Argument | Term.NamedNode, value: Argument): Frame =>
  Formula.Frame({ object: of, slots: [{ key: Term.isNamedNode(key) ? iri(key) : key, value }] });

const rule = (head: Frame, ...formulas: Array.NonEmptyReadonlyArray<Body>): Rule => ({
  head: [head],
  body: Formula.And({ formulas }),
});

const rdfRules = (): ReadonlyArray<Rule> => [
  rule(triple(property, rdf.type, iri(rdf.Property)), triple(subject, property, object)),
];

/** By the names of the entailment patterns in RDF Semantics. */
const rdfsRules = (): ReadonlyArray<Rule> => [
  // rdfs2, rdfs3
  rule(
    triple(subject, rdf.type, other),
    triple(property, rdfs.domain, other),
    triple(subject, property, object),
  ),
  rule(
    triple(object, rdf.type, other),
    triple(property, rdfs.range, other),
    triple(subject, property, object),
  ),
  // rdfs4a, rdfs4b
  rule(triple(subject, rdf.type, iri(rdfs.Resource)), triple(subject, property, object)),
  rule(triple(object, rdf.type, iri(rdfs.Resource)), triple(subject, property, object)),
  // rdfs5, rdfs6, rdfs7
  rule(
    triple(subject, rdfs.subPropertyOf, other),
    triple(subject, rdfs.subPropertyOf, object),
    triple(object, rdfs.subPropertyOf, other),
  ),
  rule(triple(subject, rdfs.subPropertyOf, subject), triple(subject, rdf.type, iri(rdf.Property))),
  rule(
    triple(subject, other, object),
    triple(property, rdfs.subPropertyOf, other),
    triple(subject, property, object),
  ),
  // rdfs8, rdfs9, rdfs10, rdfs11
  rule(
    triple(subject, rdfs.subClassOf, iri(rdfs.Resource)),
    triple(subject, rdf.type, iri(rdfs.Class)),
  ),
  rule(
    triple(subject, rdf.type, other),
    triple(object, rdfs.subClassOf, other),
    triple(subject, rdf.type, object),
  ),
  rule(triple(subject, rdfs.subClassOf, subject), triple(subject, rdf.type, iri(rdfs.Class))),
  rule(
    triple(subject, rdfs.subClassOf, other),
    triple(subject, rdfs.subClassOf, object),
    triple(object, rdfs.subClassOf, other),
  ),
  // rdfs12, rdfs13
  rule(
    triple(subject, rdfs.subPropertyOf, iri(rdfs.member)),
    triple(subject, rdf.type, iri(rdfs.ContainerMembershipProperty)),
  ),
  rule(
    triple(subject, rdfs.subClassOf, iri(rdfs.Literal)),
    triple(subject, rdf.type, iri(rdfs.Datatype)),
  ),
];

/** @internal */
export const rulesOf = (regime: Regime): ReadonlyArray<Rule> =>
  regime === 'Simple' ? [] : regime === 'RDF' ? rdfRules() : [...rdfRules(), ...rdfsRules()];
