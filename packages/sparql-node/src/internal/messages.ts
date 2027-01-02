/** What the pool and its workers send each other. */
import type * as Engine from '@thomasfosterau/effect-rdf/sparql/Engine';
import type * as Options from '@thomasfosterau/effect-rdf/sparql/Options';

/** What a worker is started with: options that survive a structured clone. */
export interface WorkerConfig {
  readonly options: Options.Options;
  readonly engine: Pick<Engine.EngineOptions, 'unionDefaultGraph' | 'baseIri' | 'optimize'>;
}

/** An HTTP request that holds a query. */
export interface QueryRequest {
  readonly method: string;
  /** Absolute, as the public sees it. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Empty for a `GET`. */
  readonly body: string;
}

export type ToWorker =
  /** Changes to apply, encoded; the first message holds the whole store. */
  | { readonly _tag: 'Changes'; readonly bytes: Uint8Array }
  | { readonly _tag: 'Request'; readonly id: number; readonly request: QueryRequest }
  /** The server took a chunk of the response, so the worker may send another. */
  | { readonly _tag: 'Taken'; readonly id: number }
  | { readonly _tag: 'Cancel'; readonly id: number };

interface Head {
  readonly id: number;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

export type FromWorker =
  /** The worker holds the store and can answer queries. */
  | { readonly _tag: 'Ready' }
  /** A whole response. */
  | (Head & { readonly _tag: 'Response'; readonly body: Uint8Array })
  /** The head of a response whose body follows in `Chunk`s and ends with `End` or `Failed`. */
  | (Head & { readonly _tag: 'Head' })
  | { readonly _tag: 'Chunk'; readonly id: number; readonly bytes: Uint8Array }
  | { readonly _tag: 'End'; readonly id: number }
  | { readonly _tag: 'Failed'; readonly id: number; readonly message: string };

/** How many chunks of a response a worker sends ahead of the server taking them. */
export const window = 8;
