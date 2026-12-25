/**
 * JSON Schemas for every structured J-D-C file, plus a small validator.
 *
 * These schemas are the contract for people, the UI and coding agents:
 * `jdc schema list` / `jdc schema get <type>` print them. Change a shape here
 * and the service, CLI and UI all pick it up. Unknown extra properties are
 * allowed and preserved, so newer files or hand-added notes are never stripped.
 *
 * The validator supports the subset used below: type, required, properties,
 * items, enum, minLength. It is deliberately dependency-free so the service
 * runs with Node.js alone.
 */

import { needsPrefix, TEXT_PREFIX } from "./erd-sql.mjs";

export const FORMAT_VERSION = 1;

export const STATUSES = ["draft", "proposed", "approved", "implemented", "outdated", "archived"];
export const DOC_KINDS = ["doc", "requirement", "decision", "api", "test-plan", "ui-plan", "note", "glossary", "meeting"];
export const NODE_KINDS = ["box", "note", "text", "actor", "client", "service", "database", "queue", "storage", "external", "decision", "boundary", "group", "doc"];
export const LINK_TYPES = ["requires", "depends_on", "implements", "documents", "tests", "uses", "references", "decided_by", "related_to"];
export const CARDINALITY = ["one", "many"];

const id = { type: "string", minLength: 1 };
const num = { type: "number" };

export const SCHEMAS = {
  workspace: {
    title: "Workspace manifest (jdc.json)",
    type: "object",
    required: ["formatVersion", "id", "name"],
    properties: { formatVersion: { type: "integer" }, id, name: { type: "string" }, created: { type: "string" }, settings: { type: "object" } },
  },
  doc: {
    title: "Markdown document (any .md file). Frontmatter keys below are optional; unknown keys are kept as written.",
    type: "object",
    properties: {
      id, title: { type: "string" }, type: { type: "string", enum: DOC_KINDS },
      status: { type: "string", enum: STATUSES }, tags: { type: "array", items: { type: "string" } },
    },
  },
  timeline: {
    title: "Timeline entry (timeline/YYYY-MM-DD-HHMMSS-<title>.md), written by the app: frontmatter keys, then Markdown. Entries are a record; do not edit them.",
    type: "object",
    required: ["id", "title", "at", "source"],
    properties: {
      id, title: { type: "string" }, type: { type: "string", enum: ["timeline"] }, at: { type: "string", description: "Time in UTC, ISO 8601." },
      source: { type: "string", enum: ["review", "note", "agent"], description: "review: an agent's changes the person kept. note: written by the person. agent: written by an agent while review was off." },
      by: { type: "string", description: "Name of the agent." }, items: { type: "array", items: id, description: "Ids of the documents, boards and ERDs it is about." },
    },
  },
  board: {
    title: "System design canvas (*.board.json)",
    type: "object",
    required: ["formatVersion", "id", "type", "title", "nodes", "edges"],
    properties: {
      formatVersion: { type: "integer" }, id, type: { type: "string", enum: ["board"] }, title: { type: "string" },
      description: { type: "string" }, status: { type: "string", enum: STATUSES },
      nodes: {
        type: "array",
        items: {
          type: "object", required: ["id", "kind", "x", "y"],
          properties: {
            id, kind: { type: "string", enum: NODE_KINDS }, label: { type: "string" }, text: { type: "string" },
            ref: { type: "string", description: "Item id this node represents, e.g. a document." },
            x: num, y: num, width: num, height: num, parent: { type: "string", description: "Id of a group/boundary node that contains this node; x/y are then relative to it." },
            color: { type: "string" },
          },
        },
      },
      edges: {
        type: "array",
        items: {
          type: "object", required: ["id", "from", "to"],
          properties: {
            id, from: id, to: id, label: { type: "string" },
            style: { type: "string", enum: ["solid", "dashed"] }, arrow: { type: "string", enum: ["end", "both", "none"] },
          },
        },
      },
    },
  },
  erd: {
    title: "Entity-relationship model (*.erd.json)",
    type: "object",
    required: ["formatVersion", "id", "type", "title", "entities", "relationships"],
    properties: {
      formatVersion: { type: "integer" }, id, type: { type: "string", enum: ["erd"] }, title: { type: "string" },
      description: { type: "string" }, status: { type: "string", enum: STATUSES },
      entities: {
        type: "array",
        items: {
          type: "object", required: ["id", "name", "fields"],
          properties: {
            id, name: { type: "string", minLength: 1 }, description: { type: "string" }, x: num, y: num, color: { type: "string" },
            fields: {
              type: "array",
              items: {
                type: "object", required: ["id", "name"],
                properties: {
                  id, name: { type: "string", minLength: 1 }, type: { type: "string", description: "Data type, or empty while undecided." },
                  nullable: { type: "boolean" }, pk: { type: "boolean" }, unique: { type: "boolean" }, default: { type: "string" },
                  references: { type: "object", required: ["entity"], properties: { entity: id, field: id }, description: "Foreign key target: entity id and field id." },
                  note: { type: "string" },
                },
              },
            },
            indexes: {
              type: "array",
              description: "Indexes on this entity. Exported to MySQL DDL as KEY, UNIQUE KEY or FULLTEXT KEY.",
              items: {
                type: "object", required: ["id", "fields"],
                properties: {
                  id, name: { type: "string", description: "Index name in SQL; generated from the table and columns when empty." },
                  fields: { type: "array", items: id, description: "Field ids, in index column order." },
                  unique: { type: "boolean" },
                  type: { type: "string", enum: ["index", "fulltext"], description: "\"fulltext\" for a MySQL FULLTEXT index; ordinary otherwise." },
                  note: { type: "string" },
                },
              },
            },
          },
        },
      },
      relationships: {
        type: "array",
        items: {
          type: "object", required: ["id", "from", "to"],
          properties: {
            id, name: { type: "string" }, note: { type: "string" },
            from: { type: "object", required: ["entity", "cardinality"], properties: { entity: id, field: id, cardinality: { type: "string", enum: CARDINALITY }, optional: { type: "boolean" } } },
            to: { type: "object", required: ["entity", "cardinality"], properties: { entity: id, field: id, cardinality: { type: "string", enum: CARDINALITY }, optional: { type: "boolean" } } },
          },
        },
      },
    },
  },
  pins: {
    title: "Code files pinned to one item (pins/<item id>.json). Change it with `jdc pin`, which works out the fingerprints.",
    type: "object",
    required: ["formatVersion", "item", "files"],
    properties: {
      formatVersion: { type: "integer" }, item: id,
      files: {
        type: "array",
        items: {
          type: "object", required: ["id", "path", "fingerprint"],
          properties: { id, path: id, fingerprint: { type: "string", description: "Content of the file when it was last checked against the item." }, checked: { type: "string" }, by: { type: "string" } },
        },
      },
    },
  },
  links: {
    title: "Typed links between items (links.json)",
    type: "object",
    required: ["formatVersion", "links"],
    properties: {
      formatVersion: { type: "integer" },
      links: {
        type: "array",
        items: { type: "object", required: ["id", "from", "type", "to"], properties: { id, from: id, to: id, type: { type: "string", enum: LINK_TYPES }, note: { type: "string" } } },
      },
    },
  },
};

/** Validate `value` against `schema`; returns a list of "path: message" strings. */
export function validate(schema, value, at = "$") {
  const errors = [];
  const t = schema.type;
  const typeOk =
    t === undefined ||
    (t === "object" && value && typeof value === "object" && !Array.isArray(value)) ||
    (t === "array" && Array.isArray(value)) ||
    (t === "string" && typeof value === "string") ||
    (t === "number" && typeof value === "number" && Number.isFinite(value)) ||
    (t === "integer" && Number.isInteger(value)) ||
    (t === "boolean" && typeof value === "boolean");
  if (!typeOk) return [`${at}: expected ${t}`];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: must be one of ${schema.enum.join(", ")}`);
  if (schema.minLength && typeof value === "string" && value.length < schema.minLength) errors.push(`${at}: must not be empty`);
  if (t === "object") {
    for (const key of schema.required || []) if (value[key] === undefined) errors.push(`${at}.${key}: is required`);
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (value[key] !== undefined) errors.push(...validate(sub, value[key], `${at}.${key}`));
    }
  }
  if (t === "array" && schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${at}[${i}]`)));
  return errors;
}

/**
 * Meaning-level checks beyond the schema: duplicate ids, edges to missing
 * nodes, foreign keys to missing fields, and so on. Returns warnings with a
 * severity so the Problems panel can list them; none of them block saving.
 */
export function checkSemantics(type, data) {
  const out = [];
  const dupes = (list, what) => {
    const seen = new Set();
    for (const x of list || []) {
      if (seen.has(x.id)) out.push({ severity: "error", message: `Duplicate ${what} id "${x.id}".` });
      seen.add(x.id);
    }
    return seen;
  };
  if (type === "board") {
    const ids = dupes(data.nodes, "node");
    dupes(data.edges, "edge");
    for (const e of data.edges || []) {
      if (!ids.has(e.from)) out.push({ severity: "error", message: `Edge "${e.id}" starts at missing node "${e.from}".`, target: e.id });
      if (!ids.has(e.to)) out.push({ severity: "error", message: `Edge "${e.id}" ends at missing node "${e.to}".`, target: e.id });
    }
    for (const n of data.nodes || []) if (n.parent && !ids.has(n.parent)) out.push({ severity: "warning", message: `Node "${n.label || n.id}" has missing parent "${n.parent}".`, target: n.id });
  }
  if (type === "erd") {
    const ents = new Map();
    dupes(data.entities, "entity");
    dupes(data.relationships, "relationship");
    const names = new Set();
    for (const en of data.entities || []) {
      ents.set(en.id, en);
      const lower = (en.name || "").toLowerCase();
      if (names.has(lower)) out.push({ severity: "error", message: `Two entities are named "${en.name}".`, target: en.id });
      names.add(lower);
      const fnames = new Set();
      for (const f of en.fields || []) {
        const fl = (f.name || "").toLowerCase();
        if (fnames.has(fl)) out.push({ severity: "error", message: `Entity "${en.name}" has two fields named "${f.name}".`, target: en.id });
        fnames.add(fl);
      }
      checkIndexes(en, out);
      if (!(en.fields || []).some((f) => f.pk)) out.push({ severity: "info", message: `Entity "${en.name}" has no primary key yet.`, target: en.id });
    }
    for (const en of data.entities || []) {
      for (const f of en.fields || []) {
        if (!f.references) continue;
        const target = ents.get(f.references.entity);
        if (!target) out.push({ severity: "error", message: `${en.name}.${f.name} references missing entity "${f.references.entity}".`, target: en.id });
        else if (f.references.field && !(target.fields || []).some((x) => x.id === f.references.field)) out.push({ severity: "error", message: `${en.name}.${f.name} references missing field in ${target.name}.`, target: en.id });
      }
    }
    for (const r of data.relationships || []) {
      for (const end of ["from", "to"]) {
        const ref = r[end];
        const en = ref && ents.get(ref.entity);
        if (!en) { out.push({ severity: "error", message: `Relationship "${r.name || r.id}" ${end} missing entity "${ref?.entity}".`, target: r.id }); continue; }
        if (ref.field && !(en.fields || []).some((x) => x.id === ref.field)) out.push({ severity: "error", message: `Relationship "${r.name || r.id}" ${end} field not found in ${en.name}.`, target: r.id });
      }
      if (r.from?.cardinality === "many" && r.to?.cardinality === "many") out.push({ severity: "warning", message: `Relationship "${r.name || r.id}" is many-to-many; consider an explicit join entity.`, target: r.id });
    }
  }
  return out;
}

/**
 * Checks for one entity's indexes, added to `out` as problems.
 * Errors block agent edits (see rejectNewErrors in workspace.mjs); warnings and
 * info are advice shown in the editor and the Problems panel.
 *   - error: an index lists a field the entity does not have
 *   - error: two indexes share a name (MySQL names are unique per table), or one is named PRIMARY
 *   - warning: an index has no fields, or lists the same field twice
 *   - warning: a full-text index is also marked unique (MySQL has no unique full-text index)
 *   - info: an index repeats the primary key or another index, or indexes a TEXT/BLOB
 *     column (the DDL export then uses a prefix length)
 */
function checkIndexes(en, out) {
  const fields = new Map((en.fields || []).map((f) => [f.id, f]));
  const names = new Set();
  const seen = new Map();
  const pkKey = (en.fields || []).filter((f) => f.pk).map((f) => f.id).join(",");
  for (const ix of en.indexes || []) {
    const label = ix.name || `(${(ix.fields || []).map((fid) => fields.get(fid)?.name ?? fid).join(", ")})`;
    const where = `Index ${label} on "${en.name}"`;
    const list = ix.fields || [];
    if (!list.length) out.push({ severity: "warning", message: `${where} has no fields.`, target: en.id });
    for (const fid of list) if (!fields.has(fid)) out.push({ severity: "error", message: `${where} lists missing field "${fid}".`, target: en.id });
    if (new Set(list).size !== list.length) out.push({ severity: "warning", message: `${where} lists the same field twice.`, target: en.id });
    if (ix.name) {
      const lower = ix.name.trim().toLowerCase();
      if (lower === "primary") out.push({ severity: "error", message: `${where}: "PRIMARY" is reserved for the primary key.`, target: en.id });
      else if (names.has(lower)) out.push({ severity: "error", message: `Entity "${en.name}" has two indexes named "${ix.name}".`, target: en.id });
      names.add(lower);
    }
    if (ix.type === "fulltext" && ix.unique) out.push({ severity: "warning", message: `${where} is full-text and unique; MySQL has no unique full-text index.`, target: en.id });
    const key = `${ix.type === "fulltext" ? "ft" : "bt"}:${list.join(",")}`;
    if (list.length && ix.type !== "fulltext" && list.join(",") === pkKey) out.push({ severity: "info", message: `${where} repeats the primary key.`, target: en.id });
    else if (list.length && seen.has(key)) out.push({ severity: "info", message: `${where} repeats index ${seen.get(key)}.`, target: en.id });
    if (list.length && !seen.has(key)) seen.set(key, label);
    if (ix.type !== "fulltext" && list.some((fid) => needsPrefix(fields.get(fid)?.type)))
      out.push({ severity: "info", message: `${where} includes a TEXT/BLOB column; the MySQL export indexes its first ${TEXT_PREFIX} characters.`, target: en.id });
  }
}
