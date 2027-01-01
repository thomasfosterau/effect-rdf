#!/usr/bin/env sh
# Checks out the W3C and community conformance test suites into ./.test-suites
# (git-ignored), each at the commit scripts/test-suites.txt pins. Fails when a
# suite cannot be fetched. Without the suites the conformance tests skip,
# except under REQUIRE_SUITES=1 (as in `vp run ci`), where they fail.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MANIFEST="$ROOT/scripts/test-suites.txt"
DIR="${RDF_TEST_SUITES:-$ROOT/.test-suites}"
mkdir -p "$DIR"

# fetch <name> [sparse-checkout pattern...]
fetch() {
  name="$1"
  shift
  repo="$(awk -v n="$name" '$1 == n { print $2 }' "$MANIFEST")"
  commit="$(awk -v n="$name" '$1 == n { print $3 }' "$MANIFEST")"
  if [ -z "$repo" ] || [ -z "$commit" ]; then
    echo "fetch-test-suites: no pin for $name in $MANIFEST" >&2
    exit 1
  fi
  dest="$DIR/$name"
  if [ "$(git -C "$dest" rev-parse -q --verify HEAD 2>/dev/null || true)" = "$commit" ]; then
    return
  fi
  if [ ! -d "$dest/.git" ]; then
    rm -rf "$dest"
    git init -q "$dest"
    git -C "$dest" remote add origin "https://github.com/$repo"
  fi
  if [ "$#" -gt 0 ]; then
    # Only these paths, and only their blobs (the repository is large).
    git -C "$dest" sparse-checkout set --no-cone "$@"
    git -C "$dest" fetch -q --depth 1 --filter=blob:none origin "$commit"
  else
    git -C "$dest" fetch -q --depth 1 origin "$commit"
  fi
  git -C "$dest" checkout -q --detach FETCH_HEAD
  echo "fetch-test-suites: $name at $commit"
}

fetch rdf-tests
fetch json-ld-api
fetch json-ld-framing
fetch data-shapes
fetch shexTest
fetch N3
# The W3C CSV on the Web suite (effect-rdf/csvw): only its tests/ directory (the
# repository also holds the specifications' sources).
fetch csvw '/tests/'
# veraPDF's PDF/A and PDF/UA corpus, for XMP (effect-rdf/xmp): only its metadata
# sections (the whole corpus is several hundred MB).
fetch veraPDF-corpus '/*/*Metadata/' '/Isartor test files/*/*Metadata/'
# The RDFa test suite (effect-rdf/rdfa): only its test-suite/ directory (the
# repository is the rdfa.info site).
fetch rdfa '/test-suite/'
# The Microdata to RDF test suite (effect-rdf/structured): its tests/ and the
# default registry in ns/.
fetch microdata-rdf '/tests/' '/ns/'
# The XPath/XQuery suite, for SPARQL's REGEX and REPLACE (effect-rdf/sparql): only the
# fn:matches and fn:replace tests (the repository holds tens of thousands more).
fetch qt4tests '/fn/matches.xml' '/fn/matches.re.xml' '/fn/matches/' '/fn/replace.xml'
# The RDF Dataset Canonicalization suite (effect-rdf/canonicalization): only its
# tests/ directory (the repository also holds the specification's source).
fetch rdf-canon '/tests/'
# The W3C RIF test cases (effect-rdf/rif), from a RIF engine that holds a copy: they are on
# w3.org only, as an archive that no commit pins. Only the RIF Core ones.
fetch rif-tests '/tests/data/test_suite/Core/'
# The rules of SPARQL 1.1's rif01 test (effect-rdf/sparql/rif), which rdf-tests names but
# leaves out, from Sesame's copy of the SPARQL suite.
fetch sesame '/testsuites/sparql/src/main/resources/testcases-sparql-1.1-w3c/entailment/rif01.rif'
echo "Test suites available in $DIR"
