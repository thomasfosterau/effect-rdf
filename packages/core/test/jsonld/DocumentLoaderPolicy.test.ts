/** The HTTP document loader's request policy (unit level, over a stub `HttpClient`). */
import { describe, expect, it } from '@effect/vitest';
import * as Array from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as TestClock from 'effect/testing/TestClock';
import { DocumentLoader, JsonLdError } from '../../src/jsonld/index.ts';

const stub = (body: (url: string) => string, requested: Array<string> = []) =>
  HttpClient.make((request) =>
    Effect.sync(() => {
      requested.push(request.url);
      return HttpClientResponse.fromWeb(
        request,
        new Response(body(request.url), { headers: { 'content-type': 'application/ld+json' } }),
      );
    }),
  );

const loader = (client: HttpClient.HttpClient, policy?: DocumentLoader.HttpOptions) =>
  DocumentLoader.makeHttpWith(policy).pipe(Effect.provideService(HttpClient.HttpClient, client));

describe('DocumentLoader.refusal', () => {
  it('refuses non-HTTP schemes and non-public hosts', () => {
    const refused = [
      'file:///etc/passwd',
      'ftp://example.org/x',
      'http://localhost/x',
      'http://api.localhost/x',
      'http://127.0.0.1/x',
      'http://10.1.2.3/x',
      'http://172.16.0.1/x',
      'http://192.168.1.1/x',
      'http://169.254.169.254/latest/meta-data',
      'http://0.0.0.0/x',
      'http://[::1]/x',
      'http://[fd00::1]/x',
      'http://[fe80::1]/x',
      'http://[::ffff:127.0.0.1]/x',
    ];
    expect(refused.filter((url) => Option.isNone(DocumentLoader.refusal(url)))).toEqual([]);
    expect(Option.isNone(DocumentLoader.refusal('https://schema.org/'))).toBe(true);
    expect(Option.isNone(DocumentLoader.refusal('http://8.8.8.8/x'))).toBe(true);
    expect(
      Option.isNone(DocumentLoader.refusal('http://localhost/x', { allowPrivateHosts: true })),
    ).toBe(true);
  });
});

describe('DocumentLoader.makeHttpWith', () => {
  it.effect('fetches nothing it refuses', () =>
    Effect.gen(function* () {
      const requested: Array<string> = [];
      const load = yield* loader(stub(() => '{}', requested));
      const error = yield* Effect.flip(load.load('http://169.254.169.254/ctx'));
      expect(error.message).toContain('non-public address');
      expect(requested).toEqual([]);
    }),
  );

  it.effect('refuses a body past maxBytes', () =>
    Effect.gen(function* () {
      const load = yield* loader(
        stub(() => `{"pad": "${'x'.repeat(2000)}"}`),
        { maxBytes: 1000 },
      );
      const error = yield* Effect.flip(load.load('https://example.org/big'));
      expect(error.message).toContain('larger than 1000 bytes');
      const small = yield* loader(
        stub(() => '{"a": 1}'),
        { maxBytes: 1000 },
      );
      expect((yield* small.load('https://example.org/small')).document).toEqual({ a: 1 });
    }),
  );

  it.effect('keeps at most cacheSize documents, dropping the least recently used', () =>
    Effect.gen(function* () {
      const requested: Array<string> = [];
      const load = yield* loader(
        stub(() => '{}', requested),
        { cacheSize: 2 },
      );
      const get = (path: string) => load.load(`https://example.org/${path}`);
      yield* get('a');
      yield* get('b');
      yield* get('a'); // a is now the most recent
      yield* get('c'); // evicts b
      yield* get('a');
      yield* get('b');
      expect(requested.map((url) => url.slice(-1))).toEqual(['a', 'b', 'c', 'b']);
    }),
  );
});

const counting = (fail: (n: number) => boolean) => {
  let calls = 0;
  const source: DocumentLoader.Loader = {
    load: (url) =>
      Effect.suspend(() => {
        calls += 1;
        return fail(calls)
          ? Effect.fail(
              new JsonLdError.JsonLdError({ code: 'loading document failed', message: url }),
            )
          : Effect.as(Effect.sleep('10 millis'), { documentUrl: url, document: {} });
      }),
  };
  return { source, calls: () => calls };
};

describe('DocumentLoader.makeCached', () => {
  it.effect('shares one load between concurrent requests for a document', () =>
    Effect.gen(function* () {
      const { source, calls } = counting(() => false);
      const cached = yield* DocumentLoader.makeCached(source);
      const fiber = yield* Effect.forkChild(
        Effect.all(Array.replicate(cached.load('https://example.org/ctx'), 5), {
          concurrency: 'unbounded',
        }),
      );
      yield* TestClock.adjust('10 millis');
      expect(yield* Fiber.join(fiber)).toHaveLength(5);
      expect(calls()).toBe(1);
    }),
  );

  it.effect('loads a failed document again, and an expired one', () =>
    Effect.gen(function* () {
      const { source, calls } = counting((count) => count === 1);
      const cached = yield* DocumentLoader.makeCached(source, { timeToLive: '1 minute' });
      const load = Effect.andThen(
        Effect.forkChild(cached.load('https://example.org/ctx')),
        (fiber) => Effect.andThen(TestClock.adjust('10 millis'), Fiber.join(fiber)),
      );
      yield* Effect.flip(load);
      yield* load;
      yield* load;
      expect(calls()).toBe(2);
      yield* TestClock.adjust('2 minutes');
      yield* load;
      expect(calls()).toBe(3);
    }),
  );
});

describe('DocumentLoader.extractHtml', () => {
  it.effect('scans unclosed script tags in linear time', () =>
    Effect.gen(function* () {
      const html = '<script>'.repeat(200_000);
      const start = performance.now();
      yield* Effect.flip(DocumentLoader.extractHtml(html, 'https://example.org/'));
      expect(performance.now() - start).toBeLessThan(1000);
    }),
  );

  it.effect('reads every JSON-LD script, skipping others', () =>
    Effect.gen(function* () {
      const html =
        '<script>var x = 1</script><SCRIPT type="application/ld+json">{"a": 1}</SCRIPT >' +
        '<script type="application/ld+json" id="b">[{"b": 2}]</script>';
      const all = yield* DocumentLoader.extractHtml(html, 'https://example.org/', {
        extractAllScripts: true,
      });
      expect(all.document).toEqual([{ a: 1 }, { b: 2 }]);
      const one = yield* DocumentLoader.extractHtml(html, 'https://example.org/#b');
      expect(one.document).toEqual([{ b: 2 }]);
    }),
  );
});
