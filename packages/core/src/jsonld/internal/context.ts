/**
 * Context processing and IRI expansion (JSON-LD 1.1 API §4.1, §4.2, §5.2).
 *
 * @internal
 */
import { resolveIri } from './iri.ts';
import {
  type Json,
  type JsonObject,
  deepEqual,
  mapJsonLdError,
  fail,
  hasKeywordForm,
  isAbsoluteIri,
  isBlankNodeId,
  isKeyword,
  isObject,
  isString,
  hasOwn,
  stringSet,
} from './util.ts';
import * as Array from 'effect/Array';
import * as Equal from 'effect/Equal';
import * as Iterable from 'effect/Iterable';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Record from 'effect/Record';

/** @internal */
export type ProcessingMode = 'json-ld-1.0' | 'json-ld-1.1';

/**
 * What the algorithms read of a loaded document.
 *
 * @internal
 */
export interface LoadedDocument {
  readonly documentUrl: string;
  readonly document: Json;
}

/** A remote context, as cached by URL. */
interface LoadedContext {
  readonly context: Json;
  readonly documentUrl: string;
}

/**
 * Synchronous loader used by the pure algorithms. It either returns an
 * already-loaded document, throws a `JsonLdError`, or throws `NeedDocument`
 * to ask the effectful driver to load the document and retry.
 *
 * @internal
 */
export interface Env {
  readonly processingMode: ProcessingMode;
  readonly load: (url: string, profile?: string) => LoadedDocument;
  /** Cache of remote contexts (keyed by URL). */
  readonly contextCache: Map<string, LoadedContext>;
}

/** @internal */
export class NeedDocument {
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
}

/** @internal */
export interface DefineState {
  readonly defined: Map<string, boolean>;
  readonly baseUrl: Option.Option<string>;
  readonly protected: boolean;
  readonly overrideProtected: boolean;
  readonly remoteContexts: ReadonlyArray<string>;
  readonly validateScoped: boolean;
}

/** @internal */
export interface TermDefinition {
  /** None when the term is defined as `null`. */
  iri: Option.Option<string>;
  reverse: boolean;
  type?: string;
  /** Absent = no language mapping (inherit the default); None = explicitly no language. */
  language?: Option.Option<string>;
  direction?: Option.Option<'ltr' | 'rtl'>;
  context?: Json;
  hasContext: boolean;
  baseUrl?: Option.Option<string>;
  container: Array<string>;
  index?: string;
  nest?: string;
  prefix: boolean;
  protected: boolean;
  /** The term contains a colon (it is a compact IRI or absolute IRI). */
  hasColon: boolean;
}

/** @internal */
export interface ActiveContext {
  base: Option.Option<string>;
  originalBase: Option.Option<string>;
  vocab?: string;
  language?: string;
  direction?: 'ltr' | 'rtl';
  terms: Map<string, TermDefinition>;
  previous?: ActiveContext;
  inverse?: InverseContext;
}

/** @internal */
export type InverseContext = Map<string, globalThis.Record<string, ContainerEntry>>;

/** @internal */
export interface ContainerEntry {
  '@language': globalThis.Record<string, string>;
  '@type': globalThis.Record<string, string>;
  '@any': globalThis.Record<string, string>;
}

/** @internal */
export const initialContext = (base: Option.Option<string>): ActiveContext => ({
  base,
  originalBase: base,
  terms: new Map(),
});

/**
 * The base URL a scoped context is processed against: the one its term was defined with.
 *
 * @internal
 */
export const baseUrlOf = (def: TermDefinition): Option.Option<string> =>
  def.baseUrl ?? Option.none();

/**
 * The language a term's values take: its own mapping, else the active default.
 *
 * @internal
 */
export const languageOf = (
  active: ActiveContext,
  def: Option.Option<TermDefinition>,
): Option.Option<string> =>
  Option.match(def, {
    onNone: () => Option.fromUndefinedOr(active.language),
    onSome: (termDefinition) => termDefinition.language ?? Option.fromUndefinedOr(active.language),
  });

/**
 * The base direction a term's values take: its own mapping, else the active default.
 *
 * @internal
 */
export const directionOf = (
  active: ActiveContext,
  def: Option.Option<TermDefinition>,
): Option.Option<'ltr' | 'rtl'> =>
  Option.match(def, {
    onNone: () => Option.fromUndefinedOr(active.direction),
    onSome: (termDefinition) =>
      termDefinition.direction ?? Option.fromUndefinedOr(active.direction),
  });

/**
 * The definition of `term` in the active context.
 *
 * @internal
 */
export const termOf = (active: ActiveContext, term: string): Option.Option<TermDefinition> =>
  Option.fromUndefinedOr(active.terms.get(term));

/**
 * The definition of `term`, when it carries a scoped context.
 *
 * @internal
 */
export const scopedTermOf = (active: ActiveContext, term: string): Option.Option<TermDefinition> =>
  Option.filter(termOf(active, term), (def) => def.hasContext);

const cloneContext = (ctx: ActiveContext): ActiveContext => {
  const out: ActiveContext = {
    base: ctx.base,
    originalBase: ctx.originalBase,
    terms: new Map(ctx.terms),
  };
  if (ctx.vocab !== undefined) out.vocab = ctx.vocab;
  if (ctx.language !== undefined) out.language = ctx.language;
  if (ctx.direction !== undefined) out.direction = ctx.direction;
  if (ctx.previous !== undefined) out.previous = ctx.previous;
  return out;
};

const MAX_REMOTE_CONTEXTS = 32;

/** Loads a remote context document, failing with `loading remote context failed`. */
const loadContextDocument = (env: Env, url: string): LoadedDocument =>
  mapJsonLdError(
    () => env.load(url, 'http://www.w3.org/ns/json-ld#context'),
    (error) => fail('loading remote context failed', `${url}: ${error.message}`),
  );

/**
 * Applies the type-scoped context of each term (in the given order) that
 * defines one, as expansion step 11 and compaction step 11 do.
 *
 * @internal
 */
export const applyTypeScopedContexts = (
  env: Env,
  active: ActiveContext,
  typeScoped: ActiveContext,
  terms: ReadonlyArray<string>,
): ActiveContext =>
  terms.reduce(
    (result, term) =>
      Option.match(scopedTermOf(typeScoped, term), {
        onNone: () => result,
        onSome: (def) => processContext(env, result, def.context, baseUrlOf(def), [], false, false),
      }),
    active,
  );

/** Loads a remote context (once per run), failing with `invalid remote context`. */
const remoteContext = (env: Env, url: string): LoadedContext =>
  Option.getOrElse(Option.fromUndefinedOr(env.contextCache.get(url)), () => {
    const doc = loadContextDocument(env, url);
    if (!isObject(doc.document) || !('@context' in doc.document)) {
      fail('invalid remote context', url);
    }
    const loaded: LoadedContext = {
      context: doc.document['@context'],
      documentUrl: doc.documentUrl,
    };
    env.contextCache.set(url, loaded);
    return loaded;
  });

/**
 * Context Processing Algorithm.
 *
 * @internal
 */
export const processContext = (
  env: Env,
  active: ActiveContext,
  localContext: Json,
  baseUrl: Option.Option<string>,
  remoteContexts: ReadonlyArray<string> = [],
  overrideProtected = false,
  propagate = true,
  validateScoped = true,
): ActiveContext => {
  // 1
  let result = cloneContext(active);
  // 2
  if (isObject(localContext) && '@propagate' in localContext) {
    if (!Predicate.isBoolean(localContext['@propagate'])) fail('invalid @propagate value');
    propagate = localContext['@propagate'];
  }
  // 3
  if (!propagate && result.previous === undefined) result.previous = active;
  // 4
  const contexts = globalThis.Array.isArray(localContext) ? localContext : [localContext];
  // 5
  contexts.forEach((context: Json) => {
    // 5.1
    if (context === null) {
      result = nullified(active, result, overrideProtected, propagate);
      return;
    }
    // 5.2
    if (isString(context)) {
      const url = resolveIri(context, baseUrl);
      if (!validateScoped && remoteContexts.includes(url)) return;
      if (remoteContexts.length > MAX_REMOTE_CONTEXTS) fail('context overflow');
      const loaded = remoteContext(env, url);
      result = processContext(
        env,
        result,
        loaded.context,
        Option.some(loaded.documentUrl),
        [...remoteContexts, url],
        overrideProtected,
        true,
        validateScoped,
      );
      return;
    }
    // 5.3 - 5.13
    processLocalContext(
      env,
      result,
      context,
      baseUrl,
      remoteContexts,
      overrideProtected,
      validateScoped,
    );
  });
  return result;
};

/** Context processing step 5.1: a `null` context resets the active context. */
const nullified = (
  active: ActiveContext,
  result: ActiveContext,
  overrideProtected: boolean,
  propagate: boolean,
): ActiveContext => {
  if (!overrideProtected && Iterable.some(result.terms.values(), (def) => def.protected)) {
    fail('invalid context nullification');
  }
  const reset = initialContext(active.originalBase);
  if (!propagate) reset.previous = result;
  return reset;
};

/** Steps 5.3 - 5.13: a context definition (an object) updates `result` in place. */
const processLocalContext = (
  env: Env,
  result: ActiveContext,
  definition: Json,
  baseUrl: Option.Option<string>,
  remoteContexts: ReadonlyArray<string>,
  overrideProtected: boolean,
  validateScoped: boolean,
): void => {
  // 5.3
  if (!isObject(definition)) fail('invalid local context');
  // 5.5
  checkVersion(env, definition);
  // 5.6
  const context = withImport(env, definition, baseUrl);
  // 5.7
  if ('@base' in context && Array.isReadonlyArrayEmpty(remoteContexts)) {
    setBase(result, context['@base']);
  }
  // 5.8
  if ('@vocab' in context) setVocab(env, result, context['@vocab']);
  // 5.9, 5.10
  setLanguageAndDirection(env, result, context);
  // 5.11
  checkFlags(env, context);
  // 5.12, 5.13
  const state: DefineState = {
    defined: new Map(),
    baseUrl,
    protected: context['@protected'] === true,
    overrideProtected,
    remoteContexts,
    validateScoped,
  };
  Record.keys(context).forEach((key) => {
    if (!isContextKeyword(key)) createTermDefinition(env, result, context, key, state);
  });
};

/** Step 5.5: `@version`. */
const checkVersion = (env: Env, context: JsonObject): void => {
  if (!('@version' in context)) return;
  if (context['@version'] !== 1.1) fail('invalid @version value');
  if (env.processingMode === 'json-ld-1.0') fail('processing mode conflict');
};

/** Step 5.6: the context merged over the one its `@import` names. */
const withImport = (env: Env, context: JsonObject, baseUrl: Option.Option<string>): JsonObject => {
  if (!('@import' in context)) return context;
  if (env.processingMode === 'json-ld-1.0') fail('invalid context entry');
  const imp = context['@import'];
  if (!isString(imp)) fail('invalid @import value');
  const url = resolveIri(imp, baseUrl);
  const doc = loadContextDocument(env, url);
  if (!isObject(doc.document) || !isObject(doc.document['@context'])) {
    fail('invalid remote context', url);
  }
  const importContext = doc.document['@context'];
  if ('@import' in importContext) fail('invalid context entry');
  return { ...importContext, ...context };
};

/** Step 5.7: `@base`. */
const setBase = (result: ActiveContext, value: Json): void => {
  if (value === null) result.base = Option.none();
  else if (!isString(value)) fail('invalid base IRI');
  else if (isAbsoluteIri(value)) result.base = Option.some(value);
  else if (Option.isSome(result.base)) result.base = Option.some(resolveIri(value, result.base));
  else fail('invalid base IRI');
};

/** Step 5.8: `@vocab`. */
const setVocab = (env: Env, result: ActiveContext, value: Json): void => {
  if (value === null) {
    delete result.vocab;
    return;
  }
  if (!isString(value)) fail('invalid vocab mapping');
  if (env.processingMode === 'json-ld-1.0' && !isAbsoluteIri(value) && !isBlankNodeId(value)) {
    fail('invalid vocab mapping');
  }
  const expanded = expandIri(env, result, value, true, true);
  if (Option.isNone(expanded) || isKeyword(expanded.value)) fail('invalid vocab mapping');
  result.vocab = expanded.value;
};

/** Steps 5.9 and 5.10: `@language` and `@direction`. */
const setLanguageAndDirection = (env: Env, result: ActiveContext, context: JsonObject): void => {
  if ('@language' in context) {
    const value = context['@language'];
    if (value === null) delete result.language;
    else if (!isString(value)) fail('invalid default language');
    else result.language = value;
  }
  if ('@direction' in context) {
    if (env.processingMode === 'json-ld-1.0') fail('invalid context entry');
    const value = context['@direction'];
    if (value === null) delete result.direction;
    else if (value !== 'ltr' && value !== 'rtl') fail('invalid base direction');
    else result.direction = value;
  }
};

/** Step 5.11, and the `@protected` flag. */
const checkFlags = (env: Env, context: JsonObject): void => {
  if ('@propagate' in context) {
    if (env.processingMode === 'json-ld-1.0') fail('invalid context entry');
    if (!Predicate.isBoolean(context['@propagate'])) fail('invalid @propagate value');
  }
  if ('@protected' in context && !Predicate.isBoolean(context['@protected'])) {
    fail('invalid @protected value');
  }
};

const isContextKeyword = stringSet([
  '@base',
  '@direction',
  '@import',
  '@language',
  '@propagate',
  '@protected',
  '@version',
  '@vocab',
]);

const isTermKey = stringSet([
  '@id',
  '@reverse',
  '@container',
  '@context',
  '@direction',
  '@index',
  '@language',
  '@nest',
  '@prefix',
  '@protected',
  '@type',
]);

const GEN_DELIMS = /[:/?#[\]@]$/;

const isContainerKeyword = stringSet([
  '@graph',
  '@id',
  '@index',
  '@language',
  '@list',
  '@set',
  '@type',
]);

const validContainer = (env: Env, value: Json): boolean => {
  if (env.processingMode === 'json-ld-1.0') {
    return isString(value) && ['@list', '@set', '@index', '@language'].includes(value);
  }
  const currentValue = globalThis.Array.isArray(value) ? value : [value];
  if (Array.isReadonlyArrayEmpty(currentValue)) return false;
  if (!currentValue.every((item) => isString(item) && isContainerKeyword(item))) return false;
  if (currentValue.some((item, index) => currentValue.indexOf(item) !== index)) return false;
  if (currentValue.includes('@list')) return currentValue.length === 1;
  if (currentValue.includes('@graph')) {
    if (currentValue.includes('@id') && currentValue.includes('@index')) return false;
    return currentValue.every(
      (item) => item === '@graph' || item === '@id' || item === '@index' || item === '@set',
    );
  }
  if (currentValue.length === 1) return true;
  return currentValue.length === 2 && currentValue.includes('@set');
};

/**
 * Create Term Definition algorithm.
 *
 * @internal
 */
export const createTermDefinition = (
  env: Env,
  active: ActiveContext,
  local: JsonObject,
  term: string,
  state: DefineState,
): void => {
  const { defined, baseUrl, overrideProtected, remoteContexts } = state;
  // 1
  const status = Option.fromUndefinedOr(defined.get(term));
  if (Option.isSome(status)) {
    if (status.value) return;
    fail('cyclic IRI mapping', term);
  }
  // 2
  if (term === '') fail('invalid term definition', 'empty term');
  defined.set(term, false);
  // 3
  let value = local[term];
  // 4, 5
  if (term === '@type' && env.processingMode !== 'json-ld-1.0' && isObject(value)) {
    const keys = Record.keys(value);
    if (
      Array.isReadonlyArrayEmpty(keys) ||
      keys.some((key) => key !== '@container' && key !== '@protected') ||
      ('@container' in value && value['@container'] !== '@set')
    ) {
      fail('keyword redefinition', term);
    }
  } else if (isKeyword(term)) {
    fail('keyword redefinition', term);
  } else if (hasKeywordForm(term)) {
    defined.set(term, true);
    return;
  }
  // 6
  const previous = termOf(active, term);
  active.terms.delete(term);
  // 7, 8, 9
  let simpleTerm = false;
  if (value === null) value = { '@id': null };
  else if (isString(value)) {
    value = { '@id': value };
    simpleTerm = true;
  } else if (!isObject(value)) {
    fail('invalid term definition', term);
  }
  // 10
  const def: TermDefinition = {
    iri: Option.none(),
    reverse: false,
    hasContext: false,
    container: [],
    prefix: false,
    protected: state.protected,
    hasColon: term.indexOf(':', 1) !== -1,
  };
  // 11
  if ('@protected' in value) {
    if (env.processingMode === 'json-ld-1.0') fail('invalid term definition');
    if (!Predicate.isBoolean(value['@protected'])) fail('invalid @protected value');
    def.protected = value['@protected'];
  }
  // 12
  if ('@type' in value) {
    const type = value['@type'];
    if (!isString(type)) fail('invalid type mapping');
    const expandedType = expandIri(env, active, type, true, false, local, state);
    if (Option.isNone(expandedType)) fail('invalid type mapping', type);
    const expanded = expandedType.value;
    if (expanded === '@json' || expanded === '@none') {
      if (env.processingMode === 'json-ld-1.0') fail('invalid type mapping');
    } else if (
      (expanded !== '@id' && expanded !== '@vocab' && !isAbsoluteIri(expanded)) ||
      isBlankNodeId(expanded)
    ) {
      fail('invalid type mapping', type);
    }
    def.type = expanded;
  }
  // 13
  if ('@reverse' in value) {
    if ('@id' in value || '@nest' in value) fail('invalid reverse property');
    const rev = value['@reverse'];
    if (!isString(rev)) fail('invalid IRI mapping');
    if (hasKeywordForm(rev)) {
      defined.set(term, true);
      return;
    }
    const iri = expandIri(env, active, rev, true, false, local, state);
    if (Option.isNone(iri) || (!isAbsoluteIri(iri.value) && !isBlankNodeId(iri.value))) {
      fail('invalid IRI mapping');
    }
    def.iri = iri;
    if ('@container' in value) {
      const container = value['@container'];
      if (container !== null && container !== '@set' && container !== '@index')
        fail('invalid reverse property');
      if (container !== null) def.container = [container];
    }
    def.reverse = true;
  } else if ('@id' in value && value['@id'] !== term) {
    // 15
    const id = value['@id'];
    if (id === null) {
      def.iri = Option.none();
    } else {
      if (!isString(id)) fail('invalid IRI mapping');
      if (!isKeyword(id) && hasKeywordForm(id)) {
        defined.set(term, true);
        return;
      }
      const expandedId = expandIri(env, active, id, true, false, local, state);
      if (Option.isNone(expandedId)) fail('invalid IRI mapping', id);
      const iri = expandedId.value;
      if (!isKeyword(iri) && !isAbsoluteIri(iri) && !isBlankNodeId(iri)) {
        fail('invalid IRI mapping', id);
      }
      if (iri === '@context') fail('invalid keyword alias');
      def.iri = expandedId;
      if (term.slice(1, -1).includes(':') || term.includes('/')) {
        defined.set(term, true);
        const termIri = expandIri(env, active, term, true, false, local, state);
        if (!Option.contains(termIri, iri)) fail('invalid IRI mapping', term);
      }
      if (!term.includes(':') && !term.includes('/') && simpleTerm) {
        if (GEN_DELIMS.test(iri) || isBlankNodeId(iri)) def.prefix = true;
      }
    }
  } else if (term.indexOf(':', 1) !== -1) {
    // 16
    const found = term.indexOf(':');
    const prefix = term.slice(0, found);
    const suffix = term.slice(found + 1);
    if (prefix !== '_' && !suffix.startsWith('//') && hasOwn(local, prefix)) {
      createTermDefinition(env, active, local, prefix, state);
    }
    const prefixIri =
      prefix === '_'
        ? Option.none()
        : Option.flatMap(termOf(active, prefix), (termDefinition) => termDefinition.iri);
    def.iri = Option.some(
      Option.match(prefixIri, { onNone: () => term, onSome: (path) => path + suffix }),
    );
  } else if (term.includes('/')) {
    // 17
    const iri = expandIri(env, active, term, true);
    if (Option.isNone(iri) || !isAbsoluteIri(iri.value)) fail('invalid IRI mapping', term);
    def.iri = iri;
  } else if (term === '@type') {
    // 18
    def.iri = Option.some('@type');
  } else if (active.vocab !== undefined) {
    // 19
    def.iri = Option.some(active.vocab + term);
  } else {
    fail('invalid IRI mapping', term);
  }
  // 20
  if ('@container' in value && !def.reverse) {
    const container = value['@container'];
    if (!validContainer(env, container)) fail('invalid container mapping');
    def.container = globalThis.Array.isArray(container) ? [...container] : [container];
    if (def.container.includes('@type')) {
      if (def.type === undefined) def.type = '@id';
      if (def.type !== '@id' && def.type !== '@vocab') fail('invalid type mapping');
    }
  }
  // 21
  if ('@index' in value) {
    if (env.processingMode === 'json-ld-1.0' || !def.container.includes('@index')) {
      fail('invalid term definition');
    }
    const index = value['@index'];
    if (!isString(index)) fail('invalid term definition');
    const expanded = expandIri(env, active, index, true, false, local, state);
    if (Option.isNone(expanded) || isKeyword(expanded.value) || !isAbsoluteIri(expanded.value)) {
      fail('invalid term definition');
    }
    def.index = index;
  }
  // 22
  if ('@context' in value) {
    if (env.processingMode === 'json-ld-1.0') fail('invalid term definition');
    const ctx = value['@context'];
    mapJsonLdError(
      () => processContext(env, active, ctx, baseUrl, remoteContexts, true, true, false),
      (error) => fail('invalid scoped context', error.message),
    );
    def.context = ctx;
    def.hasContext = true;
    def.baseUrl = baseUrl;
  }
  // 23
  if ('@language' in value && !('@type' in value)) {
    const lang = value['@language'];
    if (lang !== null && !isString(lang)) fail('invalid language mapping');
    def.language = Option.fromNullOr(lang);
  }
  // 24
  if ('@direction' in value && !('@type' in value)) {
    const dir = value['@direction'];
    if (dir !== null && dir !== 'ltr' && dir !== 'rtl') fail('invalid base direction');
    def.direction = Option.fromNullOr(dir);
  }
  // 25
  if ('@nest' in value) {
    if (env.processingMode === 'json-ld-1.0') fail('invalid term definition');
    const nest = value['@nest'];
    if (!isString(nest) || (isKeyword(nest) && nest !== '@nest')) fail('invalid @nest value');
    def.nest = nest;
  }
  // 26
  if ('@prefix' in value) {
    if (env.processingMode === 'json-ld-1.0' || term.includes(':') || term.includes('/')) {
      fail('invalid term definition');
    }
    const prefix = value['@prefix'];
    if (!Predicate.isBoolean(prefix)) fail('invalid @prefix value');
    def.prefix = prefix;
    if (prefix && Option.exists(def.iri, isKeyword)) fail('invalid term definition');
  }
  // 27
  checkTermKeys(value);
  finishDefinition(active, term, def, previous, overrideProtected, defined);
};

const checkTermKeys = (value: JsonObject): void => {
  Record.keys(value).forEach((key) => {
    if (!isTermKey(key)) fail('invalid term definition', key);
  });
};

const finishDefinition = (
  active: ActiveContext,
  term: string,
  def: TermDefinition,
  previous: Option.Option<TermDefinition>,
  overrideProtected: boolean,
  defined: Map<string, boolean>,
): void => {
  // 28
  const kept = Option.filter(
    previous,
    (termDefinition) => !overrideProtected && termDefinition.protected,
  );
  if (Option.isSome(kept) && !sameDefinition(def, kept.value)) {
    fail('protected term redefinition', term);
  }
  // 29
  active.terms.set(
    term,
    Option.getOrElse(kept, () => def),
  );
  defined.set(term, true);
};

/** Whether the definition of `term` is still to be created from `local` (§4.2, step 3). */
const isPending = (local: JsonObject, state: DefineState, term: string): boolean =>
  hasOwn(local, term) &&
  !Option.getOrElse(Option.fromUndefinedOr(state.defined.get(term)), () => false);

const sameDefinition = (left: TermDefinition, right: TermDefinition): boolean =>
  Equal.equals(left.iri, right.iri) &&
  left.reverse === right.reverse &&
  left.type === right.type &&
  Equal.equals(left.language, right.language) &&
  Equal.equals(left.direction, right.direction) &&
  left.hasContext === right.hasContext &&
  deepEqual(left.context, right.context) &&
  left.container.length === right.container.length &&
  left.container.every((character) => right.container.includes(character)) &&
  left.index === right.index &&
  left.nest === right.nest &&
  left.prefix === right.prefix;

/**
 * IRI Expansion algorithm.
 *
 * @internal
 */
export const expandIri = (
  env: Env,
  active: ActiveContext,
  value: string,
  vocab = false,
  documentRelative = false,
  local?: JsonObject,
  state?: DefineState,
): Option.Option<string> => {
  // 1
  if (isKeyword(value)) return Option.some(value);
  // 2
  if (hasKeywordForm(value)) return Option.none();
  // 3
  if (local !== undefined && state !== undefined && isPending(local, state, value)) {
    createTermDefinition(env, active, local, value, state);
  }
  const def = termOf(active, value);
  if (Option.isSome(def)) {
    const iri = def.value.iri;
    // 4
    if (Option.exists(iri, isKeyword)) return iri;
    // 5
    if (vocab) return iri;
  }
  // 6
  const colon = value.indexOf(':', 1);
  if (colon !== -1) {
    const prefix = value.slice(0, colon);
    const suffix = value.slice(colon + 1);
    if (prefix === '_' || suffix.startsWith('//')) return Option.some(value);
    if (local !== undefined && state !== undefined && isPending(local, state, prefix)) {
      createTermDefinition(env, active, local, prefix, state);
    }
    const prefixDef = termOf(active, prefix);
    if (Option.isSome(prefixDef) && prefixDef.value.prefix) {
      const prefixIri = prefixDef.value.iri;
      if (Option.isSome(prefixIri)) return Option.some(prefixIri.value + suffix);
    }
    if (isAbsoluteIri(value)) return Option.some(value);
  }
  // 7
  if (vocab && active.vocab !== undefined) return Option.some(active.vocab + value);
  // 8
  if (documentRelative) return Option.some(resolveIri(value, active.base));
  return Option.some(value);
};
