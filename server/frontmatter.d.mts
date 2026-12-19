// Type declarations so the browser UI can share the frontmatter helpers with the service.
export function splitFrontmatter(text: string): { fm: string | null; body: string; end: number }
export function parseFrontmatter(fm: string | null): Record<string, string | string[]>
export function setFrontmatterKeys(text: string, updates: Record<string, string | string[] | null | undefined>): string
