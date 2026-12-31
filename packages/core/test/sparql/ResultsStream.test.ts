import { assert, describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Predicate from 'effect/Predicate';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import { Term } from '@thomasfosterau/effect-rdf';
import { Bindings, Results } from '../../src/sparql/index.ts';
import * as ResultsStream from '../../src/sparql/ResultsStream.ts';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

const rows = [
  Bindings.make({
    s: Term.namedNode('http://example.org/a'),
    o: Term.literal('tab\there "quoted" \\ </result> {}[],:', 'en'),
  }),
  Bindings.make({
    s: Term.blankNode('b0'),
    o: Term.literal('42', Term.namedNode(`${XSD}integer`)),
  }),
  Bindings.make({ s: Term.namedNode('http://example.org/c') }),
  Bindings.make({
    s: Term.namedNode('http://example.org/d'),
    o: Term.triple(
      Term.namedNode('http://example.org/s'),
      Term.namedNode('http://example.org/p'),
      Term.literal('x', { language: 'ar', direction: 'rtl' }),
    ),
  }),
  Bindings.make({ o: Term.literal('ünïcödé ☃ 𝄞') }),
];

const result: Results.SelectResult = {
  _tag: 'Select',
  variables: [Term.variable('s'), Term.variable('o')],
  bindings: Stream.fromIterable(rows),
};

const chunked = (text: string, size: number): Stream.Stream<string> =>
  Stream.fromIterable(
    Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
      text.slice(index * size, (index + 1) * size),
    ),
  );

const parse = (mediaType: string, input: Stream.Stream<string>) =>
  Option.getOrElse(ResultsStream.parse(mediaType, input), () =>
    assert.fail(`Unsupported media type ${mediaType}`),
  );

const collect = (mediaType: string, text: string, size: number) =>
  Stream.runCollect(parse(mediaType, chunked(text, size)));

const solutions = (events: ReadonlyArray<ResultsStream.ResultEvent>) =>
  events.flatMap((event) => (Predicate.isTagged(event, 'Solution') ? [event.bindings] : []));

describe('ResultsStream', () => {
  [Results.Json, Results.Xml, Results.Tsv].forEach((codec) => {
    it.effect(`parses ${codec.format.name} incrementally`, () =>
      Effect.gen(function* () {
        const text = codec.serializeString(yield* Results.collect(result));
        yield* Effect.forEach(
          [1, 3, 17, 1000, text.length],
          Effect.fnUntraced(function* (size) {
            const events = yield* collect(codec.format.mediaType, text, size);
            expect(events[0]).toEqual({ _tag: 'Variables', variables: ['s', 'o'] });
            const got = solutions(events);
            expect(got).toHaveLength(rows.length);
            got.forEach((bindings, index) => expect(bindings.key).toBe(rows[index]?.key));
          }),
          { concurrency: 1, discard: true },
        );
        const ask = codec.serializeString({ _tag: 'Ask', value: true });
        const events = yield* collect(codec.format.mediaType, ask, 2);
        expect(events.find((event) => Predicate.isTagged(event, 'Boolean'))).toEqual({
          _tag: 'Boolean',
          value: true,
        });
      }),
    );
  });

  it.effect('parses CSV incrementally', () =>
    Effect.gen(function* () {
      const text =
        'x,y\r\nhttp://example.org/a,"multi\r\nline ""quoted"""\r\n_:b,42\r\n,plain\r\nhttp://example.org/c,';
      const whole = yield* Results.Csv.parse(text);
      const expected = Predicate.isTagged(whole, 'ResultSet')
        ? whole.bindings.map((binding) => binding.key)
        : [];
      expect(expected).toHaveLength(4);
      yield* Effect.forEach(
        [1, 2, 3, 7, 1000],
        Effect.fnUntraced(function* (size) {
          const events = yield* collect('text/csv', text, size);
          expect(events[0]).toEqual({ _tag: 'Variables', variables: ['x', 'y'] });
          expect(solutions(events).map((solution) => solution.key)).toEqual(expected);
        }),
        { concurrency: 1, discard: true },
      );
      expect(solutions(yield* collect('text/csv', text, 4))[0]?.map.get('y')?.key).toBe(
        Term.literal('multi\r\nline "quoted"').key,
      );
      expect(yield* collect('text/csv', 'true\r\n', 1)).toEqual([{ _tag: 'Boolean', value: true }]);

      const parser = ResultsStream.csv();
      expect(parser.push('x\r\nhttp://a\r\nhttp://b')).toHaveLength(2);
      expect(parser.end()).toHaveLength(1);
      yield* Effect.forEach(
        ['x\r\na\r\nb\r\n"c\r\n', 'x\r\na\r\n"b"c\r\nd\r\n'],
        Effect.fnUntraced(function* (bad) {
          const streamed = yield* Effect.flip(collect('text/csv', bad, 3));
          const buffered = yield* Effect.flip(Results.Csv.parse(bad));
          expect([streamed.line, streamed.column]).toEqual([buffered.line, buffered.column]);
        }),
        { concurrency: 1, discard: true },
      );
    }),
  );

  it('emits solutions before the document is complete', () => {
    const parser = ResultsStream.json();
    expect(parser.push('{"head":{"vars":["x"]},"results":{"bindings":[{"x":{"type":"ur')).toEqual([
      { _tag: 'Variables', variables: ['x'] },
    ]);
    const events = parser.push('i","value":"http://a"}},{"x"');
    expect(events).toHaveLength(1);
    expect(parser.push(':{"type":"bnode","value":"b"}}]}}')).toHaveLength(1);
    expect(parser.end()).toEqual([]);

    const xml = ResultsStream.xml();
    const head =
      '<?xml version="1.0"?><sparql xmlns="http://www.w3.org/2005/sparql-results#"><head><variable name="x"/></head><results><result><binding name="x"><uri>http://a</uri></binding></result>';
    const first = xml.push(head);
    expect(first.map((resultEvent) => resultEvent._tag)).toEqual(['Variables', 'Solution']);
    expect(xml.push('<result/><result><binding name="x"><literal>a</li')).toHaveLength(1);
    expect(xml.push('teral></binding></result></results></sparql>')).toHaveLength(1);
    expect(xml.end()).toEqual([]);
  });

  [1, 1024].forEach((size) => {
    it.effect(`distinguishes zero JSON solutions, one empty solution and false (${size})`, () =>
      Effect.gen(function* () {
        const mediaType = Results.Json.format.mediaType;
        const empty = yield* collect(mediaType, '{"head":{},"results":{"bindings":[]}}', size);
        expect(empty).toEqual([{ _tag: 'Variables', variables: [] }]);

        const single = yield* collect(
          mediaType,
          '{"extra":{"head":{},"boolean":true},"results":{"extra":{"bindings":[{}]},"bindings":[{}]},"head":{"vars":["z","a"]}}',
          size,
        );
        expect(single).toEqual([
          { _tag: 'Solution', bindings: Bindings.empty },
          { _tag: 'Variables', variables: ['z', 'a'] },
        ]);

        const ask = yield* collect(mediaType, '{"boolean":false,"head":{}}', size);
        expect(ask).toEqual([
          { _tag: 'Boolean', value: false },
          { _tag: 'Variables', variables: [] },
        ]);
      }),
    );

    it.effect(`rejects missing, malformed and duplicate JSON results members (${size})`, () =>
      Effect.forEach(
        [
          '[{"head":{},"boolean":false}]',
          '{"head":{}}',
          '{"results":{"bindings":[{}]}}',
          '{"boolean":false}',
          '{"head":{"link":[1]},"boolean":true}',
          '{"head":{},"boolean":"false"}',
          '{"head":{},"results":[]}',
          '{"head":{},"results":{}}',
          '{"head":{},"results":{"bindings":{}}}',
          '{"head":{},"results":{"bindings":[null]}}',
          '{"head":{},"results":{"bindings":[]},"boolean":false}',
          '{"head":{},"boolean":false,"results":{"bindings":[{}]}}',
          '{"head":{},"extra":{"boolean":true,"results":{"bindings":[]}}}',
          '{"extra":{"head":{}},"boolean":true}',
          '{"head":{},"results":{"extra":{"bindings":[]}}}',
          '{"head":{},"he\\u0061d":{},"boolean":true}',
          '{"head":{},"boolean":true,"boolean":false}',
          '{"head":{},"results":{"bindings":[]},"results":{"bindings":[]}}',
          '{"head":{},"results":{"bindings":[{}],"bindings":[]}}',
        ],
        Effect.fnUntraced(function* (text) {
          const error = yield* Effect.flip(collect(Results.Json.format.mediaType, text, size));
          expect(error, text).toBeInstanceOf(Results.ResultsParseError);
          expect(error.format, text).toBe('json');
        }),
        { concurrency: 1, discard: true },
      ),
    );
  });

  it.effect('delivers JSON solutions before a later chunk fails', () =>
    Effect.gen(function* () {
      const input = Stream.concat(
        Stream.succeed('{"head":{},"results":{"bindings":[{}'),
        Stream.succeed(']}} trailing'),
      );
      const seen: Array<string> = [];
      const error = yield* Effect.flip(
        Stream.runForEach(parse(Results.Json.format.mediaType, input), (event) =>
          Effect.sync(() => seen.push(event._tag)),
        ),
      );
      expect(seen).toEqual(['Variables', 'Solution']);
      expect(error).toBeInstanceOf(Results.ResultsParseError);
      expect(error.format).toBe('json');
    }),
  );

  it.effect('accepts members in any order and unknown members', () =>
    Effect.gen(function* () {
      const text =
        '{"results":{"bindings":[{"x":{"type":"literal","value":"v"}}],"distinct":false},"link":["a"],"head":{"vars":["x"],"link":[]}}';
      const events = yield* collect('application/sparql-results+json', text, 5);
      expect(events.map((event) => event._tag)).toEqual(['Solution', 'Variables']);
      const bool = yield* collect('application/json', ' { "head" : { } , "boolean" : false } ', 3);
      expect(bool).toEqual([
        { _tag: 'Variables', variables: [] },
        { _tag: 'Boolean', value: false },
      ]);
      const prefixed = yield* collect(
        'application/sparql-results+xml',
        '<s:sparql xmlns:s="http://www.w3.org/2005/sparql-results#"><s:head><s:variable name="x"/></s:head><s:results><s:result><s:binding name="x"><s:uri>http://a</s:uri></s:binding></s:result></s:results></s:sparql>',
        7,
      );
      expect(solutions(prefixed)).toHaveLength(1);
    }),
  );

  it.effect('reports malformed documents', () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ['application/sparql-results+json', '{"head":{"vars":["x"]},"results":{"bindings":[{"x":'],
        [
          'application/sparql-results+json',
          '{"head":{"vars":["x"]},"results":{"bindings":[{"x":{"type":"nope"}}]}}',
        ],
        ['application/sparql-results+json', 'not json'],
        ['application/sparql-results+json', '{"head":{"vars":[]}} trailing'],
        [
          'application/sparql-results+xml',
          '<sparql xmlns="http://www.w3.org/2005/sparql-results#"><head>',
        ],
        ['text/tab-separated-values', '?x\n<unterminated\n'],
        ['text/tab-separated-values', ''],
      ];
      yield* Effect.forEach(
        cases,
        Effect.fnUntraced(function* ([mediaType, text]) {
          const error = yield* Effect.flip(collect(mediaType, text, 4));
          expect(error._tag, `${mediaType}: ${text}`).toBe('ResultsParseError');
        }),
        { concurrency: 1, discard: true },
      );
      expect(Option.isNone(ResultsStream.parse('text/html', Stream.empty))).toBe(true);
    }),
  );
});
