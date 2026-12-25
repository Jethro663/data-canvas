/**
 * "Use this": turns a lesson into the items it adds to a project. Pure, so
 * tests can run it. The Library tab (LibraryView.tsx) sends the result to the
 * service, which gives every file a free name; nothing is overwritten.
 *
 * A copy is the project's own: ordinary files with no tie to the Library.
 */

/** The diagrams to create first. The guide needs their ids. */
export function diagramItems(lesson, title) {
  const copy = (d) => structuredClone(d);
  return [
    { role: "board", type: "board", title, data: { ...copy(lesson.board), description: lesson.tagline } },
    { role: "flow", type: "board", title: `${title}: ${lesson.flow.title}`, data: { nodes: copy(lesson.flow.nodes), edges: copy(lesson.flow.edges) } },
    ...(lesson.erd ? [{ role: "erd", type: "erd", title: `${title}: ${lesson.erd.title}`, data: { entities: copy(lesson.erd.entities), relationships: copy(lesson.erd.relationships) } }] : []),
  ];
}

/** Shape names by id, for the texts about them. */
const names = (lesson) => new Map(lesson.board.nodes.map((n) => [n.id, n.label]));

/**
 * The guide: the lesson as a document of the project.
 * @param {Record<string, string>} ids  ids of the created diagrams, by role
 */
export function guideMarkdown(lesson, title, ids) {
  const name = names(lesson);
  const bullets = (list) => list.map((x) => `- ${x}`).join("\n");
  const fence = (text) => `\`\`\`\n${text}\n\`\`\``;
  return `# ${title}

${lesson.tagline}

${lesson.idea}

- Parts: [[${ids.board}]]
- ${lesson.flow.title}: [[${ids.flow}]]${ids.erd ? `\n- ${lesson.erd.title}: [[${ids.erd}]]` : ""}

## Make it yours

- [ ] Rename the parts on the board to match this project
- [ ] Remove what you don't need yet
- [ ] Write down why you chose this, as a decision record
- [ ] Go through "What breaks first" and note your answer to each

## The parts

${Object.entries(lesson.parts).map(([id, text]) => `- **${name.get(id)}**: ${text}`).join("\n")}

${lesson.walks.map((w) => `## ${w.title}\n\n${w.steps.map((s, i) => `${i + 1}. ${s.text}`).join("\n")}`).join("\n\n")}

## Use it when

${bullets(lesson.use)}

## Leave it when

${bullets(lesson.avoid)}

## What breaks first

${lesson.breaks.map((b) => `- **${b.what}** ${b.fix}`).join("\n")}

${lesson.code.layout ? `## Folders\n\n${fence(lesson.code.layout)}\n\n` : ""}## ${lesson.code.title}

This shows the idea. It is not a complete program.

${fence(lesson.code.text)}

## Sources

${lesson.sources.map((s) => `- [${s.title}](${s.url}), ${s.by}. ${s.note}`).join("\n")}
`;
}
