# @thomasfosterau/effect-rdf-domain

The adapter between effect-domain and effect-rdf: the RDF encoding of an ontology's instances, and the one-off scaffolder.

## Boundary

- The only package here that imports `@thomasfosterau/effect-domain` (a peer, through its published subpaths). Core and effect-sparql-node never do (effect-domain ADR-0010).
- Imports `@thomasfosterau/effect-rdf` through its published subpaths only. `Cli.ts` and `bin/` are the only files that touch `@effect/platform-node`.
- No application vocabulary: the app's namespace and instance base are options.

## Invariants

- A sensitive field never reaches a quad (ADR-0013); `Exposed` is what decodes back.
- `rdf:type` carries the instance type and `Correspondence.classesOf` (equivalent and narrower terms), never a close one (ADR-0009).
- Every quad of a subject that is neither a declared field nor a class `encode` writes decodes as an open statement, so imports survive a round trip.
- The scaffolder writes code once for the app to own; nothing reads its output back. `test/fixtures/library.ts` is its checked-in output, compiled by the type gate: regenerate it with `node bin/effect-domain-scaffold.mjs test/fixtures/library.ttl --out test/fixtures/library.ts` from this package.
