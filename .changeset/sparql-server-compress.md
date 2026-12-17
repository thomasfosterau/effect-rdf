---
'@thomasfosterau/effect-rdf': minor
'@thomasfosterau/effect-sparql-node': minor
---

The SPARQL server can gzip its responses. With `compress: true` (or `--compress` / `SPARQL_SERVER_COMPRESS` on the CLI), streamed and byte responses are gzipped, still streamed, for clients whose `Accept-Encoding` admits gzip, and every such response carries `Vary: Accept-Encoding`. It is off by default, for servers behind a proxy that compresses.
