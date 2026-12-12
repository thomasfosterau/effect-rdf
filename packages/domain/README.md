# @thomasfosterau/effect-rdf-domain

The RDF encoding of [effect-domain](https://github.com/thomasfosterau/effect-domain) ontologies, and a command that scaffolds effect-domain types from a published ontology. effect-rdf itself never depends on effect-domain; this adapter does.

> [!CAUTION]
> Experimental, pre-1.0 and not yet published.

## Install

```sh
pnpm add effect @thomasfosterau/effect-domain @thomasfosterau/effect-rdf @thomasfosterau/effect-rdf-domain
```

`effect`, `@thomasfosterau/effect-domain`, `@thomasfosterau/effect-parse` and `@thomasfosterau/effect-xml` are peers.

## Example

```ts
import { Correspondence, Ontology, Type } from '@thomasfosterau/effect-domain';
import { RdfEncoding } from '@thomasfosterau/effect-rdf-domain';
import { Turtle } from '@thomasfosterau/effect-rdf/turtle';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const Event = Type.make('Event', {
  fields: { name: Schema.String },
  correspondences: [Correspondence.equivalent('https://schema.org/Event')],
});
const encoding = RdfEncoding.make(Ontology.make([Event]), {
  vocabulary: 'https://example.org/ns#',
  base: 'https://example.org/id/',
});

const turtle = Effect.flatMap(
  encoding.encode('e1', Type.of(Event, { name: 'Launch' })),
  Turtle.serialize,
);
// <https://example.org/id/e1> a ns:Event, schema:Event ; ns:name "Launch" .
```

```sh
effect-domain-scaffold ontology.ttl --class https://example.org/ns#Event --out src/domain/Event.ts
```

## Entry points

| Module        | What it holds                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `RdfEncoding` | `make(ontology, { vocabulary, base })`: instances to quads and back; `importAll` loses no triple of an import     |
| `Vocabulary`  | `publish(encoding)`: the ontology as RDFS, its correspondences as OWL, RDFS and SKOS terms                        |
| `Scaffold`    | `scaffold(dataset, { classes })`: `Type.make` code for chosen classes of an ontology, with correspondences filled |
| `Cli`         | The `effect-domain-scaffold` command                                                                              |

Each is also a subpath (`@thomasfosterau/effect-rdf-domain/RdfEncoding`, …). What each emits is in its doc comment; the decisions behind them are effect-domain's [ADR-0001](https://github.com/thomasfosterau/effect-domain/blob/trunk/docs/adr/0001-entity-first-encodings.md), [ADR-0009](https://github.com/thomasfosterau/effect-domain/blob/trunk/docs/adr/0009-the-ontology-is-written-in-each-app.md) and [ADR-0013](https://github.com/thomasfosterau/effect-domain/blob/trunk/docs/adr/0013-encodings-read-field-roles.md).

## License

[MIT](https://github.com/thomasfosterau/effect-rdf/blob/trunk/packages/domain/LICENSE.md)
