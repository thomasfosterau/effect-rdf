import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as MutableHashSet from 'effect/MutableHashSet';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as ShExJ from '../../../src/shex/ShExJ.ts';

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));

/**
 * A schema as the JSON it serialises to (absent and `undefined` members
 * alike are dropped, as `toEqual` treats them).
 */
const toJson = (schema: ShExJ.Schema): Schema.Json => decodeJson(encodeJson(schema));

/** Whether a JSON value is an object (not an array or `null`). */
export const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !globalThis.Array.isArray(value);

const isTripleExpression = (jsonObject: Schema.JsonObject): boolean =>
  jsonObject['type'] === 'TripleConstraint' ||
  jsonObject['type'] === 'EachOf' ||
  jsonObject['type'] === 'OneOf';

/**
 * Canonicalises a ShExJ schema for comparison modulo blank node labels and
 * the order of `extra` predicates (which ShExR cannot preserve): blank node
 * labels are renamed in order of first appearance, and blank-node triple
 * expression labels that are never referenced are dropped (RDF cannot
 * distinguish them from anonymous expressions).
 */
export const canonical = (schema: ShExJ.Schema): Schema.Json => {
  const json = toJson(schema);
  const referencedTe = MutableHashSet.empty<string>();
  const collectRefs = (value: Schema.Json, key: Option.Option<string>): void => {
    if (Predicate.isString(value)) {
      if (
        Option.exists(key, (text) => text === 'expression' || text === 'expressions') &&
        value.startsWith('_:')
      )
        MutableHashSet.add(referencedTe, value);
      return;
    }
    if (globalThis.Array.isArray(value)) {
      value.forEach((item) => collectRefs(item, key));
      return;
    }
    if (isJsonObject(value))
      Record.toEntries(value).forEach(([text, item]) => collectRefs(item, Option.some(text)));
  };
  collectRefs(json, Option.none());
  const names = MutableHashMap.empty<string, string>();
  const rename = (label: string) =>
    Option.getOrElse(MutableHashMap.get(names, label), () => {
      const name = `_:c${MutableHashMap.size(names)}`;
      MutableHashMap.set(names, label, name);
      return name;
    });
  const byKey = Order.mapInput(Order.String, ([key]: readonly [string, Schema.Json]) => key);
  const go = (value: Schema.Json, key: Option.Option<string>): Schema.Json => {
    if (Predicate.isString(value))
      return value.startsWith('_:') && !Option.contains(key, 'value') ? rename(value) : value;
    if (globalThis.Array.isArray(value)) {
      const items = value.map((item) => go(item, key));
      return Option.contains(key, 'extra') && Array.every(items, Predicate.isString)
        ? Array.sort(items, Order.String)
        : items;
    }
    if (isJsonObject(value)) {
      const isTe = isTripleExpression(value);
      return Record.fromEntries(
        Array.filterMap(Array.sort(Record.toEntries(value), byKey), ([text, item]) =>
          isTe &&
          text === 'id' &&
          Predicate.isString(item) &&
          item.startsWith('_:') &&
          !MutableHashSet.has(referencedTe, item)
            ? Result.failVoid
            : Result.succeed([text, go(item, Option.some(text))] as const),
        ),
      );
    }
    return value;
  };
  return go(json, Option.none());
};
