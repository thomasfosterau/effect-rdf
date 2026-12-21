---
'@thomasfosterau/effect-rdf': minor
---

RDF/XML's XML tree, XMP and CSVW model absence with `Option` (breaking):

- `Xml.Element.namespace` and `Xml.Attribute.namespace` are `Option<string>` (none: no namespace).
- `Xml.Document`'s `version`, `encoding`, `standalone` and `doctype`, and `Xml.DocumentType`'s `publicId` and `systemId`, are `Option`s.
- The options of `RdfXml` (`version`, the serializer's `indent`, `nestBlankNodes`, `typedNodes`, `xmlDeclaration`), `Xmp.SerializeOptions`, `Packet.WrapOptions` / `wrapToSize`, `Extract.PngOptions` and CSVW's `Processor`, `Table`, `Csv2Json` and `Csv2Rdf` options no longer accept an explicit `undefined`; leave the key out.
