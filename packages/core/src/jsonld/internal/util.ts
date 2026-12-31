/** @internal */
import * as Array from 'effect/Array';
import * as MutableHashMap from 'effect/MutableHashMap';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Record from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Iri from '../../Iri.ts';
import * as JsonLdError from '../JsonLdError.ts';
import * as Predicate from 'effect/Predicate';

/** @internal */
export type Json = any;
/** @internal */
export type JsonObject = globalThis.Record<string, any>;

const JsonText = Schema.fromJsonString(Schema.Unknown);

const encodeJson = Schema.encodeUnknownResult(JsonText);

/**
 * Serialises a JSON value (`JSON.stringify` semantics); a value with no JSON
 * form (`undefined`) renders as `String(value)`, as in a template literal.
 *
 * @internal
 */
export const stringifyJson = (value: Json): string =>
  Result.getOrElse(encodeJson(value), () => String(value));

/** @internal */
export const hasOwn = (jsonObject: JsonObject, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(jsonObject, key);

/**
 * A membership test for a fixed set of strings: a lookup in a prototype-less
 * record, so that no `Object.prototype` member is a member.
 *
 * @internal
 */
export const stringSet = (members: ReadonlyArray<string>): ((s: string) => boolean) => {
  const record: globalThis.Record<string, true> = Object.create(null);
  members.forEach((member) => {
    record[member] = true;
  });
  return (text) => record[text] === true;
};

const isKeywordString = stringSet([
  '@base',
  '@container',
  '@context',
  '@default',
  '@direction',
  '@embed',
  '@explicit',
  '@graph',
  '@id',
  '@import',
  '@included',
  '@index',
  '@json',
  '@language',
  '@list',
  '@nest',
  '@none',
  '@omitDefault',
  '@prefix',
  '@preserve',
  '@protected',
  '@requireAll',
  '@reverse',
  '@set',
  '@type',
  '@value',
  '@version',
  '@vocab',
]);

/** @internal */
export const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
/** @internal */
export const XSD = 'http://www.w3.org/2001/XMLSchema#';
/** @internal */
export const RDF_TYPE = `${RDF}type`;
/** @internal */
export const RDF_FIRST = `${RDF}first`;
/** @internal */
export const RDF_REST = `${RDF}rest`;
/** @internal */
export const RDF_NIL = `${RDF}nil`;
/** @internal */
export const RDF_LIST = `${RDF}List`;
/** @internal */
export const RDF_JSON = `${RDF}JSON`;
/** @internal */
export const RDF_VALUE = `${RDF}value`;
/** @internal */
export const RDF_LANGUAGE = `${RDF}language`;
/** @internal */
export const RDF_DIRECTION = `${RDF}direction`;
/** @internal */
export const RDF_LANG_STRING = `${RDF}langString`;
/** @internal */
export const XSD_STRING = `${XSD}string`;
/** @internal */
export const XSD_BOOLEAN = `${XSD}boolean`;
/** @internal */
export const XSD_INTEGER = `${XSD}integer`;
/** @internal */
export const XSD_DOUBLE = `${XSD}double`;
/** @internal */
export const I18N = 'https://www.w3.org/ns/i18n#';

/**
 * Throws the `JsonLdError` with this code. Its type is declared on the
 * binding, so that a call statement narrows like a `throw`.
 *
 * @internal
 */
export const fail: (code: JsonLdError.Code, message?: string) => never = (code, message) => {
  throw JsonLdError.make(code, message);
};

/**
 * Runs `f`, handing a thrown `JsonLdError` to `onError` (which rethrows a
 * different one); any other thrown value propagates unchanged.
 *
 * @internal
 */
export const mapJsonLdError = <A>(
  transform: () => A,
  onError: (error: JsonLdError.JsonLdError) => never,
): A =>
  Result.getOrElse(
    Result.try({
      try: transform,
      catch: (entry) => {
        if (JsonLdError.isJsonLdError(entry)) return entry;
        throw entry;
      },
    }),
    onError,
  );

/**
 * The active property of the algorithms: none at the top level of a document.
 *
 * @internal
 */
export type ActiveProperty = Option.Option<string>;

/** @internal */
export const GRAPH_PROPERTY: ActiveProperty = Option.some('@graph');
/** @internal */
export const REVERSE_PROPERTY: ActiveProperty = Option.some('@reverse');

/**
 * The active property is `keyword` (`@graph`, `@reverse`, …).
 *
 * @internal
 */
export const isProperty = (activeProperty: ActiveProperty, keyword: string): boolean =>
  Option.isSome(activeProperty) && activeProperty.value === keyword;

/**
 * At the top level, or directly under `@graph`: where free-floating values are dropped.
 *
 * @internal
 */
export const isTopLevel = (activeProperty: ActiveProperty): boolean =>
  Option.isNone(activeProperty) || activeProperty.value === '@graph';

/** @internal */
export const getOrInit = (jsonObject: JsonObject, key: string, init: () => Json): Json => {
  if (!hasOwn(jsonObject, key)) jsonObject[key] = init();
  return jsonObject[key];
};

/** @internal */
export const isKeyword = (value: Json): boolean =>
  Predicate.isString(value) && isKeywordString(value);

// Hoisted: a regex literal makes a new `RegExp` each time it is evaluated.
const KEYWORD_FORM = /^@[a-zA-Z]+$/;
const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s]*$/;

/** @internal */
export const hasKeywordForm = (value: string): boolean => KEYWORD_FORM.test(value);

/** @internal */
export const isObject = (value: unknown): value is JsonObject => Predicate.isObject(value);

/** @internal */
export const isEmptyObject = (value: Json): boolean =>
  isObject(value) && Array.isReadonlyArrayEmpty(Record.keys(value));

/** @internal */
export const isString = (value: unknown): value is string => Predicate.isString(value);

/** @internal */
export const isScalar = (value: unknown): value is string | number | boolean =>
  Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value);

/** @internal */
export const asArray = (value: Json): Array<Json> =>
  globalThis.Array.isArray(value) ? value : [value];

/** @internal */
export const isBlankNodeId = (value: unknown): value is string =>
  Predicate.isString(value) && value.startsWith('_:');

/** @internal */
export const isAbsoluteIri = (value: string): boolean => ABSOLUTE_IRI.test(value);

/** @internal */
export const isWellFormedIri = (value: string): boolean => Iri.isValid(value);

/** @internal */
export const isWellFormedLanguage = (value: string): boolean =>
  /^[a-zA-Z]{1,8}(-[a-zA-Z0-9]{1,8})*$/.test(value);

/** @internal */
export const isValueObject = (value: Json): boolean => isObject(value) && '@value' in value;

/** @internal */
export const isListObject = (value: Json): boolean => isObject(value) && '@list' in value;

/** @internal */
export const isGraphObject = (value: unknown): value is JsonObject => {
  if (!isObject(value) || !('@graph' in value)) return false;
  return Record.keys(value).every(
    (key) => key === '@graph' || key === '@id' || key === '@index' || key === '@context',
  );
};

/** @internal */
export const isSimpleGraphObject = (value: unknown): value is JsonObject =>
  isGraphObject(value) && !('@id' in value);

/** @internal */
export const isNodeObject = (value: unknown): value is JsonObject =>
  isObject(value) && !('@value' in value) && !('@list' in value) && !('@set' in value);

/** @internal */
export const deepEqual = (left: Json, right: Json): boolean => {
  if (left === right) return true;
  if (globalThis.Array.isArray(left)) {
    return (
      globalThis.Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (isObject(left)) {
    if (!isObject(right)) return false;
    const ka = Record.keys(left);
    return (
      ka.length === Record.keys(right).length &&
      ka.every((key) => hasOwn(right, key) && deepEqual(left[key], right[key]))
    );
  }
  return false;
};

/** @internal */
export const compareStrings: Order.Order<string> = Order.String;

/** @internal */
export const sortedKeys = (jsonObject: JsonObject): Array<string> =>
  Array.sort(Record.keys(jsonObject), compareStrings);

/**
 * Appends every item to `target` (one `push` per item: spreading a large
 * array into `push` can overflow the stack).
 *
 * @internal
 */
export const pushAll = (target: Array<Json>, items: ReadonlyArray<Json>): void => {
  items.forEach((item) => target.push(item));
};

/**
 * Adds a value to an entry of a map. When `forceArray` is true the entry is
 * always an array.
 *
 * @internal
 */
export const addValue = (
  object: JsonObject,
  key: string,
  value: Json,
  forceArray: boolean,
): void => {
  if (globalThis.Array.isArray(value)) {
    if (Array.isReadonlyArrayEmpty(value) && forceArray && !hasOwn(object, key)) object[key] = [];
    value.forEach((innerValue) => addValue(object, key, innerValue, forceArray));
    return;
  }
  if (!hasOwn(object, key)) {
    object[key] = forceArray ? [value] : value;
  } else {
    if (!globalThis.Array.isArray(object[key])) object[key] = [object[key]];
    object[key].push(value);
  }
};

/** @internal */
export const addUnique = (array: Array<Json>, value: Json): void => {
  if (!array.some((innerValue) => deepEqual(innerValue, value))) array.push(value);
};

/**
 * Steps a state until `step` returns none, and returns the last state: a
 * loop as a function, for the scans that walk a structure of unknown length.
 *
 * @internal
 */
export const loop = <S>(initial: S, step: (state: S) => Option.Option<S>): S => {
  let state = initial;
  Array.unfold(undefined, () =>
    Option.map(step(state), (next): readonly [undefined, undefined] => {
      state = next;
      return [undefined, undefined];
    }),
  );
  return state;
};

/**
 * Deep-copies a JSON value with an explicit work stack: `structuredClone`
 * recurses natively and overflows the stack on deeply embedded framing results.
 * Shared and cyclic references are kept, as `structuredClone` keeps them.
 *
 * @internal
 */
export const clone = <A>(innerValue: A): A => {
  if (!Predicate.isObjectOrArray(innerValue)) return innerValue;
  const copies = new WeakMap<object>();
  const copyOf = (source: object): Json => {
    const known = copies.get(source);
    if (known !== undefined) return known;
    const copy: Json = globalThis.Array.isArray(source) ? [] : {};
    copies.set(source, copy);
    pending.push([source, copy]);
    return copy;
  };
  const pending: Array<readonly [Json, Json]> = [];
  const root = copyOf(innerValue);
  loop(pending, (stack) => {
    const top = stack.pop();
    if (top === undefined) return Option.none();
    const [source, copy] = top;
    Record.keys(source).forEach((key) => {
      const value = source[key];
      copy[key] = Predicate.isObjectOrArray(value) ? copyOf(value) : value;
    });
    return Option.some(stack);
  });
  return root;
};

/**
 * The JSON Canonicalization Scheme (RFC 8785).
 *
 * @internal
 */
export const canonicalJson = (value: Json): string => {
  if (
    value === null ||
    Predicate.isBoolean(value) ||
    Predicate.isNumber(value) ||
    Predicate.isString(value)
  ) {
    return stringifyJson(value);
  }
  if (globalThis.Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Array.sort(Record.keys(value), compareStrings);
  return `{${keys.map((key) => `${stringifyJson(key)}:${canonicalJson(value[key])}`).join(',')}}`;
};

/**
 * A blank node identifier issuer.
 *
 * @internal
 */
export class IdIssuer {
  #counter = 0;
  readonly #map = MutableHashMap.empty<string, string>();
  readonly prefix: string;
  constructor(prefix: string = '_:b') {
    this.prefix = prefix;
  }
  /** A fresh identifier, or the one already issued for `old`. */
  issue(old?: string): string {
    if (old === undefined) return this.#next();
    return Option.getOrElse(MutableHashMap.get(this.#map, old), () => {
      const id = this.#next();
      MutableHashMap.set(this.#map, old, id);
      return id;
    });
  }
  has(old: string): boolean {
    return MutableHashMap.has(this.#map, old);
  }
  #next(): string {
    return `${this.prefix}${this.#counter++}`;
  }
}
