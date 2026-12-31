/**
 * Decoding of SPARQL 1.1 Protocol requests.
 *
 * A request to the SPARQL endpoint is one of
 *
 * - a query: `GET` with a `query` parameter, `POST` with an
 *   `application/x-www-form-urlencoded` body holding `query`, or `POST` with
 *   an `application/sparql-query` body;
 * - an update: `POST` with an `application/x-www-form-urlencoded` body
 *   holding `update`, or `POST` with an `application/sparql-update` body;
 * - a service description request: `GET` without `query`.
 *
 * The dataset parameters (`default-graph-uri` / `named-graph-uri` for
 * queries, `using-graph-uri` / `using-named-graph-uri` for updates) come from
 * the URL query string, and also from the body of a form request.
 *
 * @since 0.1.0
 */
import * as Match from 'effect/Match';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import type * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as Iri from '../Iri.ts';
import * as Term from '../Term.ts';
import type * as Store from './Store.ts';
import * as ProtocolErrors from './ProtocolErrors.ts';

/**
 * The media type of a direct `POST` query body.
 *
 * @since 0.1.0
 * @category media types
 */
export const SPARQL_QUERY = 'application/sparql-query';

/**
 * The media type of a direct `POST` update body.
 *
 * @since 0.1.0
 * @category media types
 */
export const SPARQL_UPDATE = 'application/sparql-update';

/**
 * The media type of form-encoded requests.
 *
 * @since 0.1.0
 * @category media types
 */
export const FORM = 'application/x-www-form-urlencoded';

/**
 * A decoded protocol operation.
 *
 * @since 0.1.0
 * @category models
 */
export type Operation =
  | {
      readonly _tag: 'Query';
      readonly query: string;
      /** The protocol dataset (`default-graph-uri` / `named-graph-uri`), if any. */
      readonly dataset: Option.Option<Store.DatasetSpec>;
    }
  | {
      readonly _tag: 'Update';
      readonly update: string;
      /** The protocol dataset (`using-graph-uri` / `using-named-graph-uri`), if any. */
      readonly using: Option.Option<Store.DatasetSpec>;
    }
  | { readonly _tag: 'ServiceDescription' };

/**
 * A parsed `Content-Type` header.
 *
 * @since 0.1.0
 * @category models
 */
export interface ContentType {
  readonly mediaType: string;
  readonly parameters: Readonly<Record<string, string>>;
}

/**
 * Parses a `Content-Type` header (media type lower-cased, parameter names
 * lower-cased, quotes removed).
 *
 * @since 0.1.0
 * @category parsing
 */
export const parseContentType = (header?: string): Option.Option<ContentType> => {
  if (header === undefined || header.trim() === '') return Option.none();
  const [type, ...params] = header.split(';');
  const parameters: Record<string, string> = {};
  params.forEach((param) => {
    const eq = param.indexOf('=');
    if (eq < 0) return;
    const key = param.slice(0, eq).trim().toLowerCase();
    const raw = param.slice(eq + 1).trim();
    parameters[key] =
      raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw;
  });
  return Option.some({ mediaType: (type ?? '').trim().toLowerCase(), parameters });
};

/**
 * Whether a content type declares a charset other than UTF-8.
 *
 * @since 0.1.0
 * @category parsing
 */
export const isNonUtf8 = (contentType: ContentType): boolean => {
  const charset = contentType.parameters['charset'];
  return charset !== undefined && !/^utf-?8$/i.test(charset);
};

/**
 * The query string parameters of a request URL.
 *
 * @since 0.1.0
 * @category parsing
 */
export const searchParams = (url: string): URLSearchParams => {
  const found = url.indexOf('?');
  if (found < 0) return new URLSearchParams();
  const hash = url.indexOf('#', found);
  return new URLSearchParams(url.slice(found + 1, hash < 0 ? undefined : hash));
};

const graphList = (
  values: ReadonlyArray<string>,
  baseIri: string,
): Effect.Effect<Array<Term.NamedNode>, ProtocolErrors.ProtocolError> =>
  Effect.forEach(
    values,
    (value) => {
      const iri = Iri.resolve(value, baseIri);
      return Iri.isAbsolute(iri) && !/[\s<>"{}|^`\\]/.test(iri)
        ? Effect.succeed(Term.namedNode(iri))
        : Effect.fail(ProtocolErrors.badRequest(`Invalid graph IRI: ${value}`));
    },
    { concurrency: 1 },
  );

/**
 * Builds the dataset described by protocol parameters (`None` when no
 * parameter is present). When only named graphs are given the default graph
 * is empty, as for `FROM NAMED` in a query.
 *
 * @since 0.1.0
 * @category parsing
 */
export const datasetFromParams = (
  params: URLSearchParams,
  defaultName: string,
  namedName: string,
  baseIri: string,
): Effect.Effect<Option.Option<Store.DatasetSpec>, ProtocolErrors.ProtocolError> =>
  Effect.gen(function* () {
    const defaults = params.getAll(defaultName);
    const named = params.getAll(namedName);
    if (Array.isReadonlyArrayEmpty(defaults) && Array.isReadonlyArrayEmpty(named)) {
      return Option.none();
    }
    return Option.some({
      defaultGraph: yield* graphList(defaults, baseIri),
      namedGraphs: yield* graphList(named, baseIri),
    });
  });

const merge = (left: URLSearchParams, right: URLSearchParams): URLSearchParams => {
  const out = new URLSearchParams(left);
  right.forEach((value, key) => out.append(key, value));
  return out;
};

const single = (
  params: URLSearchParams,
  name: string,
): Effect.Effect<Option.Option<string>, ProtocolErrors.ProtocolError> => {
  const values = params.getAll(name);
  if (values.length > 1) {
    return Effect.fail(ProtocolErrors.badRequest(`Exactly one '${name}' parameter is allowed`));
  }
  return Effect.succeed(Array.head(values));
};

const readBody = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<string, ProtocolErrors.ProtocolError> =>
  Effect.mapError(request.text, (error) =>
    ProtocolErrors.badRequest(`Could not read the request body: ${error.message}`),
  );

/**
 * What a SPARQL endpoint accepts.
 *
 * @since 0.1.0
 * @category models
 */
export interface EndpointKind {
  readonly query: boolean;
  readonly update: boolean;
}

const fromParams = (
  params: URLSearchParams,
  kind: EndpointKind,
  method: string,
  baseIri: string,
): Effect.Effect<Operation, ProtocolErrors.ProtocolError> =>
  Effect.gen(function* () {
    const query = yield* single(params, 'query');
    const update = yield* single(params, 'update');
    if (Option.isSome(query) && Option.isSome(update)) {
      return yield* ProtocolErrors.badRequest("A request cannot have both 'query' and 'update'");
    }
    if (Option.isSome(update)) {
      if (method !== 'POST') {
        return yield* ProtocolErrors.badRequest('Updates must be sent with POST');
      }
      if (!kind.update)
        return yield* ProtocolErrors.badRequest('This endpoint does not accept updates');
      const using = yield* datasetFromParams(
        params,
        'using-graph-uri',
        'using-named-graph-uri',
        baseIri,
      );
      return { _tag: 'Update', update: update.value, using } as const;
    }
    if (Option.isSome(query)) {
      if (!kind.query)
        return yield* ProtocolErrors.badRequest('This endpoint does not accept queries');
      const dataset = yield* datasetFromParams(
        params,
        'default-graph-uri',
        'named-graph-uri',
        baseIri,
      );
      return { _tag: 'Query', query: query.value, dataset } as const;
    }
    if (method === 'GET' || method === 'HEAD') return { _tag: 'ServiceDescription' } as const;
    return yield* ProtocolErrors.badRequest("Missing 'query' or 'update' parameter");
  });

/**
 * Decodes a request to the SPARQL endpoint. `baseIri` resolves relative
 * graph IRIs in the dataset parameters.
 *
 * @since 0.1.0
 * @category decoding
 */
export const decode = (
  request: HttpServerRequest.HttpServerRequest,
  kind: EndpointKind,
  baseIri: string,
): Effect.Effect<Operation, ProtocolErrors.ProtocolError> =>
  Effect.gen(function* () {
    const method = request.method;
    const urlParams = searchParams(request.url);
    if (method === 'GET' || method === 'HEAD') {
      return yield* fromParams(urlParams, kind, method, baseIri);
    }
    if (method !== 'POST') {
      return yield* ProtocolErrors.methodNotAllowed(method, ['GET', 'POST']);
    }
    const parsed = parseContentType(request.headers['content-type']);
    if (Option.isNone(parsed)) {
      return yield* ProtocolErrors.unsupportedMediaType(
        `A POST request needs a Content-Type of ${FORM}, ${SPARQL_QUERY} or ${SPARQL_UPDATE}`,
      );
    }
    const contentType = parsed.value;
    if (isNonUtf8(contentType)) {
      return yield* ProtocolErrors.unsupportedMediaType(
        `Unsupported charset '${contentType.parameters['charset']}' (only UTF-8 is accepted)`,
      );
    }
    return yield* Match.value(contentType).pipe(
      Match.when({ mediaType: FORM }, () =>
        Effect.gen(function* () {
          const body = yield* readBody(request);
          return yield* fromParams(
            merge(urlParams, new URLSearchParams(body)),
            kind,
            method,
            baseIri,
          );
        }),
      ),
      Match.when({ mediaType: SPARQL_QUERY }, () =>
        Effect.gen(function* () {
          if (!kind.query) {
            return yield* ProtocolErrors.unsupportedMediaType(
              'This endpoint does not accept queries',
            );
          }
          if (urlParams.has('query') || urlParams.has('update')) {
            return yield* ProtocolErrors.badRequest(
              `A ${SPARQL_QUERY} request cannot also have a 'query' or 'update' parameter`,
            );
          }
          const query = yield* readBody(request);
          const dataset = yield* datasetFromParams(
            urlParams,
            'default-graph-uri',
            'named-graph-uri',
            baseIri,
          );

          return { _tag: 'Query', query, dataset } as const;
        }),
      ),
      Match.when({ mediaType: SPARQL_UPDATE }, () =>
        Effect.gen(function* () {
          if (!kind.update) {
            return yield* ProtocolErrors.unsupportedMediaType(
              'This endpoint does not accept updates',
            );
          }
          if (urlParams.has('query') || urlParams.has('update')) {
            return yield* ProtocolErrors.badRequest(
              `A ${SPARQL_UPDATE} request cannot also have a 'query' or 'update' parameter`,
            );
          }
          const update = yield* readBody(request);
          const using = yield* datasetFromParams(
            urlParams,
            'using-graph-uri',
            'using-named-graph-uri',
            baseIri,
          );

          return { _tag: 'Update', update, using } as const;
        }),
      ),
      Match.orElse((other) =>
        ProtocolErrors.unsupportedMediaType(
          `Unsupported Content-Type '${other.mediaType}'; expected ${FORM}, ${SPARQL_QUERY} or ${SPARQL_UPDATE}`,
        ),
      ),
    );
  });
