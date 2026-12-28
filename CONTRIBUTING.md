# Contributing

1. Read [AGENTS.md](AGENTS.md) and the product plan before proposing changes.
2. Open an issue or discuss substantial changes first so their scope fits the project. Small fixes may be proposed directly.
3. Keep changes focused, explain behavior and limitations, and run the relevant checks from the README. Do not include secrets or private workspace data in examples.
4. By submitting a contribution, you agree to provide it under this repository's MIT license and confirm you have the right to do so. Preserve third-party notices and identify new dependencies and their licenses.

Project maintainers review contributions; submission does not guarantee acceptance. This policy can evolve as the project grows.

To release the desktop app, set the same new version in `desktop/Cargo.toml`, `desktop/package.json` and `package.json` (and their lock files), and describe it in `docs/releases/v<version>.md`. When that is on main, the Desktop app workflow tests the installers and publishes them as release `v<version>`. A version that is published already, or has no such file, is not released.

The front page is `docs/site/index.html`, plain HTML with no build step. When a change alters how the app looks, run `npm run build && node docs/site/shots.mjs` to take its pictures and the README's again.
