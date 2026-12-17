---
'@thomasfosterau/effect-rdf': minor
---

`ORDER BY` now orders literals consistently: numerics (all numeric datatypes, `NaN` first) by value, other typed literals by datatype and then value, so the order no longer depends on the input order. `xsd:float` values are written in the float canonical form (`0.1` is `1.0E-1`; new `Xsd.canonicalFloat`). `Lexical.blankNodeLabel` now encodes labels starting with `x_` as well, and writes escaped labels as `x_…`, so two distinct blank nodes never get the same label.
