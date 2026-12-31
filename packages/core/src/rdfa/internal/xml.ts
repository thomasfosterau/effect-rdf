/**
 * An XML document as the element tree the RDFa processor walks, with a way
 * back to the XML for `rdf:XMLLiteral` values.
 */
import * as Html from '@thomasfosterau/effect-xml/Html';
import * as Xml from '@thomasfosterau/effect-xml/Xml';
import * as Option from 'effect/Option';
import { MAX_DEPTH, TooDeep } from './processor.ts';

const XHTML = 'http://www.w3.org/1999/xhtml';

/** The tree, whether it is XHTML, and the XML serialisation of an element's content. */
export interface Converted {
  readonly root: Html.HtmlElement;
  readonly isXhtml: boolean;
  readonly serializeChildren: (element: Html.HtmlElement) => string;
}

const attributeNamespace = (
  name: Xml.XmlAttribute['name'],
): Option.Option<Html.HtmlAttributeNamespace> => {
  const prefix = Option.getOrElse(name.prefix, () => '');
  if (prefix === 'xmlns' || (prefix === '' && name.local === 'xmlns')) return Option.some('xmlns');
  if (prefix === 'xml' || prefix === 'xlink') return Option.some(prefix);
  return Option.none();
};

/**
 * Converts an XML document. Elements in the XHTML namespace become HTML
 * elements; the rest are marked foreign, so no HTML rule applies to them.
 */
export const fromXml = (document: Xml.XmlDocument): Converted => {
  const sources = new Map<Html.HtmlElement, Xml.XmlElement>();
  const convert = (element: Xml.XmlElement, depth: number): Html.HtmlElement => {
    if (depth > MAX_DEPTH) throw new TooDeep();
    const children: Array<Html.HtmlNode> = [];
    for (const node of element.children) {
      if (node instanceof Xml.XmlElement) children.push(convert(node, depth + 1));
      else if (node instanceof Xml.XmlText || node instanceof Xml.XmlCData)
        children.push(new Html.HtmlText({ data: node.data }));
    }
    const converted = new Html.HtmlElement({
      namespace: Option.contains(element.name.namespace, XHTML) ? 'html' : 'svg',
      name: element.name.local,
      attributes: element.attributes.map(
        (attribute) =>
          new Html.HtmlAttribute({
            name: attribute.name.local,
            value: attribute.value,
            namespace: attributeNamespace(attribute.name),
            prefix: attribute.name.prefix,
          }),
      ),
      children,
      content: Option.none(),
    });
    sources.set(converted, element);
    return converted;
  };
  const root = convert(document.root, 0);
  return {
    root,
    isXhtml: Option.contains(document.root.name.namespace, XHTML),
    serializeChildren: (element) => {
      const source = sources.get(element);
      return source === undefined ? '' : Xml.C14n.exclusive(source.children);
    },
  };
};
