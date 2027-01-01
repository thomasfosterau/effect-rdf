import * as Term from '../Term.ts';

/** How many nodes a cache holds before it starts again, so that a stream's memory is bounded. */
const LIMIT = 16_384;

/**
 * The IRI nodes a parser has made, by the text they were read from. Statements repeat their
 * predicates, types and subjects, and a shared node is allocated, checked and hashed once.
 *
 * @internal
 */
export class NodeCache {
  private readonly nodes = new Map<string, Term.NamedNode>();

  get(text: string) {
    return this.nodes.get(text);
  }

  add(text: string, node: Term.NamedNode): Term.NamedNode {
    if (this.nodes.size >= LIMIT) this.nodes.clear();
    this.nodes.set(text, node);
    return node;
  }

  clear(): void {
    this.nodes.clear();
  }
}
