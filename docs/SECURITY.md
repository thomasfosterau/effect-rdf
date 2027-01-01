# Security

## Reporting a vulnerability

Report vulnerabilities privately with GitHub's [**Report a vulnerability**](https://github.com/thomasfosterau/effect-rdf/security/advisories/new) button, not in a public issue. Include a description, reproduction steps and the affected package and version.

## Untrusted input

The packages parse documents and run queries that may come from anyone. These defences are part of their contract; weakening one is a security change.

- **Parsers fail with typed errors**, never throw.
- **IRI and language-tag validation runs in linear time** (no backtracking patterns).
- **Writers never change what a term means.** N-Triples, N-Quads, Turtle, TriG and the SPARQL generator refuse a language tag outside `LANGTAG` or a direction other than `ltr` / `rtl`; the generator also refuses a variable name that is not a `VARNAME` and encodes blank-node labels. The RDF/XML and SPARQL results readers reject a malformed `xml:lang`.
- **Patterns from the data never reach the JavaScript regex engine.** SPARQL `REGEX` / `REPLACE`, SHACL `sh:pattern`, ShEx `pattern`, CSVW `format` and the N3 and RIF string built-ins run on effect-rdf's own matcher: linear in the input, with a capped program size; back-references and lookahead run on a step-budgeted backtracker; lookbehind is rejected.
- **RDF/XML loads no external entity or DTD** and caps entity expansion (1,000,000 characters), entity nesting (64) and element nesting (1,024). XMP and RIF inherit these; XMP bounds-checks every JPEG / PNG segment and caps inflated `iTXt` at `maxXmpBytes`.
- **JSON-LD nesting is bounded**; too-deep input fails with a `JsonLdError`.
- **Dataset canonicalisation is work-bounded.** RDFC-1.0 can take factorial time on a small hostile dataset, so `/canonicalization` fails with a `WorkLimit` error past `maxWork` (by default 500,000 units plus 50 per quad, about two seconds); it can also be interrupted by a timeout.
- **Network access is opt-in**: JSON-LD remote documents only through a `DocumentLoader`, ShEx imports through a `SchemaLoader`, RIF imports through a `Loader`, SPARQL `SERVICE` / `LOAD` through an installed `Federation`. Don't install an unrestricted one on a public endpoint (SSRF). `DocumentLoader.layerHttp` refuses non-HTTP schemes and loopback, private and link-local addresses (by URL, not by DNS), times out after 10 seconds, stops reading past 1 MiB and caches at most 100 documents; `layerHttpWith` changes those limits.
- **OWL reasoning is bounded** by `maxSteps` per question, because OWL 2 DL can take time beyond any exponential. A query over `/sparql/owl` asks many questions, so give it a time limit too when the ontology or the query is untrusted.
- **RIF rules are bounded.** A rule can compute new values without end, so `/rif` fails with a `RifLimitError` past `maxFacts` facts (1,000,000) or `maxSteps` steps (50,000,000, some seconds), or when a value gets too long or too deeply nested. `/sparql/rif` loads the rules a graph names, so a graph from someone else chooses among what the `Loader` can reach.
- **The SPARQL server can be bounded** with a read-only mode (`403` on updates) and a per-query time limit (`503`); use both on a public endpoint. The `effect-sparql-server` command is read-only, bound to `127.0.0.1` and bounded (30 s, 100,000 results) by default.
- **Cross-origin writes are refused** (`403`): an update or Graph Store write whose `Origin` is not the server's own or CORS-admitted, or that the browser marks `Sec-Fetch-Site: cross-site`, so a form on another site cannot change the store (CSRF).
- **`/sparql/ai` tools run model-generated SPARQL**: read-only unless built with `toolkitWithUpdate`, capped at `maxRows`, timed out, and no `SERVICE` unless `federation: true`.

## Supply chain

- Trusted publishing from a protected `release` environment that needs approval; only that job holds `id-token: write`, it installs with `--ignore-scripts`, and every action it runs is pinned to a full commit SHA. See [PUBLISHING.md](PUBLISHING.md).
- Workflows default to `permissions: {}` and never persist checkout credentials.
- Installs use the committed lockfile; `minimumReleaseAge` holds new versions for 24 hours, Dependabot waits a day, and CI runs `pnpm audit --audit-level high`.
