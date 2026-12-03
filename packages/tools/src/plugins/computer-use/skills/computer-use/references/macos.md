# agent-desktop on macOS

> Synchronized from `agent-desktop` v1.4.0 (`skills get macos`). Use the core skill's headless observe, act, verify workflow. A platform capability never authorizes headed mode; only the user's explicit request does.

## Setup and permissions

`desktop_status` reports `permissions` and `supported_surfaces`:
- **Accessibility** must be `granted` for observation and actions.
- **Screen Recording** must be `granted` for screenshots.
- Grant access to the launching host app (and the binary if listed separately) via **Settings → Computer Control**. After the user grants permissions, confirm with `desktop_permissions` or `desktop_status`.
- `desktop_permissions` with no flags does not prompt. Passing `request: true` runs a bounded isolated helper; passing `guide: true` opens a visible settings guide. Ask the user before starting either.
- `automation` may report `unknown` when consent would require a prompt.

## Platform behavior

- Native AX element tokens identify individual controls, including twins. A stale token never falls back to a look-alike search. Elements without a token follow the core uniqueness rule.
- `desktop_list_windows` also lists floating or panel windows an app raises above the normal level (such as accessory app settings and panels) while visible.
- `menu` and `menubar` observations are application-owned and can omit `data.window`. An app without an ordinary window may still expose process-owned surfaces. Inspect `supported_surfaces` rather than assuming every surface exists.
- `desktop_press` headless with `app`: `return` and `escape` run as accessibility actions on the focused element. Any other key requires a focused element in the app (`ACTION_FAILED`, `details.check: process_focus`, `not_delivered` otherwise). A modifier shortcut never runs a menu item; `desktop_click` the item instead.
- `desktop_press({ "combo": "escape", "app": "<app>" })` closes an open menu or popover via its cancel action when no focused element takes Escape and verifies closure; with `window_id` it closes the surface shown by that window/app. A popover may appear slightly after the click that opens it — inspect it with `desktop_snapshot({ "app": "<app>", "surface": "popover" })`.
- `desktop_list_surfaces` lists sheets, dialogs, and popovers across every window, not only the focused one. A system service panel (e.g. AirDrop share) is a dialog.
- Headless menu-opening and dialog-opening actions can refuse before delivery. A click inside a popover can refuse with `kind: popover_command`. Headless `desktop_restore` of a minimized window and headless `desktop_minimize` of the focused window refuse with `POLICY_DENIED`. Stop on headed-only refusals rather than retrying.
- A graceful `desktop_close_app` stops on an open alert or sheet with `ACTION_FAILED`, `details.cause: modal_pending`. Answer the prompt or ask before using `force: true`.
- File-name text fields refuse `desktop_set_value` because a changed field could falsely imply a renamed file.
- Tab buttons (`AXRadioButton`, subrole `AXTabButton`) are selected via press rather than writing `AXValue`.
- Chromium accessibility is enabled by the adapter when needed; a sparse read may need another bounded snapshot rather than assuming absence.
- Table cells carry grid addresses in `native_id` (e.g. `B7`); locate with `desktop_find({ "role": "cell", "native_id": "B7", "root": "<table ref>" })`. Spreadsheet formula cells starting with `=` may fail as `delivered_unverified` until committed with `desktop_press({ "combo": "return", "app": "<app>" })`.
- AX success alone does not prove an application effect; verify independently after menu actions or value writes.

## Troubleshooting

Read `error.disposition` before applying a fix and match both code and message:

| Code and message pattern | Cause and fix |
| --- | --- |
| `PERM_DENIED`: Accessibility or Screen Recording permission | Launching app lacks grant. Ask the user to grant it in **Settings → Computer Control**, then recheck with `desktop_permissions`. |
| `POLICY_DENIED`: interaction policy, menu, dialog, or physical route | Operation cannot run headless. Stop and tell the user which operation needs headed mode. |
| `ACTION_NOT_SUPPORTED`: `The field shows a file's name` | Value write cannot prove a rename. Use the app's rename operation or authorized file tool, then verify the file. |
| `STALE_REF`: `Element not found` (`resolution_complete_absence`) | Target could not be resolved. Take a fresh snapshot in the same session; do not infer delivery. |
| `APP_UNRESPONSIVE`: accessibility action did not complete | A modal action may already have landed. If retry is unsafe, inspect surfaces and live state without repeating. |
| `WINDOW_NOT_FOUND`: no window or requested surface | Running process may not own a window. Check `desktop_list_windows` and `desktop_list_surfaces`; wait for the surface instead of activating. |
| `PERM_DENIED`: `private file parent is accessible by group or other users` | State root is not private. Ask the user to run `chmod 700 "${AGENT_DESKTOP_HOME:-$HOME/.agent-desktop}"` or use a private `AGENT_DESKTOP_HOME`. |
| `PERM_DENIED`: `private file parent is not owned by the effective user` | State root belongs to another user. Ask the user to point `AGENT_DESKTOP_HOME` at a new directory under their home. |
| `ACTION_NOT_SUPPORTED`: `The packaged macOS clipboard helper is missing or invalid` | Bundled `agent-desktop-macos-helper` failed path/permission validation (`clipboard_helper_invalid` or `clipboard_helper_not_found`). Report the installation issue; do not treat the clipboard as empty. |
