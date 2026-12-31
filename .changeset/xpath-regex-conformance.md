---
'@thomasfosterau/effect-rdf': minor
---

Regular expressions now agree with the XPath/XQuery test suite. This changes what some patterns do in SPARQL `REGEX` / `REPLACE`, SHACL `sh:pattern`, ShEx `pattern` and, where noted, CSVW and N3.

- `\p{Is…}` knows every Unicode 18.0 block, not only fourteen of them.
- `REPLACE`: `$0` is the whole match, the `q` flag takes the replacement literally, `$N` for a group the pattern does not have is empty, and a stray `$` or `\` in the replacement is an error.
- The `i` flag no longer applies to escapes such as `\p{Lu}`.
- The `x` flag removes whitespace wherever it is outside a character class (`a {2}`, `\p{ Lu }`).
- With the `m` flag, a newline that ends the string no longer starts another, empty line.
- Groups inside a repeated group are unset at each repetition (also CSVW and N3).
- Now errors: a repeated quantifier (`a**`, `a{2}{3}`), a quantifier with nothing before it (`{2}a`) and two groups of one name (also CSVW and N3); an empty character class (`[]`) and a back-reference to a group from inside it.
