---
'@thomasfosterau/effect-rdf': patch
'@thomasfosterau/effect-rdf-domain': patch
'@thomasfosterau/effect-sparql-node': patch
---

Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.
