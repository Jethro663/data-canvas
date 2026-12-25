// Type declarations so the import dialog can use the MySQL reader (plain JS so tests can run it).
export type ImportedField = { id: string; name: string; type?: string; nullable?: boolean; pk?: boolean; unique?: boolean; default?: string; references?: { entity: string; field?: string }; note?: string }
export type ImportedIndex = { id: string; name?: string; fields: string[]; type?: 'index' | 'fulltext'; unique?: boolean; note?: string }
export type ImportedEntity = { id: string; name: string; description?: string; x: number; y: number; fields: ImportedField[]; indexes?: ImportedIndex[] }
type End = { entity: string; field?: string; cardinality: 'one' | 'many'; optional?: boolean }
export type ImportedRel = { id: string; from: End; to: End }
export type ErdImport = { entities: ImportedEntity[]; relationships: ImportedRel[]; messages: string[]; missing: { table: string; field: string; to: string; toField?: string }[] }
type Existing = { id: string; name: string; x?: number; y?: number; fields: { id: string; name: string; pk?: boolean }[] }
export function mysqlToErd(sql: string, opts?: { existing?: Existing[]; keepSerial?: boolean; newId?: (prefix: string) => string }): ErdImport
