/**
 * JSON values, as JSON-LD documents are made of. JSON spells absence `null`, so these keep it.
 *
 * @internal
 */

/**
 * Any JSON value.
 *
 * @since 0.1.0
 * @category models
 */
export type JsonValue = null | boolean | number | string | JsonArray | JsonObjectValue;

/**
 * @since 0.1.0
 * @category models
 */
export interface JsonArray extends ReadonlyArray<JsonValue> {}

/**
 * @since 0.1.0
 * @category models
 */
export interface JsonObjectValue {
  readonly [key: string]: JsonValue;
}
