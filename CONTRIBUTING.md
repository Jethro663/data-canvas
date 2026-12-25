# Contributing

1. Read [AGENTS.md](AGENTS.md) and the product plan before proposing changes.
2. Open an issue or discuss substantial changes first so their scope fits the project. Small fixes may be proposed directly.
3. Keep changes focused, explain behavior and limitations, and run the relevant checks from the README. Do not include secrets or private workspace data in examples.
4. By submitting a contribution, you agree to provide it under this repository's MIT license and confirm you have the right to do so. Preserve third-party notices and identify new dependencies and their licenses.

Project maintainers review contributions; submission does not guarantee acceptance. This policy can evolve as the project grows.

The front page is `docs/site/index.html`, plain HTML with no build step. When a change alters how the app looks, run `npm run build && node docs/site/shots.mjs` to take its pictures and the README's again.
