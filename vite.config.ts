/**
 * Root config: the repo-wide format / lint / staged passes and the root tasks.
 * Each package's own tasks come from `vite.package.ts`; a new package adds
 * itself to `packages` below.
 */

import { defineConfig } from 'vite-plus';
import { recommended } from '@effect/tsgo/oxlint-presets';
import effect from '@enfect/oxlint';

const packages = ['effect-rdf', 'effect-sparql-node', 'effect-rdf-domain'].map(
  (name) => `@thomasfosterau/${name}`,
);

export default defineConfig({
  // Staged-file checks run by `vp staged` (pre-commit).
  staged: {
    '*.{js,ts,json,md}': 'vp check --fix',
  },
  fmt: {
    singleQuote: true,
    semi: true,
    printWidth: 100,
    ignorePatterns: [
      '**/dist/**',
      '**/coverage/**',
      '**/test/fixtures/**',
      '.test-suites/**',
      'pnpm-lock.yaml',
      '**/CHANGELOG.md',
    ],
  },
  lint: {
    ignorePatterns: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/test/fixtures/**',
      '.test-suites/**',
      // Plain JavaScript over packages installed only there
      'comparison/**',
    ],
    extends: [recommended, effect.configs.recommended],
    plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'import', 'promise', 'jsdoc'],
    categories: {
      correctness: 'error',
      suspicious: 'error',
      perf: 'error',
    },
    rules: {
      // `PrefixMap.make`, `Namespace.make`, `JsonLdError.make` and the rest build
      // plain values, not services; the rule matches the `make` name alone.
      'effect/no-service-constructor-imports': 'off',
      'no-console': 'error',
      'eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      'eslint/prefer-const': 'error',
      // `_tag` is the discriminant of every Effect tagged union (`Data.TaggedEnum`,
      // `Schema.TaggedClass`, the AST and term types).
      'eslint/no-underscore-dangle': ['error', { allow: ['_tag'] }],
      // Every export's doc comment carries `@since` and `@category` (AGENTS.md).
      'jsdoc/check-tag-names': ['error', { definedTags: ['since', 'category'] }],
      // `Shape` is this workspace's (and Effect 4's) name for a service's
      // interface — `Context.Service<X, XShape>()` (AGENTS.md) — and in the
      // SHACL and ShEx packages "shape" is the specifications' own domain
      // term (`sh:NodeShape`, ShEx shape expressions). Neither is a
      // structural description the rule could rename away.
      'effect/no-shape-in-symbol-names': 'off',
      // The `…Schema` constants sit beside the domain type of the same name
      // (`Term.NamedNode` is the interface, `Term.NamedNodeSchema` its
      // schema; `ValidationReport` the class, `ValidationReportSchema` its
      // JSON encoding), so the domain name the rule asks for is already taken
      // by the type it describes.
      'effect/avoid-schema-suffix': 'off',

      // Absence is `Option`; the overrides below list the wire shapes and
      // hot paths that keep JavaScript's `undefined` / `null`, with why.
      'effect/prefer-option-over-null': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    overrides: [
      // Run by Node and Vite themselves, outside any Effect runtime.
      {
        files: ['scripts/bundle-budgets.ts', 'scripts/pure-calls.ts'],
        rules: {
          'effect/avoid-direct-json': 'off',
          'effect/avoid-native-fetch': 'off',
          'effect/avoid-native-object-helpers': 'off',
          'effect/avoid-node-imports': 'off',
          'effect/avoid-process-env': 'off',
          'effect/avoid-sync-fs': 'off',
          'effect/avoid-try-catch': 'off',
          'effect/avoid-untagged-errors': 'off',
          'effect/casting-awareness': 'off',
          'effect/imperative-loops': 'off',
          'effect/no-length-comparison': 'off',
          'effect/no-runtime-typeof': 'off',
          'effect/no-unsafe-dictionary-type': 'off',
          'effect/prefer-array-match': 'off',
          'effect/prefer-effect-is': 'off',
          'effect/prefer-option-over-null': 'off',
          'effect/use-command-executor-service': 'off',
          'effect/use-console-service': 'off',
          'effect/use-filesystem-service': 'off',
          'effect/use-path-service': 'off',
        },
      },
      // `Term` exports its own `Predicate` type, so `effect/Predicate` can't take
      // that name there.
      {
        files: ['packages/core/src/Term.ts'],
        rules: { 'effect/prefer-namespace-imports': 'off' },
      },
      // Each schema here checks an interface written out beside it (`Shape`,
      // `TripleExpr`), since the types are recursive; that interface is its type.
      {
        files: ['packages/core/src/shex/ShExJ.ts'],
        rules: { 'effect/require-schema-type-alias': 'off' },
      },
      // The RDF/JS data model spells an absent direction `''` or `null`, and
      // these interfaces mirror it for interop with RDF/JS libraries.
      {
        files: ['packages/core/src/RdfJs.ts'],
        rules: { 'effect/prefer-option-over-null': 'off' },
      },
      // JSON spells an absent value `null`; these are the JSON values JSON-LD documents are made of.
      {
        files: ['packages/core/src/jsonld/internal/json.ts'],
        rules: { 'effect/prefer-option-over-null': 'off' },
      },
      // The SPARQL AST and algebra mirror the grammar's optional parts (a
      // query without LIMIT, a pattern without a dataset clause), and the
      // generator and translator read them as such.
      {
        files: ['packages/core/src/sparql/Ast.ts', 'packages/core/src/sparql/Algebra.ts'],
        rules: { 'effect/prefer-option-over-null': 'off' },
      },
      // JavaScript's own spelling: a regex group that did not take part in a
      // match is `undefined`, and the results round trip compares rows of the
      // evaluator's bindings, where an unbound variable is `undefined`.
      {
        files: [
          'packages/core/test/Regex.test.ts',
          'packages/core/test/sparql/ResultsRoundTrip.test.ts',
        ],
        rules: { 'effect/prefer-option-over-null': 'off' },
      },
      // The evaluator's per-solution paths: an unbound variable or a wildcard
      // quad position is `undefined`, so matching and binding allocate no
      // `Option` per row. `Bindings.get` is the `Option` twin for callers.
      {
        files: [
          'packages/core/src/sparql/Bindings.ts',
          'packages/core/src/sparql/Expression.ts',
          'packages/core/src/sparql/Functions.ts',
          'packages/core/src/sparql/Store.ts',
          'packages/core/src/sparql/internal/patternJoin.ts',
          'packages/core/src/sparql/internal/row.ts',
          'packages/core/src/sparql/sql/Dialect.ts',
          'packages/core/src/sparql/sql/Translation.ts',
        ],
        rules: { 'effect/prefer-option-over-null': 'off' },
      },
      // The dataset's index and the parts of it not built yet: read for every
      // pattern matched and, in the index, compared for every quad.
      {
        files: ['packages/core/src/Dataset.ts', 'packages/core/src/internal/quadIndex.ts'],
        rules: { 'effect/prefer-option-over-null': 'off' },
      },
      // The term guards take `unknown`, and the functions beside them call the
      // guards with terms.
      {
        files: ['packages/core/src/Term.ts'],
        rules: { 'effect/no-known-value-widening': 'off' },
      },
      // Build/test configs are evaluated by Vite and Vitest in bare Node,
      // before any Effect runtime exists — there is no `Config` provider to
      // read from and no `FileSystem` service to call, so `process.env` and
      // `node:*` are the only things that work there. The Effect preset's
      // service rules have no satisfiable fix in these files.
      {
        files: ['**/vite.config.ts', 'vite.package.ts', 'scripts/**'],
        rules: {
          'effect/avoid-node-imports': 'off',
          'effect/avoid-sync-fs': 'off',
          'effect/avoid-process-env': 'off',
          'effect/imperative-loops': 'off',
          'effect/no-length-comparison': 'off',
          'effect/prefer-array-match': 'off',
          'effect/avoid-native-object-helpers': 'off',
          'effect/use-console-service': 'off',
          'effect/use-filesystem-service': 'off',
          'effect/use-path-service': 'off',
          // A build script's console output is its report.
          'no-console': 'off',
          // A config failure is a thrown `Error`, which Vite reports.
          'effect/avoid-untagged-errors': 'off',
          // `...(x === undefined ? {} : { x })` is how a vitest option is left
          // unset under `exactOptionalPropertyTypes`.
          'effect/no-conditional-empty-object-spread': 'off',
        },
      },
      // Test harnesses and benchmarks run outside any Effect runtime: the
      // conformance suites are discovered from disk while vitest collects
      // (`describe.skipIf(!exists)`, reading `RDF_TEST_SUITES`), synchronously
      // and before any layer exists, and a test body or a `bench/*.ts` script
      // IS the runtime boundary that `effect-run-in-body` asks for. A
      // benchmark's console output is its product.
      {
        files: ['packages/*/test/**', 'packages/*/bench/**'],
        rules: {
          'effect/avoid-node-imports': 'off',
          'effect/avoid-sync-fs': 'off',
          'effect/avoid-process-env': 'off',
          'effect/use-filesystem-service': 'off',
          'effect/use-path-service': 'off',
          'effect/use-console-service': 'off',
          'effect/effect-run-in-body': 'off',
          // Tests are written on `@effect/vitest` (`it.effect`, `layer`),
          // which Effect marks unstable as a whole, and exercise the same
          // unstable modules as the sources below.
          'effecttsgo/unstable-api-usage': 'off',
        },
      },
      // A benchmark's console output is its product: each `bench/*.ts`
      // script prints its timings and nothing else reads them.
      {
        files: ['packages/*/bench/**'],
        rules: { 'no-console': 'off' },
      },
      // `postMessage` here is a worker thread's, which has no target origin.
      {
        files: [
          'packages/sparql-node/src/internal/worker.ts',
          'packages/sparql-node/src/internal/workerPool.ts',
        ],
        rules: { 'unicorn/require-post-message-target-origin': 'off' },
      },
      // The entry of a worker thread: nothing above it could run its effects.
      {
        files: ['packages/sparql-node/src/internal/worker.ts'],
        rules: { 'effect/effect-run-in-body': 'off' },
      },
      // The server benchmark forks the server and times it over bare `node:http`:
      // an `HttpClient`'s own work per request would be part of every latency.
      {
        files: ['packages/sparql-node/bench/**'],
        rules: {
          'effect/use-command-executor-service': 'off',
          'effect/use-http-client-service': 'off',
        },
      },
      // Effect 4.1 ships HTTP, SQL, AI, the CLI, `FileSystem` / `Path` and
      // `Graph` only in its "unstable" tier: the marker states their
      // stability, it does not point at a stable alternative. These are the
      // sources built on them, and only these: the SPARQL protocol server,
      // client, SQL store and AI tools; effect-sparql-node (the Node server,
      // CLI and `HttpApi`); the JSON-LD `DocumentLoader` over `HttpClient`;
      // `Serialization`'s file helpers; and `Dataset`'s `Graph` conversion. A
      // new use anywhere else is still reported.
      {
        files: [
          'packages/core/src/sparql/**',
          'packages/core/src/jsonld/DocumentLoader.ts',
          'packages/core/src/Serialization.ts',
          'packages/core/src/Dataset.ts',
          'packages/sparql-node/src/**',
          'packages/sparql-node/bin/**',
          'packages/domain/src/Cli.ts',
          'packages/domain/bin/**',
        ],
        rules: { 'effecttsgo/unstable-api-usage': 'off' },
      },
      // The package's one native `JSON.parse`: `Schema.fromJsonString`
      // replaces the engine's SyntaxError with "Expected a valid JSON
      // string", and the parsers' error messages (and the positions in them)
      // are part of their contract.
      {
        files: ['packages/core/src/internal/json.ts'],
        rules: { 'effect/avoid-direct-json': 'off' },
      },
      // Public signatures over arbitrary JSON-LD / ShExJ / N3 JSON: a JSON-LD
      // `input`, `context` or `frame` is any JSON value (and `Input` admits
      // `object` so caller interfaces without an index signature are
      // assignable), the static document loader maps URLs to parsed JSON, and
      // the processor is written over `JsonObject`. `decode` / `fromJson` are
      // the parse-at-the-boundary entry points, `equals` takes anything by
      // contract, and `toJSON` / `toJson` return JSON. Narrowing any of them
      // is a breaking API change.
      {
        files: [
          'packages/core/src/jsonld/JsonLd.ts',
          'packages/core/src/jsonld/DocumentLoader.ts',
          'packages/core/src/jsonld/internal/util.ts',
          'packages/core/src/n3/Model.ts',
          'packages/core/src/shex/ShExJ.ts',
          'packages/core/src/shex/ShapeMap.ts',
        ],
        rules: {
          'effect/no-object-parameters': 'off',
          'effect/no-unknown-parameters': 'off',
          'effect/no-unknown-returns': 'off',
          'effect/no-known-value-widening': 'off',
          'effect/no-unsafe-dictionary-type': 'off',
        },
      },
      // `Term.Object` is the RDF object-position type this module exports
      // (it shadows the global name, which is all the rule sees), and
      // `equals(that: unknown)` (on `KeyedValue`) compares with any value.
      {
        files: ['packages/core/src/Term.ts', 'packages/core/src/internal/keyed.ts'],
        rules: { 'effect/avoid-object-type': 'off', 'effect/no-unknown-parameters': 'off' },
      },
      // `Xsd` maps literal values, it never reads the clock: epoch millis come
      // from `setUTCFullYear` (correct for years 0–99, where `Date.UTC` is
      // not), and the public `toJs` returns a JS `Date` that may be invalid
      // where `DateTime` would refuse it.
      {
        files: ['packages/core/src/Xsd.ts'],
        rules: { 'effect/use-clock-service': 'off' },
      },
      // `num` / `str` coerce the driver's result cells at the I/O boundary:
      // `effect/sql` types rows as `unknown`, and pg returns strings where
      // SQLite returns numbers.
      {
        files: [
          'packages/core/src/sparql/sql/SqlStore.ts',
          'packages/core/src/sparql/sql/internal/decode.ts',
        ],
        rules: { 'effect/no-unknown-parameters': 'off' },
      },
      // The SPARQL server's Node runtime boundary: the `bin/` launcher picks
      // `dist/` or `src/` before any Effect runtime exists, the CLI needs
      // `node:util` `parseArgs` and reads the files it is given, and the
      // listener is a `node:http` server handed to `NodeHttpServer.layer`
      // (a server, not the HTTP client the rule is about).
      {
        files: [
          'packages/sparql-node/bin/**',
          'packages/sparql-node/src/Cli.ts',
          'packages/domain/bin/**',
          'packages/domain/src/Cli.ts',
          'packages/sparql-node/src/NodeSparqlServer.ts',
          // The worker pool: `node:worker_threads`, and `node:v8` to encode once for all workers.
          'packages/sparql-node/src/internal/changes.ts',
          'packages/sparql-node/src/internal/worker.ts',
          'packages/sparql-node/src/internal/workerPool.ts',
        ],
        rules: {
          'effect/avoid-node-imports': 'off',
          'effect/avoid-sync-fs': 'off',
          'effect/use-filesystem-service': 'off',
          'effect/use-path-service': 'off',
          'effect/use-http-client-service': 'off',
          // `Cli.ts` is the server's application entry point, where the
          // rule says layers belong.
          'effecttsgo/strict-effect-provide': 'off',
        },
      },
      // Synchronous public APIs over a pure, in-memory `Stream`:
      // `Results.serializeString` and the client's push-based `Incremental`
      // parser run the Effect-returning serializer / codec to completion.
      {
        files: ['packages/core/src/sparql/Results.ts', 'packages/core/src/sparql/ResultsStream.ts'],
        rules: { 'effect/effect-run-in-body': 'off' },
      },
      // The RDF/XML tree builder handles every SAX event of a document: a
      // `switch` on the tag, as effect-xml's own lexer does (its AGENTS.md:
      // `$match` / `$is` cost a third of the throughput there, since one
      // shared function per program goes megamorphic).
      {
        files: ['packages/core/src/rdfxml/internal/builder.ts'],
        rules: {
          'effect/prefer-match-over-switch': 'off',
          'effect/avoid-direct-tag-checks': 'off',
        },
      },
      // The SPARQL parser's per-token `hook` / `take` combinators catch the
      // parse failure they throw; a `Result` per token is the per-step
      // allocation AGENTS.md keeps out of hot loops.
      {
        files: ['packages/core/src/sparql/internal/parser.ts'],
        rules: { 'effect/avoid-try-catch': 'off' },
      },
      // Measured hot paths that step a cursor or a fixpoint until a
      // condition holds: the lexers and parsers, the writers' scans, the
      // regex compiler and matcher, the isomorphism and entailment searches, the
      // OWL tableau, the RIF rule engine, the dataset index, IRI resolution, the inference rounds, the hash functions
      // and the canonicalisation that runs them in its inner loop. A plain
      // `for` / `while` is the fastest form and keeps the stop condition in
      // the loop header (see `bench`, `bench:turtle`, `bench:sparql`,
      // `bench:n3`, `bench:rdfxml`).
      {
        files: [
          'packages/core/src/Dataset.ts',
          'packages/core/src/Entailment.ts',
          'packages/core/src/Iri.ts',
          'packages/core/src/Isomorphism.ts',
          'packages/core/src/Rdfs.ts',
          'packages/core/src/internal/datatypes.ts',
          'packages/core/src/canonicalization/internal/codePoints.ts',
          'packages/core/src/canonicalization/internal/rdfc10.ts',
          'packages/core/src/internal/hash.ts',
          'packages/core/src/internal/quadIndex.ts',
          'packages/core/src/internal/regex.ts',
          'packages/core/src/n3/Isomorphism.ts',
          'packages/core/src/n3/Mapping.ts',
          'packages/core/src/n3/Model.ts',
          'packages/core/src/n3/Reasoner.ts',
          'packages/core/src/n3/internal/lists.ts',
          'packages/core/src/n3/internal/parser.ts',
          'packages/core/src/n3/internal/writer.ts',
          'packages/core/src/ntriples/internal/lineParser.ts',
          'packages/core/src/owl/internal/**',
          'packages/core/src/rdfa/internal/processor.ts',
          'packages/core/src/rdfa/internal/writer.ts',
          'packages/core/src/rdfa/internal/xml.ts',
          'packages/core/src/structured/internal/microdata.ts',
          'packages/core/src/rdfxml/internal/builder.ts',
          'packages/core/src/rif/internal/**',
          'packages/core/src/sparql/Optimizer.ts',
          'packages/core/src/sparql/internal/direct.ts',
          'packages/core/src/sparql/internal/evaluator.ts',
          'packages/core/src/sparql/internal/patternJoin.ts',
          'packages/core/src/sparql/internal/patterns.ts',
          'packages/core/src/sparql/internal/row.ts',
          'packages/core/src/sparql/internal/lexer.ts',
          'packages/core/src/sparql/internal/parser.ts',
          'packages/core/src/sparql/internal/values.ts',
          'packages/core/src/sparql/sql/internal/decode.ts',
          'packages/core/src/turtle/internal/parser.ts',
          'packages/core/src/turtle/internal/writer.ts',
        ],
        rules: { 'effect/imperative-loops': 'off' },
      },
      // Hash N-Degree Quads threads an identifier issuer from each step to the
      // next and abandons an ordering part-way: a sequential fold with an early
      // exit, which `Effect.forEach` cannot express.
      {
        files: ['packages/core/src/canonicalization/internal/rdfc10.ts'],
        rules: { 'effect/yield-in-for-loop': 'off' },
      },
      // The oracle for the OWL reasoner tries every interpretation of a few
      // elements, hundreds of thousands for each ontology.
      {
        files: ['packages/core/test/owl/support/random.ts'],
        rules: { 'effect/imperative-loops': 'off' },
      },
      // String- and number-keyed maps on hot paths (SPARQL solution mappings,
      // hash joins and indexes; the N3 parser, writer, reasoner and
      // isomorphism; the JSON-LD active context; the RDFa list and label maps; the
      // OWL tableau and the names it answers with; the RIF facts and their indexes; the canonicalisation state; RDFS closure; the dataset's term
      // numbers and batches of updates, and the ones sent to SPARQL workers; blank node labels; the names the N-Triples and Turtle parsers
      // have read and the Turtle writer's plan) are native `Map`s: these keys
      // need no hashing, and a `MutableHashMap` lookup costs a `dual` call and
      // an `Option` each.
      {
        files: [
          'packages/core/src/Dataset.ts',
          'packages/core/src/Isomorphism.ts',
          'packages/core/src/Rdfs.ts',
          'packages/core/src/canonicalization/internal/rdfc10.ts',
          'packages/core/src/internal/nodeCache.ts',
          'packages/core/src/internal/quadIndex.ts',
          'packages/core/src/internal/regex.ts',
          'packages/core/src/jsonld/JsonLd.ts',
          'packages/core/src/jsonld/internal/compact.ts',
          'packages/core/src/jsonld/internal/context.ts',
          'packages/core/src/n3/Isomorphism.ts',
          'packages/core/src/n3/Mapping.ts',
          'packages/core/src/n3/Reasoner.ts',
          'packages/core/src/n3/internal/lists.ts',
          'packages/core/src/n3/internal/parser.ts',
          'packages/core/src/n3/internal/writer.ts',
          'packages/core/src/ntriples/internal/**',
          'packages/core/src/owl/**',
          'packages/core/src/rdfa/internal/processor.ts',
          'packages/core/src/rdfa/internal/writer.ts',
          'packages/core/src/rdfa/internal/xml.ts',
          'packages/core/src/structured/internal/microdata.ts',
          'packages/core/src/turtle/internal/**',
          'packages/core/src/rif/**',
          'packages/core/src/sparql/internal/stringMap.ts',
          'packages/core/src/sparql/owl/internal/**',
          'packages/core/src/sparql/sql/internal/decode.ts',
          'packages/core/test/owl/support/**',
          'packages/sparql-node/src/internal/changes.ts',
        ],
        rules: { 'effect/avoid-native-object-helpers': 'off' },
      },
      // Three assertions TypeScript cannot check, each on a type whose keys
      // are correlated one by one with a tuple or union the value was built
      // from by iteration: `Namespace.vocabulary` (`{ [K in Terms]:
      // NamedNode<`${Base}${K}`> }`), `QueryBuilder.vars` (`{ [K in
      // N[number]]: Variable<K> }`) and `QueryBuilder.execute`'s rows (the
      // projection lives only in the builder's type parameters; checking a
      // row against it at run time is the per-row validation AGENTS.md keeps
      // out of the evaluator). And `Term.tripleFromJson`: `TermJson.Triple`
      // types its positions as any ground term on purpose, so an ill-formed
      // triple decodes and `isWellFormed` (or the codec) rejects it; the two
      // assertions there are that documented contract. Every other `as` in
      // the workspace is an error.
      // An entity's declared fields are data schemas, but `Schema.Struct.Fields`
      // types their services as `unknown`: `RdfEncoding` states that they need
      // none once, where it builds the codec of a type's exposed fields, and
      // states the decoded instance's type, which follows from the plan it
      // decoded through.
      {
        files: ['packages/domain/src/RdfEncoding.ts'],
        rules: {
          'typescript/no-unsafe-type-assertion': 'off',
          'effect/casting-awareness': 'off',
        },
      },
      {
        files: [
          'packages/core/src/Namespace.ts',
          'packages/core/src/Term.ts',
          'packages/core/src/sparql/QueryBuilder.ts',
        ],
        rules: {
          'typescript/no-unsafe-type-assertion': 'off',
          'effect/casting-awareness': 'off',
        },
      },
      // The rule engine's generators are plain ones that pause long work, and the
      // SPARQL engine's enumerate solutions; no `Effect` is run in their loops.
      {
        files: [
          'packages/core/src/rif/internal/engine.ts',
          'packages/core/src/sparql/internal/direct.ts',
        ],
        rules: { 'effect/yield-in-for-loop': 'off' },
      },
      // These patterns name the C0 controls because the grammars they
      // implement do: N-Triples / Turtle string escaping, the IRIREF
      // exclusion set (SPARQL, Turtle, N3) and BCP 47's ASCII-only language
      // ranges. The control characters are the point, not an accident.
      {
        files: [
          'packages/core/src/Term.ts',
          'packages/core/src/n3/internal/parser.ts',
          'packages/core/src/n3/internal/writer.ts',
          'packages/core/src/ntriples/Lexical.ts',
          'packages/core/src/sparql/internal/lexer.ts',
          'packages/core/src/sparql/sql/Translation.ts',
        ],
        rules: { 'eslint/no-control-regex': 'off' },
      },
      // `xsd:double` and `xsd:float` have `NaN`, `INF` and `-INF` in their
      // value spaces, so their codecs (and the tests that pin them) need the
      // non-finite `Schema.Number`.
      {
        files: ['packages/core/src/TermCodec.ts', 'packages/core/test/Xsd.test.ts'],
        rules: { 'effecttsgo/schema-number': 'off' },
      },
      {
        files: ['**/*.test.ts'],
        plugins: ['vitest'],
        rules: {
          // Conformance suites name a `describe` after a manifest path held
          // in a variable; the rule cannot see that it is a string.
          'vitest/valid-title': ['error', { ignoreTypeOfDescribeName: true }],
          // Vitest's `expect(value, message)` takes a failure message.
          'vitest/valid-expect': ['error', { maxArgs: 2 }],
          'vitest/no-standalone-expect': [
            'error',
            {
              additionalTestBlockFunctions: [
                'it.effect',
                'it.scoped',
                'it.live',
                'it.scopedLive',
                'it.layer',
                'it.effect.each',
                'it.effect.prop',
                'layer',
              ],
            },
          ],
        },
      },
      // The conformance suites name each case after its manifest entry, a
      // string the rule (which reads no types) cannot see is one.
      {
        files: [
          'packages/core/test/shex/*.conformance.test.ts',
          'packages/core/test/shex/Printer.test.ts',
        ],
        plugins: ['vitest'],
        rules: { 'vitest/valid-title': 'off' },
      },
      // A skipped conformance case stays listed, with its reason in its
      // title (AGENTS.md), and a suite's pass counts are its report.
      {
        files: ['packages/core/test/**/conformance.test.ts'],
        plugins: ['vitest'],
        rules: { 'vitest/no-disabled-tests': 'off', 'no-console': 'off' },
      },
    ],
    // Type-aware linting through tsrs (bundled with Vite+, patched by
    // `effect-tsgo patch --tsrs`), with `typeCheck` so the lint pass also
    // reports type errors. The `check` tasks (native, Effect-patched `tsc`)
    // stay the type gate of record; both read the same tsconfig.json files,
    // so every linted TypeScript file must be in one (hence `bench` in the
    // tsconfigs of the packages that have benchmarks): outside one, tsrs
    // falls back to default compiler options (no `@types/node`, no
    // `noUncheckedIndexedAccess`) and reports false findings.
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      {
        name: 'vite-plus',
        specifier: 'vite-plus/oxlint-plugin',
      },
    ],
  },
  run: {
    cache: true,
    tasks: {
      // The API reference the Pages workflow publishes. Examples are
      // rendered but not compiled (`tscExecutable: "true"` in docgen.json).
      docgen: {
        command: "echo 'docgen: every package documented'",
        dependsOn: [
          '@thomasfosterau/effect-rdf#docgen',
          '@thomasfosterau/effect-sparql-node#docgen',
          '@thomasfosterau/effect-rdf-domain#docgen',
        ],
        cache: false,
      },
      // Every package's type gate.
      check: {
        command: "echo 'check: every type gate green'",
        dependsOn: packages.map((name) => `${name}#check`),
        cache: false,
      },
      // The built `dist/` of every package imports no `effect/unstable/*`.
      'check:dist': {
        command: 'node scripts/check-dist-imports.mjs',
        dependsOn: packages.map((name) => `${name}#build`),
        cache: false,
      },
      // What each public entry costs an app, against bundle-budgets.json:
      // fails when one outgrows its budget or stops tree-shaking. `-- --write`
      // resets the budgets to today's sizes plus 10%.
      'bundle:budgets': {
        command: 'node scripts/bundle-budgets.ts',
        dependsOn: packages.map((name) => `${name}#build`),
        cache: false,
      },
      // What CI runs. Sequential: each gate needs the one before it, and the
      // type gates and suites (large `tsc` programs, W3C manifests in memory)
      // run two packages at a time.
      ci: {
        command: [
          'vp check',
          'vp run --concurrency-limit 2 check',
          './scripts/fetch-test-suites.sh',
          'REQUIRE_SUITES=1 vp run --concurrency-limit 2 -r test:unit',
          'vp run -r build',
          'vp run check:dist',
          'vp run bundle:budgets',
          'pnpm audit --audit-level high',
        ].join(' && '),
        cache: false,
      },
      // The `latest` CI leg: only what runs on Node, so the Node-independent
      // gates run once (create's docs/testing.md).
      'ci:node': {
        command:
          './scripts/fetch-test-suites.sh && REQUIRE_SUITES=1 vp run --concurrency-limit 2 -r test:unit && vp run -r build && vp run check:dist',
        cache: false,
      },
      // One Istanbul map for every package (coverage/coverage-final.json),
      // which `fallow audit` reads for CRAP scores.
      'test:coverage': {
        command: 'vp test run --coverage',
        cache: false,
      },
      // Run by the pre-commit hook after `vp staged`.
      'fallow:audit': {
        command: 'vp exec fallow audit --base origin/trunk --quiet',
        dependsOn: ['test:coverage'],
        cache: false,
      },
      // alchemy.run.ts, the repository's GitHub settings. Owner-run: it needs
      // an admin GitHub token and the state store's Cloudflare credentials.
      'github:plan': { command: 'alchemy plan alchemy.run.ts --stage github', cache: false },
      'github:deploy': { command: 'alchemy deploy alchemy.run.ts --stage github', cache: false },
      fallow: {
        command: 'vp exec fallow --summary',
        cache: false,
      },
      // The Release workflow's version step. Changesets' own formatting is off
      // (`"format": false`): it would run Vite+'s editor-only `oxfmt` shim.
      'changeset:version': {
        command: 'changeset version && vp fmt && vp install --lockfile-only',
        cache: false,
      },
      // The Release workflow's publish script, after every package's build and
      // the offline dist check: pnpm publishes each public package whose
      // version is not on npm yet, in dependency order, under OIDC trusted
      // publishing; then `changeset git-tag` tags each version not tagged yet
      // and reports the new tags to `changesets/action` through
      // `CHANGESETS_OUTPUT`, which pushes them and creates the GitHub releases.
      // A failed publish stops before tagging.
      release: {
        command: [
          'vp pm publish -r --access public --no-git-checks -- --ignore-scripts',
          'changeset git-tag',
        ],
        dependsOn: ['check:dist'],
        cache: false,
      },
      // What `release` would publish, without publishing or tagging.
      'release:dry-run': {
        command: 'vp pm publish -r --access public --dry-run --no-git-checks -- --ignore-scripts',
        dependsOn: ['check:dist'],
        cache: false,
      },
    },
  },
  test: {
    // One entry per package: each package's own vite.config.ts is a vitest
    // project, so the root run and the root coverage map cover them all.
    projects: ['packages/*/vite.config.ts'],
    coverage: {
      provider: 'istanbul',
      reporter: ['text-summary', 'json-summary', 'json'],
      reportsDirectory: './coverage',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.d.ts'],
    },
  },
});
