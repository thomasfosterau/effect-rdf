# RDF Dataset Canonicalization (`@thomasfosterau/effect-rdf/canonicalization`)

[RDF Dataset Canonicalization](https://www.w3.org/TR/rdf-canon/) (RDFC-1.0) gives
the blank nodes of a dataset labels that depend only on the data. Two isomorphic
datasets have the same canonical N-Quads document, whatever syntax or labels they
came with, so the document can be hashed, signed or compared as text.

```ts
import { Effect } from 'effect';
import { Canonicalization } from '@thomasfosterau/effect-rdf/canonicalization';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';

const program = Effect.gen(function* () {
  const { dataset } = yield* Turtle.parse('[] <urn:knows> [ <urn:name> "Bob" ] .');
  const canonical = yield* Canonicalization.canonicalize(dataset);

  canonical.nquads; // the canonical document: hash or sign this
  canonical.dataset; // the dataset, with blank nodes c14n0, c14n1, …
  canonical.labels; // HashMap from each input label to its canonical label
});
```

- `hashAlgorithm` is `SHA-256` (the default) or `SHA-384`. It only affects how blank
  nodes are labelled; hashing the resulting document is up to you.
- The input labels are the dataset's own. A parser renames the labels of its
  document unless it is given `blankNodePrefix: ''`.
- To ask only whether two datasets are isomorphic, `Isomorphism.isomorphic` is
  the better tool: it has no work limit and hashes nothing.

## Limits

Telling apart blank nodes whose own quads look the same can take factorial time, and
a hostile dataset of a few dozen quads can exploit that. `canonicalize` therefore fails
with a `CanonicalizationError` whose `reason` is `WorkLimit` after `maxWork` units of
work (quads visited and candidate orderings tried). The default, `defaultMaxWork`, is
500,000 plus 50 per quad, about two seconds at worst. Ordinary data needs far less, but
long runs of identical blank nodes (an RDF list that repeats one value several hundred times)
can reach it: raise `maxWork` for data you trust. `Effect.timeout` also works, since the
search can be interrupted.

## RDF 1.2

RDFC-1.0 is defined for RDF 1.1. Base directions and triple terms without blank
nodes are written as RDF 1.2 canonical N-Quads writes them. A blank node inside a
triple term fails with the reason `UnsupportedTerm`, since the specification doesn't
say how to label it. Language tags are written in lower case.
