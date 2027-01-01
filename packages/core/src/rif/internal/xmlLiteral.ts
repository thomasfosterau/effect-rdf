/**
 * The values of `rdf:XMLLiteral`: two are the same when their canonical XML is.
 *
 * @internal
 */
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Xml from '../../rdfxml/Xml.ts';

/**
 * The canonical form of an XML fragment; `None` if it isn't well-formed.
 *
 * @internal
 */
export const canonicalXml = (text: string): Option.Option<string> =>
  Option.map(Result.getSuccess(Xml.parseResult(`<x>${text}</x>`)), ({ root }) =>
    Xml.canonicalize(root.children),
  );
