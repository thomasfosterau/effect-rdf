---
'@thomasfosterau/effect-sparql-node': minor
---

`NodeSparqlServer.layerMemory` takes `workers`, and `effect-sparql-server` takes `--workers` (`SPARQL_SERVER_WORKERS`): the number of worker threads to run queries on, so that heavy queries run in parallel and light ones don't wait behind them. Each worker holds a copy of the data, and sees every update before the update is answered. The default, `0`, changes nothing.
