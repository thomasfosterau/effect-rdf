---
'@thomasfosterau/effect-sparql-node': minor
---

Options objects (`SparqlApiClient` options and per-call options, `SparqlApi.Paths`, `SparqlApiBuilder` options, `NodeSparqlServer` serve and memory options, `Cli.run`'s options) no longer accept an explicit `undefined` for an optional member: leave the key out (#162).
