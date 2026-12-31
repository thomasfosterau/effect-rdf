import { assert, describe, it } from '@effect/vitest';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { Term } from '@thomasfosterau/effect-rdf';
import { formatTerm } from '../../src/ntriples/Lexical.ts';
import type * as Ast from '../../src/sparql/Ast.ts';
import * as Generator from '../../src/sparql/Generator.ts';
import * as Parser from '../../src/sparql/Parser.ts';

// Variable names: valid SPARQL VARNAMEs, some of them unusual.
const Variable = Schema.Literals(['s', 'x1', '_', '1st', 'é', 'a_b', '\u{1d11e}', 'select']);

// Queries and updates built around generated terms (core's arbitraries, whose pools hold values
// that need escaping), in the positions SPARQL allows each kind.
const texts = (
  text: string,
  state: string,
  path: string,
  output: string,
  value: string,
): ReadonlyArray<string> => [
  `SELECT ?${text} WHERE { ?${text} ${path} ${output} }`,
  `SELECT * WHERE { ${state} ?${text} ${output} FILTER(?${text} != ${value}) }`,
  `CONSTRUCT { ${state} ${path} ?${text} } WHERE { OPTIONAL { ${state} ${path} ?${text} } BIND(${value} AS ?b) }`,
  `ASK { GRAPH ?g { ?${text} ${path} ${output} } VALUES ?${text} { ${value} UNDEF } }`,
  `INSERT DATA { GRAPH ${path} { ${state} ${path} ${output} } }`,
  `DELETE { ?${text} ${path} ${value} } INSERT { ${state} ${path} ${output} } WHERE { ?${text} ${path} ${value} }`,
];

const isUpdate = (text: string): boolean => text.startsWith('INSERT') || text.startsWith('DELETE');

const parse = (text: string): Result.Result<Ast.Query | Ast.Update, Parser.SparqlParseError> =>
  isUpdate(text) ? Parser.parseUpdateResult(text) : Parser.parseQueryResult(text);

const term = (target: Term.Term): string => Option.getOrElse(formatTerm(target), () => '');

// The printer encodes a label that is not a valid BLANK_NODE_LABEL (or that starts with `x_`,
// the encoding's own prefix), so labels may change between prints; they are numbered in order of
// appearance before comparing. A label's last character is never `.`.
const BLANK_LABEL = /_:((?:[^\s.;,(){}[\]<>"']|\.(?=[^\s.;,(){}[\]<>"']))+)/gu;

const numbered = (text: string): string => {
  const seen: Array<string> = [];
  return text.replace(BLANK_LABEL, (_, label: string) => {
    if (!seen.includes(label)) seen.push(label);
    return `_:n${seen.indexOf(label)}`;
  });
};

// Property: printing a parsed query or update and parsing the result gives back text that prints
// the same (up to blank-node labels), so the printer escapes every term it writes.
describe('generator round trip (property)', () => {
  it.prop(
    'print(parse(print(ast))) is print(ast), up to blank-node labels',
    {
      v: Variable,
      subject: Schema.Union([Term.NamedNodeSchema, Term.BlankNodeSchema]),
      predicate: Term.NamedNodeSchema,
      object: Term.GroundTermSchema,
      value: Schema.Union([Term.NamedNodeSchema, Term.LiteralSchema]),
    },
    ({ v: innerValue, subject, predicate, object, value }) =>
      texts(innerValue, term(subject), term(predicate), term(object), term(value)).every((text) => {
        const parsed = parse(text);
        if (Result.isFailure(parsed)) return assert.fail(`${parsed.failure.message}\n${text}`);
        const printed = Generator.print(parsed.success);
        const reparsed = parse(printed);
        if (Result.isFailure(reparsed)) {
          return assert.fail(`re-parse failed: ${reparsed.failure.message}\n${printed}`);
        }
        return numbered(Generator.print(reparsed.success)) === numbered(printed);
      }),
    { arbitrary: { runs: 200 } },
  );
});
