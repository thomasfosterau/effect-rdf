// What is timed. Each contender is an async function that loads its library and its input (not
// timed) and returns the function to time, whose result is a count the contenders should agree on.
import * as Effect from 'effect/Effect';
import * as data from './data.mjs';

/** Another checkout's `packages/core`, to time a change against the version before it. */
const core = process.env.EFFECT_RDF ?? new URL('../packages/core', import.meta.url).pathname;
const ours = (module) => import(`${core}/src/${module}`);

const iri = (name) => `${data.EX}${name}`;
const range = (length) => Array.from({ length }, (_, index) => index);

/** Our dataset of a Turtle document. */
const ourDataset = async (text) => {
  const { Turtle } = await ours('turtle/index.ts');
  return Effect.runSync(Turtle.parse(text)).dataset;
};

/** N3.js's quads of a Turtle document, which the RDF/JS libraries all read. */
const rdfjsQuads = async (text) => {
  const { Parser } = await import('n3');
  return new Parser().parse(text);
};

const n3Store = async (text) => {
  const { Store } = await import('n3');
  return new Store(await rdfjsQuads(text));
};

const oxigraphStore = async (text) => {
  const { Store } = await import('oxigraph');
  const store = new Store();
  store.load(text, { format: 'ttl' });
  return store;
};

const ourParser = (module, name, text) => async () => {
  const { [name]: format } = await ours(module);
  return () => Effect.runSync(format.parse(text, { baseIri: data.EX })).dataset.size;
};

const n3Parser = (format, text) => async () => {
  const { Parser } = await import('n3');
  return () => new Parser({ format }).parse(text).length;
};

const oxigraphParser = (format, text) => async () => {
  const { parse } = await import('oxigraph');
  return () => parse(text, { format, base_iri: data.EX }).length;
};

/** A streaming parser given the whole document at once. */
const streamingParser = (create, text) => () =>
  new Promise((resolve, reject) => {
    const parser = create();
    let count = 0;
    parser.on('data', () => count++);
    parser.on('error', reject);
    parser.on('end', () => resolve(count));
    parser.write(text);
    parser.end();
  });

export const cases = {};

// Parsing

for (const [name, text, module, format, n3Format, oxigraphFormat] of [
  ['ntriples', data.nt, 'ntriples/index.ts', 'NTriples', 'N-Triples', 'nt'],
  ['nquads', data.nq, 'ntriples/index.ts', 'NQuads', 'N-Quads', 'nq'],
  ['turtle', data.ttl, 'turtle/index.ts', 'Turtle', 'Turtle', 'ttl'],
  ['trig', data.trig, 'turtle/index.ts', 'TriG', 'TriG', 'trig'],
]) {
  cases[`parse-${name}`] = {
    'effect-rdf': () => ourParser(module, format, text())(),
    n3: () => n3Parser(n3Format, text())(),
    oxigraph: () => oxigraphParser(oxigraphFormat, text())(),
  };
}

cases['parse-rdfxml'] = {
  'effect-rdf': () => ourParser('rdfxml/index.ts', 'RdfXml', data.rdfxml())(),
  'rdfxml-streaming-parser': async () => {
    const { RdfXmlParser } = await import('rdfxml-streaming-parser');
    return streamingParser(() => new RdfXmlParser({ baseIRI: data.EX }), data.rdfxml());
  },
  oxigraph: () => oxigraphParser('rdf', data.rdfxml())(),
};

cases['parse-rdfa'] = {
  'effect-rdf': () => ourParser('rdfa/index.ts', 'Rdfa', data.rdfa())(),
  'rdfa-streaming-parser': async () => {
    const { RdfaParser } = await import('rdfa-streaming-parser');
    const options = { baseIRI: data.EX, contentType: 'text/html' };
    return streamingParser(() => new RdfaParser(options), data.rdfa());
  },
};

cases['parse-jsonld'] = {
  'effect-rdf': () => ourParser('jsonld/index.ts', 'JsonLd', JSON.stringify(data.jsonld()))(),
  jsonld: async () => {
    const { default: jsonld } = await import('jsonld');
    const text = JSON.stringify(data.jsonld());
    return async () => (await jsonld.toRDF(JSON.parse(text))).length;
  },
  oxigraph: () => oxigraphParser('jsonld', JSON.stringify(data.jsonld()))(),
};

// JSON-LD

for (const operation of ['expand', 'flatten', 'compact']) {
  const given = data.jsonld();
  const args = operation === 'compact' ? [given, given['@context']] : [given];
  const size = (result) => JSON.stringify(result).length;
  cases[`jsonld-${operation}`] = {
    'effect-rdf': async () => {
      const { JsonLd } = await ours('jsonld/index.ts');
      return () => size(Effect.runSync(JsonLd[operation](...args)));
    },
    jsonld: async () => {
      const { default: jsonld } = await import('jsonld');
      return async () => size(await jsonld[operation](...args));
    },
  };
}

cases['jsonld-from-rdf'] = {
  'effect-rdf': async () => {
    const { JsonLd } = await ours('jsonld/index.ts');
    const dataset = await ourDataset(data.ttl(2000));
    return () => Effect.runSync(JsonLd.fromRdf(dataset)).length;
  },
  jsonld: async () => {
    const { default: jsonld } = await import('jsonld');
    const quads = await rdfjsQuads(data.ttl(2000));
    return async () => (await jsonld.fromRDF(quads)).length;
  },
};

// Serializing. The results are not compared: each library lays its output out its own way.

for (const [name, module, format, n3Format, oxigraphFormat] of [
  ['ntriples', 'ntriples/index.ts', 'NTriples', 'N-Triples', 'nt'],
  ['turtle', 'turtle/index.ts', 'Turtle', 'Turtle', 'ttl'],
]) {
  const prefixes = name === 'turtle' ? { ex: data.EX } : {};
  cases[`write-${name}`] = {
    'effect-rdf': async () => {
      const { [format]: writer } = await ours(module);
      const PrefixMap = await ours('PrefixMap.ts');
      const dataset = await ourDataset(data.ttl());
      const options = name === 'turtle' ? { prefixes: PrefixMap.make(prefixes) } : {};
      return () => void Effect.runSync(writer.serialize(dataset, options));
    },
    n3: async () => {
      const { Writer } = await import('n3');
      const quads = await rdfjsQuads(data.ttl());
      return () => {
        const writer = new Writer({ format: n3Format, prefixes });
        writer.addQuads(quads);
        writer.end(() => {});
      };
    },
    oxigraph: async () => {
      const { defaultGraph } = await import('oxigraph');
      const store = await oxigraphStore(data.ttl());
      const options = { format: oxigraphFormat, from_graph_name: defaultGraph() };
      if (name === 'turtle') options.prefixes = prefixes;
      return () => void store.dump(options);
    },
  };
}

cases['write-rdfxml'] = {
  'effect-rdf': async () => {
    const { RdfXml } = await ours('rdfxml/index.ts');
    const PrefixMap = await ours('PrefixMap.ts');
    const dataset = await ourDataset(data.ttl());
    const options = { prefixes: PrefixMap.make({ ex: data.EX }) };
    return () => void Effect.runSync(RdfXml.serialize(dataset, options));
  },
  oxigraph: async () => {
    const { defaultGraph } = await import('oxigraph');
    const store = await oxigraphStore(data.ttl());
    return () => void store.dump({ format: 'rdf', from_graph_name: defaultGraph() });
  },
};

// Datasets

cases['dataset-load'] = {
  'effect-rdf': async () => {
    const Dataset = await ours('Dataset.ts');
    const Term = await ours('Term.ts');
    const quads = [...(await ourDataset(data.ttl()))];
    const subject = Term.namedNode(iri('p42'));
    return () => Dataset.match(Dataset.fromIterable(quads), { subject }).length;
  },
  n3: async () => {
    const { DataFactory, Store } = await import('n3');
    const quads = await rdfjsQuads(data.ttl());
    const subject = DataFactory.namedNode(iri('p42'));
    return () => new Store(quads).getQuads(subject, null, null, null).length;
  },
  '@rdfjs/dataset': async () => {
    const { default: factory } = await import('@rdfjs/dataset');
    const { DataFactory } = await import('n3');
    const quads = await rdfjsQuads(data.ttl());
    const subject = DataFactory.namedNode(iri('p42'));
    return () => factory.dataset(quads).match(subject).size;
  },
  oxigraph: async () => {
    const { namedNode, Store } = await import('oxigraph');
    const quads = (await oxigraphStore(data.ttl())).match();
    return () => new Store(quads).match(namedNode(iri('p42'))).length;
  },
};

// A thousand lookups each, but for the last, whose 20 return 10,000 statements each
for (const [name, patterns] of Object.entries({
  subject: range(1000).map((i) => [`p${i}`, null, null]),
  'subject-predicate': range(1000).map((i) => [`p${i}`, 'name', null]),
  'predicate-object': range(1000).map((i) => [null, 'city', `city${i % 100}`]),
  statement: range(1000).map((i) => [`p${i}`, 'city', `city${i % 100}`]),
  predicate: range(20).map(() => [null, 'name', null]),
})) {
  const lookups = (namedNode, count) => {
    const terms = patterns.map((pattern) => pattern.map((name) => name && namedNode(iri(name))));
    return () => terms.reduce((total, pattern) => total + count(...pattern), 0);
  };
  cases[`match-${name}`] = {
    'effect-rdf': async () => {
      const Dataset = await ours('Dataset.ts');
      const Term = await ours('Term.ts');
      const dataset = await ourDataset(data.ttl());
      return lookups(
        Term.namedNode,
        (subject, predicate, object) =>
          Dataset.match(dataset, {
            ...(subject && { subject }),
            ...(predicate && { predicate }),
            ...(object && { object }),
          }).length,
      );
    },
    n3: async () => {
      const { DataFactory } = await import('n3');
      const store = await n3Store(data.ttl());
      return lookups(DataFactory.namedNode, (...terms) => store.getQuads(...terms, null).length);
    },
    oxigraph: async () => {
      const { namedNode } = await import('oxigraph');
      const store = await oxigraphStore(data.ttl());
      return lookups(namedNode, (...terms) => store.match(...terms).length);
    },
  };
}

// 10,000 statements, one at a time; ours makes a new immutable dataset for each
cases['dataset-add'] = {
  'effect-rdf': async () => {
    const Dataset = await ours('Dataset.ts');
    const quads = [...(await ourDataset(data.ttl(1000)))];
    return () => quads.reduce((dataset, quad) => Dataset.add(dataset, quad), Dataset.empty).size;
  },
  n3: async () => {
    const { Store } = await import('n3');
    const quads = await rdfjsQuads(data.ttl(1000));
    return () => {
      const store = new Store();
      for (const quad of quads) store.addQuad(quad);
      return store.size;
    };
  },
};

cases.isomorphic = {
  'effect-rdf': async () => {
    const Dataset = await ours('Dataset.ts');
    const { isomorphic } = await ours('Isomorphism.ts');
    const left = [...(await ourDataset(data.ttl(1000)))];
    const right = [...(await ourDataset(data.nt(1000)))].toReversed();
    return () => isomorphic(Dataset.fromIterable(left), Dataset.fromIterable(right));
  },
  'rdf-isomorphic': async () => {
    const { isomorphic } = await import('rdf-isomorphic');
    const left = await rdfjsQuads(data.ttl(1000));
    const right = (await rdfjsQuads(data.nt(1000))).toReversed();
    return () => isomorphic(left, right);
  },
};

cases.canonicalize = {
  'effect-rdf': async () => {
    const Dataset = await ours('Dataset.ts');
    const { Canonicalization } = await ours('canonicalization/index.ts');
    const quads = [...(await ourDataset(data.ttl(2000)))];
    return () =>
      Effect.runSync(Canonicalization.canonicalize(Dataset.fromIterable(quads))).nquads.length;
  },
  'rdf-canonize': async () => {
    const { canonize } = await import('rdf-canonize');
    const quads = await rdfjsQuads(data.ttl(2000));
    const options = { algorithm: 'RDFC-1.0', format: 'application/n-quads' };
    return async () => (await canonize(quads, options)).length;
  },
};

// SPARQL

const queries = Object.values(data.queries);
const parseAll = (parse) => () => {
  for (const _ of range(50)) for (const query of queries) parse(query);
};
cases['sparql-parse'] = {
  'effect-rdf': async () => {
    const { Parser } = await ours('sparql/index.ts');
    return parseAll((query) => Effect.runSync(Parser.parseQuery(query)));
  },
  '@traqula/parser-sparql-1-2': async () => {
    const { Parser } = await import('@traqula/parser-sparql-1-2');
    const parser = new Parser();
    return parseAll((query) => parser.parse(query));
  },
};

for (const [name, query] of Object.entries(data.queries)) {
  cases[`sparql-${name}`] = {
    'effect-rdf': async () => {
      const { Engine, Results, Store } = await ours('sparql/index.ts');
      const store = Effect.runSync(Store.makeMemory(await ourDataset(data.ttl())));
      const collected = Engine.make(store).select(query).pipe(Effect.flatMap(Results.collect));
      return async () => (await Effect.runPromise(collected)).bindings.length;
    },
    '@comunica/query-sparql-rdfjs': async () => {
      const { QueryEngine } = await import('@comunica/query-sparql-rdfjs');
      const sources = [await n3Store(data.ttl())];
      const engine = new QueryEngine();
      return async () => (await (await engine.queryBindings(query, { sources })).toArray()).length;
    },
    oxigraph: async () => {
      const store = await oxigraphStore(data.ttl());
      return () => store.query(query).length;
    },
  };
}

// Validation: 2,000 people, of whom 25 fail

cases.shacl = {
  'effect-rdf': async () => {
    const { Validator } = await ours('shacl/index.ts');
    const dataset = await ourDataset(data.ttl(2000));
    const shapes = await ourDataset(data.shapes);
    return async () =>
      (await Effect.runPromise(Validator.validate(dataset, shapes))).results.length;
  },
  'rdf-validate-shacl': async () => {
    const { default: Validator } = await import('rdf-validate-shacl');
    const dataset = await n3Store(data.ttl(2000));
    const shapes = await n3Store(data.shapes);
    return async () => (await new Validator(shapes).validate(dataset)).results.length;
  },
  'shacl-engine': async () => {
    const { Validator } = await import('shacl-engine');
    const { default: factory } = await import('rdf-ext');
    const dataset = factory.dataset(await rdfjsQuads(data.ttl(2000)));
    const shapes = factory.dataset(await rdfjsQuads(data.shapes));
    return async () =>
      (await new Validator(shapes, { factory }).validate({ dataset })).results.length;
  },
};

const failures = (results) => results.filter((result) => result.status !== 'conformant').length;
cases.shex = {
  'effect-rdf': async () => {
    const { ShExC, Validator } = await ours('shex/index.ts');
    const Term = await ours('Term.ts');
    const dataset = await ourDataset(data.ttl(2000));
    const schema = Effect.runSync(ShExC.parse(data.shex));
    const map = range(2000).map((i) => ({
      node: Term.namedNode(iri(`p${i}`)),
      shape: iri('PersonShape'),
    }));
    return async () =>
      failures((await Effect.runPromise(Validator.validate(dataset, schema, map))).results);
  },
  '@shexjs/validator': async () => {
    const { ShExValidator } = await import('@shexjs/validator');
    const parser = await import('@shexjs/parser');
    const neighborhood = await import('@shexjs/neighborhood-rdfjs');
    const schema = (parser.construct ?? parser.default.construct)(data.EX).parse(data.shex);
    const store = await n3Store(data.ttl(2000));
    const connect = neighborhood.ctor ?? neighborhood.default.ctor;
    const map = range(2000).map((i) => ({ node: iri(`p${i}`), shape: iri('PersonShape') }));
    return () => failures(new ShExValidator(schema, connect(store)).validateShapeMap(map));
  },
};

// Entailment. N3.js runs the five rules that add most; ours also adds RDFS's axioms, so the counts differ.
cases['rdfs-closure'] = {
  'effect-rdf': async () => {
    const Rdfs = await ours('Rdfs.ts');
    const dataset = await ourDataset(data.hierarchy());
    return () => void Rdfs.closure(dataset).size;
  },
  n3: async () => {
    const { Parser, Reasoner, Store } = await import('n3');
    const rules = new Store(new Parser({ format: 'text/n3' }).parse(data.rdfsRules));
    const quads = await rdfjsQuads(data.hierarchy());
    return () => {
      const store = new Store(quads);
      new Reasoner(store).reason(rules);
    };
  },
};
