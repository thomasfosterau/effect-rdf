/**
 * The synthetic N3 document the N3 benchmarks parse: 3,000 blocks that
 * between them use prefixes, literals of every kind, blank-node property
 * lists, collections, formulas, paths, `is … of`, rules and `=`.
 */
const block = (index: number) => `
# block ${index}
@prefix ex: <http://example.org/> .
ex:s${index} a ex:Thing ; ex:name "thing ${index}"@en , "chose"@fr ; ex:n ${index} , ${index}.5 , ${index}e3 ;
  ex:knows [ ex:p ex:o ; ex:q ( 1 2 "three" <http://example.org/four> ) ] ;
  ex:says { ex:a ex:b ex:c . ?x ex:d _:b${index} } ;
  ex:path ex:s${index}!ex:p^ex:q ; is ex:inverse of ex:t${index} ; <= { ?y ex:e ?z } .
{ ?x a ex:Thing . ?x ex:n ?n } => { ?x ex:value ?n ; ex:flag true } .
ex:t${index} = ex:u${index} ; ex:label """long
string ${index}""" ; ex:dt "2024-01-0${index % 9}"^^<http://www.w3.org/2001/XMLSchema#date> .
`;
/** The document (about 1.6 MB). */
export const big = Array.from({ length: 3000 }, (_, index) => block(index)).join('');
