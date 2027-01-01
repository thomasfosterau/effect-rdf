// The same invented people, in every syntax.
export const EX = 'http://example.org/';
const XSD = 'http://www.w3.org/2001/XMLSchema#',
  RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
/** People in the larger documents: ten statements each. */
const PEOPLE = 10000;
const range = (n) => Array.from({ length: n }, (_, i) => i);
export const ttl = (n = PEOPLE) =>
  `@prefix ex: <${EX}> .\n@prefix xsd: <${XSD}> .\n` +
  range(n)
    .map(
      (i) =>
        `ex:p${i} a ex:Person ;\n  ex:name "Person number ${i}" ;\n  ex:label "person ${i}"@en ;\n  ex:age ${i % 80} ;\n  ex:city ex:city${i % 100} ;\n  ex:address [ ex:street "Street \\"${i}\\"" ; ex:postcode "${3000 + (i % 900)}" ] ;\n  ex:knows ex:p${(i * 7 + 1) % n} , ex:p${(i * 7 + 2) % n} .\n`,
    )
    .join('');
export const nt = (n = PEOPLE) =>
  range(n)
    .map((i) => {
      const s = `<${EX}p${i}>`;
      const p = (x) => `<${EX}${x}>`;
      return (
        [
          `${s} <${RDF}type> ${p('Person')} .`,
          `${s} ${p('name')} "Person number ${i}" .`,
          `${s} ${p('label')} "person ${i}"@en .`,
          `${s} ${p('age')} "${i % 80}"^^<${XSD}integer> .`,
          `${s} ${p('city')} ${p('city' + (i % 100))} .`,
          `${s} ${p('address')} _:a${i} .`,
          `_:a${i} ${p('street')} "Street \\"${i}\\"" .`,
          `_:a${i} ${p('postcode')} "${3000 + (i % 900)}" .`,
          `${s} ${p('knows')} ${p('p' + ((i * 7 + 1) % n))} .`,
          `${s} ${p('knows')} ${p('p' + ((i * 7 + 2) % n))} .`,
        ].join('\n') + '\n'
      );
    })
    .join('');
export const nq = (n = PEOPLE) => nt(n).replace(/ \.\n/g, ` <${EX}g> .\n`);
export const trig = (n = PEOPLE) => {
  const t = ttl(n);
  const k = t.indexOf('ex:p0 ');
  return t.slice(0, k) + `ex:g {\n${t.slice(k)}}\n`;
};
export const jsonld = (n = 2000) => ({
  '@context': {
    '@vocab': EX,
    ex: EX,
    xsd: XSD,
    age: { '@type': 'xsd:integer' },
    city: { '@type': '@id' },
    knows: { '@type': '@id', '@container': '@set' },
    label: { '@language': 'en' },
  },
  '@graph': range(n).map((i) => ({
    '@id': `ex:p${i}`,
    '@type': 'Person',
    name: `Person number ${i}`,
    label: `person ${i}`,
    age: String(i % 80),
    city: `ex:city${i % 100}`,
    address: { street: `Street "${i}"`, postcode: String(3000 + (i % 900)) },
    knows: [`ex:p${(i * 7 + 1) % n}`, `ex:p${(i * 7 + 2) % n}`],
  })),
});
export const rdfxml = (n = PEOPLE) =>
  `<?xml version="1.0"?>\n<rdf:RDF xmlns:rdf="${RDF}" xmlns:ex="${EX}">\n` +
  range(n)
    .map(
      (i) =>
        `<ex:Person rdf:about="${EX}p${i}"><ex:name>Person number ${i}</ex:name><ex:label xml:lang="en">person ${i}</ex:label><ex:age rdf:datatype="${XSD}integer">${i % 80}</ex:age><ex:city rdf:resource="${EX}city${i % 100}"/><ex:address><rdf:Description><ex:street>Street "${i}"</ex:street><ex:postcode>${3000 + (i % 900)}</ex:postcode></rdf:Description></ex:address><ex:knows rdf:resource="${EX}p${(i * 7 + 1) % n}"/><ex:knows rdf:resource="${EX}p${(i * 7 + 2) % n}"/></ex:Person>\n`,
    )
    .join('') +
  '</rdf:RDF>';
export const rdfa = (n = 2000) =>
  `<!DOCTYPE html><html><head><title>x</title></head><body vocab="${EX}" prefix="ex: ${EX} xsd: ${XSD}">` +
  range(n)
    .map(
      (i) =>
        `<div resource="ex:p${i}" typeof="Person"><h2 property="name">Person number ${i}</h2><span property="label" lang="en">person ${i}</span><span property="age" datatype="xsd:integer">${i % 80}</span><a property="city" href="${EX}city${i % 100}">c</a><div property="address" typeof=""><i property="street">Street ${i}</i><b property="postcode">${3000 + (i % 900)}</b></div><a property="knows" href="${EX}p${(i * 7 + 1) % n}">k</a><a property="knows" href="${EX}p${(i * 7 + 2) % n}">k</a></div>`,
    )
    .join('') +
  '</body></html>';
export const queries = {
  lookup: `PREFIX ex: <${EX}> SELECT ?p ?o WHERE { ex:p42 ?p ?o }`,
  join: `PREFIX ex: <${EX}> SELECT ?a ?n WHERE { ?a ex:city ex:city7 . ?a ex:knows ?b . ?b ex:name ?n }`,
  'join-all': `PREFIX ex: <${EX}> SELECT ?a ?n WHERE { ?a ex:knows ?b . ?b ex:name ?n }`,
  optional: `PREFIX ex: <${EX}> SELECT ?a ?n WHERE { ?a a ex:Person OPTIONAL { ?a ex:name ?n } }`,
  filter: `PREFIX ex: <${EX}> SELECT ?a WHERE { ?a ex:age ?g FILTER(?g > 70) }`,
  regex: `PREFIX ex: <${EX}> SELECT ?a WHERE { ?a ex:name ?n FILTER(REGEX(?n, "9+$")) }`,
  'order-limit': `PREFIX ex: <${EX}> SELECT ?a ?n WHERE { ?a ex:name ?n } ORDER BY ?n LIMIT 10`,
  group: `PREFIX ex: <${EX}> SELECT ?c (AVG(?g) AS ?m) (COUNT(*) AS ?k) WHERE { ?a ex:city ?c ; ex:age ?g } GROUP BY ?c`,
  distinct: `PREFIX ex: <${EX}> SELECT DISTINCT ?c WHERE { ?a ex:city ?c }`,
  count: `SELECT (COUNT(*) AS ?n) WHERE { ?s ?p ?o }`,
  minus: `PREFIX ex: <${EX}> SELECT ?a WHERE { ?a a ex:Person MINUS { ?a ex:city ex:city7 } }`,
  'not-exists': `PREFIX ex: <${EX}> SELECT ?a WHERE { ?a a ex:Person FILTER NOT EXISTS { ?a ex:city ex:city7 } }`,
  exists: `PREFIX ex: <${EX}> SELECT ?a WHERE { ?a a ex:Person FILTER EXISTS { ?a ex:knows ?b . ?b ex:city ex:city7 } }`,
  union: `PREFIX ex: <${EX}> SELECT ?a ?v WHERE { { ?a ex:name ?v } UNION { ?a ex:label ?v } }`,
  'order-all': `PREFIX ex: <${EX}> SELECT ?a ?g ?n WHERE { ?a ex:age ?g ; ex:name ?n } ORDER BY DESC(?g) ?n`,
  'distinct-all': `SELECT DISTINCT ?o WHERE { ?s ?p ?o }`,
  star: `PREFIX ex: <${EX}> SELECT * WHERE { ?a a ex:Person ; ex:name ?n ; ex:label ?l ; ex:age ?g ; ex:city ?c ; ex:address [ ex:postcode ?pc ] }`,
  chain: `PREFIX ex: <${EX}> SELECT ?e WHERE { ex:p1 ex:knows ?b . ?b ex:knows ?c . ?c ex:knows ?d . ?d ex:knows ?f . ?f ex:name ?e }`,
  triangle: `PREFIX ex: <${EX}> SELECT * WHERE { ?a ex:knows ?b . ?b ex:knows ?c . ?c ex:knows ?a }`,
  subquery: `PREFIX ex: <${EX}> SELECT ?n ?k WHERE { { SELECT ?b (COUNT(?a) AS ?k) WHERE { ?a ex:knows ?b } GROUP BY ?b ORDER BY DESC(?k) LIMIT 10 } ?b ex:name ?n }`,
  values: `PREFIX ex: <${EX}> SELECT ?a ?n WHERE { VALUES ?c { ex:city1 ex:city2 ex:city3 } ?a ex:city ?c ; ex:name ?n }`,
  bind: `PREFIX ex: <${EX}> SELECT ?u WHERE { ?a ex:name ?n BIND(UCASE(SUBSTR(?n, 1, 8)) AS ?u) }`,
  lang: `PREFIX ex: <${EX}> SELECT ?l WHERE { ?a ?p ?l FILTER(LANG(?l) = "en") }`,
  limit: `SELECT * WHERE { ?s ?p ?o } LIMIT 10`,
  'optional-three': `PREFIX ex: <${EX}> SELECT * WHERE { ?a ex:city ex:city7 OPTIONAL { ?a ex:name ?n } OPTIONAL { ?a ex:mbox ?m } OPTIONAL { ?a ex:knows ?k } }`,
  path: `PREFIX ex: <${EX}> SELECT ?b WHERE { ex:p1 ex:knows+ ?b }`,
};
export const shapes = `@prefix ex: <${EX}> . @prefix sh: <http://www.w3.org/ns/shacl#> . @prefix xsd: <${XSD}> .
ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
 sh:property [ sh:path ex:name ; sh:minCount 1 ; sh:maxCount 1 ; sh:datatype xsd:string ; sh:pattern "^Person" ] ;
 sh:property [ sh:path ex:age ; sh:datatype xsd:integer ; sh:minInclusive 0 ; sh:maxInclusive 78 ] ;
 sh:property [ sh:path ex:knows ; sh:class ex:Person ; sh:nodeKind sh:IRI ] ;
 sh:property [ sh:path ex:address ; sh:node ex:AddressShape ] .
ex:AddressShape a sh:NodeShape ; sh:property [ sh:path ex:postcode ; sh:minLength 4 ; sh:maxLength 4 ; sh:minCount 1 ] .`;
export const shex = `PREFIX ex: <${EX}> PREFIX xsd: <${XSD}>
ex:PersonShape { a [ex:Person] ; ex:name xsd:string /^Person/ ; ex:label LITERAL ; ex:age xsd:integer MININCLUSIVE 0 MAXINCLUSIVE 78 ; ex:city IRI ; ex:address @ex:AddressShape ; ex:knows IRI * }
ex:AddressShape { ex:street xsd:string ; ex:postcode xsd:string LENGTH 4 }`;

/** Chains of classes and properties about eight deep, and 3,000 typed things related to each other. */
export const hierarchy = () => {
  const schema = range(200).map(
    (i) =>
      `ex:C${i + 1} rdfs:subClassOf ex:C${i >> 1} . ex:q${i + 1} rdfs:subPropertyOf ex:q${i >> 1} ; rdfs:domain ex:C${i} .`,
  );
  const things = range(3000).map(
    (i) => `ex:x${i} a ex:C${i % 200} ; ex:q${i % 200} ex:x${(i * 7) % 3000} .`,
  );
  return [
    `@prefix ex: <${EX}> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .`,
    ...schema,
    ...things,
  ].join('\n');
};
export const rdfsRules = `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
{?a rdfs:subClassOf ?b. ?b rdfs:subClassOf ?c}=>{?a rdfs:subClassOf ?c}.
{?a rdfs:subPropertyOf ?b. ?b rdfs:subPropertyOf ?c}=>{?a rdfs:subPropertyOf ?c}.
{?s a ?a. ?a rdfs:subClassOf ?b}=>{?s a ?b}.
{?s ?p ?o. ?p rdfs:subPropertyOf ?q}=>{?s ?q ?o}.
{?s ?p ?o. ?p rdfs:domain ?c}=>{?s a ?c}.`;
