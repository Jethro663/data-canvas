# Accessibility baseline

Status: design target, not a conformance claim. Use [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/) as the starting target for the browser UI, then evaluate platform-specific needs and the complete applicable criteria for each supported release. The app has not undergone a full accessibility audit.

## Baseline for new work

- Every action must be operable without dragging or a mouse. Keyboard focus must remain visible, move in a meaningful order and return to a useful place after dialogs or destructive actions.
- Give controls accessible names, roles and states. Announce save, validation and conflict outcomes without relying on color or location. Keep errors associated with the field or action that produced them.
- Provide a non-spatial object and relationship view for boards. It must permit the same meaningful operations as the visual surface, including creating, editing, connecting and removing items. The board's object list (Alt+O) covers selecting, renaming, connecting and removing, and the inspector covers creating and editing; moving and resizing still need the canvas or the inspector's size fields.
- Support readable text, sufficient text and control contrast, resizing/zoom and reflow. Never communicate a status or relationship by color alone. Provide text alternatives for meaningful images and preserve user-authored alternatives in export.
- Avoid unexpected motion and keyboard traps; respect reduced-motion settings. Confirm that menus and dialogs work with keyboard and assistive technology.

## Evidence needed before release

1. Run the complete core workflow using only a keyboard, including document editing, all board operations, navigation and conflict resolution. Record failures and platform/browser versions.
2. Test with a screen reader on each supported platform, covering labels, status announcements, meaningful board alternatives and focus after dialogs. AT-SPI tree inspection alone does not substitute for a screen-reader test.
3. Measure text and non-text contrast in every theme, and verify resizing/reflow, focus visibility and reduced motion. Include non-spatial equivalents in exports where supported.
4. Use automated checks as a supplement, not the only evidence. Track uncovered criteria and retest after changes.

Current evidence: Chromium automation (Playwright) verifies the board object list from the keyboard: arrow-key selection, F2 rename, Delete, and connecting two shapes with the form; earlier Chrome automation verified selected node movement; the Linux desktop smoke test uses AT-SPI to activate the temporary-file check. These do not establish full keyboard coverage, screen-reader usability, contrast compliance or WCAG conformance.
