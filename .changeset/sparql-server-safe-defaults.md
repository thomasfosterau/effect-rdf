---
'@thomasfosterau/effect-rdf': minor
'@thomasfosterau/effect-sparql-node': minor
---

The SPARQL server refuses cross-origin writes. An update or Graph Store write is answered `403` when its `Origin` is neither the server's own nor admitted by `cors.allowedOrigins`, or when the browser marks it `Sec-Fetch-Site: cross-site`, so a form on another site cannot change the store (CSRF). Requests without those headers and permissive CORS (`cors: true`) are unaffected. New: `Options.isCrossOriginWrite`.

Breaking for `effect-sparql-server`: the command is now read-only unless given `--writable` (`SPARQL_SERVER_WRITABLE`), listens on `127.0.0.1` unless given `--host`, and bounds each query to 30 seconds and 100,000 results (`--timeout 0` and `--max-results 0` lift the limits). `--read-only` is still accepted and is the default; with `--writable` it is an error. `Cli.defaults` holds the defaults.
