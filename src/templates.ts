/**
 * Starting content for new documents, boards and ERDs.
 *
 * Document templates are plain Markdown bodies keyed by document type (the
 * frontmatter `type`). Edit the text here to change what "New requirement",
 * "New decision" etc. create. Board templates are lists of nodes/edges in the
 * board file format (see desktop/core/src/schemas.json).
 */

export const DOC_TEMPLATES: Record<string, { label: string; body: (title: string) => string }> = {
  doc: { label: 'Document', body: (t) => `# ${t}\n\n` },
  requirement: {
    label: 'Requirement',
    body: (t) => `# ${t}\n\n## Summary\n\nWhat must the system do, for whom, and why?\n\n## Acceptance criteria\n\n- [ ] Given …, when …, then …\n- [ ] \n\n## Out of scope\n\n- \n\n## Open questions\n\n- \n`,
  },
  decision: {
    label: 'Decision record',
    body: (t) => `# ${t}\n\n## Context\n\nWhat situation or problem needs a decision?\n\n## Options\n\n| Option | Pros | Cons |\n| --- | --- | --- |\n| A |  |  |\n| B |  |  |\n\n## Decision\n\nWe chose … because …\n\n## Consequences\n\n- \n`,
  },
  api: {
    label: 'API endpoint',
    body: (t) => `# ${t}\n\n\`POST /api/...\`\n\n## Purpose\n\n## Authentication\n\n## Request\n\n| Field | Type | Required | Notes |\n| --- | --- | --- | --- |\n|  |  |  |  |\n\n## Responses\n\n| Status | Meaning | Body |\n| --- | --- | --- |\n| 200 | OK |  |\n| 422 | Validation failed |  |\n\n## Example\n\n\`\`\`json\n{}\n\`\`\`\n`,
  },
  'test-plan': {
    label: 'Test plan',
    body: (t) => `# ${t}\n\n## Scope\n\n## Cases\n\n| # | Scenario | Steps | Expected | Status |\n| --- | --- | --- | --- | --- |\n| 1 |  |  |  | not run |\n\n## Environments\n\n`,
  },
  'ui-plan': {
    label: 'UI plan',
    body: (t) => `# ${t}\n\n## Screens\n\n## States\n\n- Loading\n- Empty\n- Error\n\n## Accessibility\n\n- [ ] Keyboard reachable\n- [ ] Labels for controls\n`,
  },
  meeting: { label: 'Meeting notes', body: (t) => `# ${t}\n\n**Date:** \n**People:** \n\n## Notes\n\n## Decisions\n\n## Actions\n\n- [ ] \n` },
  glossary: { label: 'Glossary', body: (t) => `# ${t}\n\n| Term | Meaning |\n| --- | --- |\n|  |  |\n` },
  note: { label: 'Note', body: (t) => `# ${t}\n\n` },
}

type N = { id: string; kind: string; label?: string; text?: string; x: number; y: number; width?: number; height?: number; parent?: string }
type E = { id: string; from: string; to: string; label?: string; style?: string }

export const BOARD_TEMPLATES: Record<string, { label: string; nodes: N[]; edges: E[] }> = {
  blank: { label: 'Blank board', nodes: [], edges: [] },
  web: {
    label: 'Web app + API + database',
    nodes: [
      { id: 'user', kind: 'actor', label: 'User', x: 0, y: 120, width: 120, height: 60 },
      { id: 'spa', kind: 'client', label: 'Web app (SPA)', x: 200, y: 110, width: 170, height: 80 },
      { id: 'b', kind: 'boundary', label: 'Server (trust boundary)', x: 440, y: 20, width: 430, height: 270 },
      { id: 'api', kind: 'service', label: 'API', text: 'JSON over HTTPS', x: 30, y: 90, width: 150, height: 80, parent: 'b' },
      { id: 'queue', kind: 'queue', label: 'Job queue', x: 240, y: 30, width: 150, height: 60, parent: 'b' },
      { id: 'db', kind: 'database', label: 'Database', x: 240, y: 160, width: 150, height: 80, parent: 'b' },
      { id: 'files', kind: 'storage', label: 'File storage', x: 940, y: 60, width: 150, height: 70 },
      { id: 'mail', kind: 'external', label: 'Email service', x: 940, y: 180, width: 150, height: 70 },
    ],
    edges: [
      { id: 'e1', from: 'user', to: 'spa', label: 'uses' },
      { id: 'e2', from: 'spa', to: 'api', label: 'HTTPS' },
      { id: 'e3', from: 'api', to: 'db', label: 'SQL' },
      { id: 'e4', from: 'api', to: 'queue', label: 'dispatch', style: 'dashed' },
      { id: 'e5', from: 'api', to: 'files', label: 'signed URLs' },
      { id: 'e6', from: 'queue', to: 'mail', label: 'send', style: 'dashed' },
    ],
  },
  flow: {
    label: 'Flow (steps and a decision)',
    nodes: [
      { id: 's', kind: 'actor', label: 'Start', x: 0, y: 40, width: 110, height: 50 },
      { id: 'a', kind: 'box', label: 'Step 1', x: 170, y: 30, width: 150, height: 70 },
      { id: 'd', kind: 'decision', label: 'Valid?', x: 380, y: 15, width: 120, height: 100 },
      { id: 'ok', kind: 'box', label: 'Continue', x: 570, y: 30, width: 150, height: 70 },
      { id: 'err', kind: 'box', label: 'Show error', x: 365, y: 190, width: 150, height: 70 },
    ],
    edges: [
      { id: 'e1', from: 's', to: 'a' }, { id: 'e2', from: 'a', to: 'd' },
      { id: 'e3', from: 'd', to: 'ok', label: 'yes' }, { id: 'e4', from: 'd', to: 'err', label: 'no' },
    ],
  },
}
