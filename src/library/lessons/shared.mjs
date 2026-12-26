/**
 * Short ways to write the diagrams of a lesson. They return the app's own file
 * formats (desktop/core/src/schemas.json), so what the Library shows is what "Use this"
 * writes into a project.
 *
 * Diagrams are at most 460 wide and run from top to bottom: that is the widest
 * drawing that stays readable on a phone. tests/library.test.mjs checks it.
 */

/** A shape. x/y count from its parent when it has one. */
export const n = (id, kind, label, [x, y, width, height], text, parent) => ({ id, kind, label, ...(text ? { text } : {}), x, y, width, height, ...(parent ? { parent } : {}) });

/**
 * A line, written "from>to". `sides` names where it leaves and arrives (t, r,
 * b, l). They are always given, because the board editor draws a line without
 * sides from top to top.
 */
export const e = (id, ends, sides, label, style) => {
  const [from, to] = ends.split(">");
  return { id, from, to, fromHandle: sides[0], toHandle: sides[1], ...(label ? { label } : {}), ...(style ? { style } : {}) };
};

/**
 * A table. Each field is "name type", then any of: pk, unique, null, and
 * "-> table" for a foreign key to that table's id. A third part after "|" is a note.
 */
export const table = (name, [x, y], fields, description) => ({
  id: name, name, ...(description ? { description } : {}), x, y,
  fields: fields.map((line) => {
    const [spec, note] = line.split("|").map((s) => s.trim());
    const [field, type, ...rest] = spec.split(/\s+/);
    const target = rest.includes("->") ? rest[rest.indexOf("->") + 1] : null;
    return {
      id: `${name}_${field}`, name: field, type, nullable: rest.includes("null"),
      ...(rest.includes("pk") ? { pk: true } : {}), ...(rest.includes("unique") ? { unique: true } : {}),
      ...(target ? { references: { entity: target, field: `${target}_id` } } : {}), ...(note ? { note } : {}),
    };
  }),
});

/** An ERD from its tables. Every foreign key becomes a "many to one" relationship. */
export const erd = (title, entities) => ({
  title, entities,
  relationships: entities.flatMap((en) => en.fields.filter((f) => f.references).map((f) => ({
    id: `rel_${f.id}`,
    from: { entity: en.id, field: f.id, cardinality: "many", ...(f.nullable ? { optional: true } : {}) },
    to: { entity: f.references.entity, field: f.references.field, cardinality: "one", ...(f.nullable ? { optional: true } : {}) },
  }))),
});

/** What the browser is for, on every board after the first. */
export const BROWSER = "The customer's side. You don't control it, so check everything it sends.";

/** Where a lesson's facts come from. `kind` is "web", "pdf" (free to download) or "book" (paid). */
export const source = (title, by, url, note, kind = "web") => ({ title, by, url, note, kind });
