---
'@thomasfosterau/effect-rdf': patch
---

SPARQL evaluation is faster: `MINUS` looks up the right side through an index instead of scanning it for every solution, `ORDER BY … LIMIT` keeps only the top `offset + limit` solutions instead of sorting all of them, date and duration values are parsed once per literal, and string comparison takes a fast path without surrogates.
