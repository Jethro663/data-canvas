/**
 * Positions for the tables of an ERD, used by the editor's Arrange button and
 * by the MySQL import.
 *
 * Tables that others point at go left, the tables that depend on them go
 * right. A layer taller than MAX_HEIGHT continues in a second column, so 80
 * unrelated tables become a block instead of one very long strip.
 */

/** Horizontal distance between columns. */
const COLUMN = 400;
/** Height of one field row, and of the header plus the gap below a table. */
const ROW = 22, GAP = 90;
/** Tallest column, in canvas units. Raise it for fewer, longer columns. */
const MAX_HEIGHT = 1800;

/**
 * @param {{id: string, fields?: object[]}[]} entities
 * @param {{from: object, to: object}[]} relationships
 * @returns {Map<string, {x: number, y: number}>} position per entity id
 */
export function layoutErd(entities, relationships) {
  const parents = new Map();
  for (const r of relationships) {
    if (r.from.entity === r.to.entity || r.to.cardinality !== "one") continue;
    parents.set(r.from.entity, [...(parents.get(r.from.entity) ?? []), r.to.entity]);
  }
  const depth = new Map();
  const visit = (id, open) => {
    if (depth.has(id)) return depth.get(id);
    if (open.has(id)) return 0; // tables that point at each other in a circle
    open.add(id);
    const d = Math.max(-1, ...(parents.get(id) ?? []).map((p) => visit(p, open))) + 1;
    depth.set(id, d);
    return d;
  };
  for (const e of entities) visit(e.id, new Set());

  const positions = new Map();
  let x = 0;
  for (const d of [...new Set(entities.map((e) => depth.get(e.id)))].sort((a, b) => a - b)) {
    let y = 0;
    for (const e of entities.filter((v) => depth.get(v.id) === d)) {
      const height = (e.fields?.length ?? 3) * ROW + GAP;
      if (y > 0 && y + height > MAX_HEIGHT) { x += COLUMN; y = 0; }
      positions.set(e.id, { x, y });
      y += height;
    }
    x += COLUMN;
  }
  return positions;
}
