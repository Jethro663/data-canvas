// Type declarations so the browser UI can share the MySQL DDL export with the CLI and tests.
type SqlField = { id: string; name: string; type?: string; nullable?: boolean; pk?: boolean; unique?: boolean; default?: string; references?: { entity: string; field?: string } }
type SqlIndex = { id: string; name?: string; fields: string[]; unique?: boolean; type?: 'index' | 'fulltext' }
type SqlEntity = { id: string; name: string; fields: SqlField[]; indexes?: SqlIndex[] }
export const MAX_IDENTIFIER: number
export const TEXT_PREFIX: number
export function quoteId(s: string): string
export function needsPrefix(type: string | undefined): boolean
export function indexName(entity: SqlEntity, index: SqlIndex): string
export function indexLine(entity: SqlEntity, index: SqlIndex): string | null
export function erdToMysql(erd: { entities?: SqlEntity[] }, source?: string): string
