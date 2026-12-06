/**
 * Scaffolded by effect-domain-scaffold from library.ttl.
 * This code is the app's own now: edit it freely; it is never regenerated.
 */
import { Correspondence, Ontology, Relationship, Type } from "@thomasfosterau/effect-domain";
import * as Schema from "effect/Schema";

/**
 * Someone or something that can act.
 */
export const Agent = Type.make("Agent", {
  fields: {
    name: Schema.optionalKey(
      Schema.String.pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#name"))),
    ),
  },
  correspondences: [
    Correspondence.equivalent("https://example.org/library#Agent"),
    Correspondence.equivalent("http://xmlns.com/foaf/0.1/Agent"),
  ],
});

/**
 * A creative work.
 */
export const Work = Type.make("Work", {
  fields: {
    creator: Schema.optionalKey(
      Relationship.many("Agent").pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#creator"))),
    ),
    keyword: Schema.optionalKey(
      Schema.Array(Schema.String).pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#keyword"))),
    ),
    /**
     * The title as published.
     */
    title: Schema.optionalKey(
      Schema.String.pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#title"))),
    ),
  },
  correspondences: [
    Correspondence.equivalent("https://example.org/library#Work"),
    Correspondence.narrower("https://schema.org/CreativeWork"),
  ],
});

export const Book = Type.make("Book", {
  supertypes: [Work],
  fields: {
    inPrint: Schema.optionalKey(
      Schema.Boolean.pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#inPrint"))),
    ),
    publisher: Schema.optionalKey(
      Relationship.one("Agent").pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#publisher"))),
    ),
  },
  correspondences: [
    Correspondence.equivalent("https://example.org/library#Book"),
  ],
});

export const Person = Type.make("Person", {
  supertypes: [Agent],
  fields: {
    birthYear: Schema.optionalKey(
      Schema.Int.pipe(Correspondence.annotate(Correspondence.equivalent("https://example.org/library#birthYear"))),
    ),
  },
  correspondences: [
    Correspondence.equivalent("https://example.org/library#Person"),
    Correspondence.narrower("https://schema.org/Thing"),
    Correspondence.close("http://www.wikidata.org/entity/Q5"),
  ],
});

export const ontology = Ontology.make([Agent, Work, Book, Person]);
