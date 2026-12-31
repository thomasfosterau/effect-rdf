/** @internal */
import * as Option from 'effect/Option';
import * as Iri from '../../Iri.ts';

/**
 * Resolves `reference` against `base`; no base (`"@base": null`, or no
 * document URL) leaves it unchanged.
 *
 * @internal
 */
export const resolveIri = (reference: string, base: Option.Option<string>): string =>
  Option.isNone(base) ? reference : Iri.resolve(reference, base.value);

const PARTS =
  /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s;

/**
 * Turns an absolute IRI into a reference relative to `base`, when possible.
 *
 * @internal
 */
export const removeBase = (baseIri: Option.Option<string>, iri: string): string => {
  if (Option.isNone(baseIri)) return iri;
  const base = baseIri.value;
  const match = PARTS.exec(base);
  if (match === null) return iri;
  let root = '';
  if (base !== '') {
    if (match[1] === undefined) return iri;
    root = `${match[1]}:${match[2] !== undefined ? `//${match[2]}` : ''}`;
  }
  if (!iri.startsWith(root)) return iri;
  const restStart = iri.charAt(root.length);
  if (root !== '' && restStart !== '' && !'/?#'.includes(restStart)) return iri;
  const rel = PARTS.exec(iri.slice(root.length));
  if (rel === null) return iri;
  const baseSegments = Iri.removeDotSegments(match[3] ?? '').split('/');
  const iriSegments = Iri.removeDotSegments(rel[3] ?? '').split('/');
  const last = rel[5] !== undefined || rel[4] !== undefined ? 0 : 1;
  // The leading segments the two paths share, keeping at least `last` of the IRI's.
  const differs = baseSegments.findIndex(
    (segment, index) => iriSegments.length - index <= last || segment !== iriSegments[index],
  );
  const common = differs === -1 ? baseSegments.length : differs;
  const baseRest = baseSegments.length - common;
  let out = baseRest > 0 ? '../'.repeat(baseRest - 1) : '';
  out += iriSegments.slice(common).join('/');
  if (rel[4] !== undefined) out += `?${rel[4]}`;
  if (rel[5] !== undefined) out += `#${rel[5]}`;
  if (out === '') out = './';
  if (/^[^/?#]*:/.test(out)) out = `./${out}`;
  if (/^@[a-zA-Z]+$/.test(out)) out = `./${out}`;
  return base === '' || Iri.resolve(out, base) === iri ? out : iri;
};
