# Linux development package inspection

Observed on Linux Mint 22.3 on 2026-12-19. This is a review of one local unsigned development artifact, not an inventory of everything linked into it or approval to distribute it.

## Artifact

- `src-tauri/target/release/bundle/deb/J-D-C_0.1.0_amd64.deb`, SHA-256 `bbc8c281c785a988d9ba553e3ede81f60ce1ede6838ddc07adf47ec68b350ee0`.
- Package metadata reports `j-d-c` version `0.1.0`, architecture `amd64`, with Debian dependencies `libwebkit2gtk-4.1-0` and `libgtk-3-0`.
- Its file list contains an application executable, desktop entry, icons and a bundled `libgsttauriasset.so` plugin. No file named license, copyright or notice was present in the package listing. In particular, the repository's MIT license is not currently packaged. Do not treat this development `.deb` as a distribution-ready release.
- The application executable directly declares dynamic dependencies on Wayland, GTK/GDK, WebKitGTK, JavaScriptCoreGTK, GLib/GIO, Cairo, libsoup, libdbus and standard runtime libraries. The bundled plugin directly declares GStreamer and GLib dependencies. A local `ldd` resolves additional transitive dependencies from the host; that result depends on the machine and is not a list of files inside the `.deb`.

## Next release-specific checks

1. Decide which runtime components are bundled, statically linked, dynamically provided by the OS or used only to build. Review their actual license texts and notices, including the bundled GStreamer plugin and system-library boundaries.
2. Include the project license and all applicable third-party notices and source-availability information in the distributable. Verify the generated package contents rather than assuming a source-tree file is included.
3. On a supported clean machine, verify package dependencies, install, launch, uninstall and preservation of user data. Do not infer these results from a successful package build.

Reproduce the inspection with `sha256sum <package>`, `dpkg-deb -f <package>`, `dpkg-deb -c <package>`, and `readelf -d <executable-or-plugin>`. Hashes and dependencies change when the artifact is rebuilt. See [dependency review](dependency-review.md) for the declared-license inventory and source links.

## Follow-up: project license bundled

A subsequent local rebuild produced SHA-256 `17376daf318136946557bcd9c31b7fd781b3a5f6eba2ce685ea59e21d3e09e29`. It includes `usr/lib/J-D-C/licenses/J-D-C-LICENSE.txt`; `python3 tests/check_deb_license.py` verified that file is byte-for-byte identical to the repository's MIT `LICENSE`. The earlier hash and missing-file finding above describe the previous build.

The package listing still contains no separate third-party notice bundle. Adding the project license does not complete the dependency, system-library or source-availability review; this is still an unsigned development artifact, not a distribution-ready release.
