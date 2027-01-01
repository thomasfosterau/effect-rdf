/**
 * The count of statements that tracing reports for a dataset.
 *
 * @internal
 */
import type { Dataset } from '../Dataset.ts';

/**
 * How many statements a dataset was made from: its size, or before its
 * duplicates are looked for, the number of quads given.
 *
 * @internal
 */
export const statementCount = (dataset: Dataset): number =>
  dataset.state.changes === undefined ? dataset.state.quads.length : dataset.size;
