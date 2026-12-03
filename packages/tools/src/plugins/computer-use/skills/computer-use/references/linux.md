# agent-desktop on Linux

> Synchronized from `agent-desktop` v1.4.0 (`skills get linux`). Use the core skill's headless observe, act, verify workflow. A platform capability never authorizes headed mode; only the user's explicit request does.

## Setup and permissions

- Requires `at-spi2-core` with bridge fix `dc0dc33` (Ubuntu 24.04+ or equivalent; Ubuntu 22.04's older bridge can abort targets on `Action.GetActions`).
- Run `desktop_status` as the target's user in the same desktop session:
  - `permissions.accessibility` is `granted` when the AT-SPI registry answers (even if `desktop_list_apps` is empty). `denied` with empty `supported_surfaces` means the bus is unreachable.
  - `automation` is `not_required`; `screen_recording` is `not_required` when X11 capture works and `unknown` on Wayland or an unproven display.
- There is no accessibility permission dialog. Targets must share the accessibility bus; never restart another user's or shared host's live bus.

## Platform behavior

- Semantic AT-SPI observation and actions work on both X11 and Wayland, but a reachable bus does not guarantee pointer, window-control, capture, shell, notification, or tray capabilities.
- GTK refs can retain native element addresses/ancestry; Chromium, Qt, and unknown-toolkit refs must be unique in the window or nearest unique ancestor. Refresh refs after list changes.
- Tables report `row_count` and `column_count`; large sheets read visible cells, and tokenless refs are refused when hidden twins could exist. Locate named spreadsheet cells via `desktop_find({ "role": "cell", "name": "B7", "root": "<table ref>" })`. `desktop_set_value` on editable cells supports numbers only headless; text has no background route.
- GTK4 list-backed dropdowns stay in the window tree (use `desktop_wait` with `text` and `desktop_snapshot` with `root` rather than a `menu` surface wait); GTK4 list/grid views lack row nodes for `select`/`click`.
- Popup/dialog openers can take focus and refuse headless; headless `desktop_restore` of a minimized window and headless `desktop_minimize` of the focused window refuse with `POLICY_DENIED`.
- Graceful `desktop_close_app` on a native Wayland client returns `ACTION_NOT_SUPPORTED` (`details.cause: wayland_session`), and fails with `POLICY_DENIED` (`focus_unreadable`) if focus cannot be read.
- `desktop_press` with `app` works headless only when the target window is active (`ACTION_FAILED`, `details.check: window_active` otherwise). `escape` on a background window with a native popup closes it only when a dismissal action exists.
- Wayland refuses headed pointer input and per-window screenshots; display capture uses a portal that can ask the user for consent (ask before triggering and do not retry in a loop). X11 capture depends on compositing.
- Shell notifications require the supported GNOME service; tray reads require `StatusNotifierWatcher`.
- Password-role values are withheld, though fields that only mask text visually may still be readable; treat observation output as sensitive.
- `desktop_launch` accepts a program on PATH, an absolute path, an installed desktop ID, or an unambiguous desktop entry name.

## Troubleshooting

Read `error.disposition` before applying a fix and match both code and message:

| Code and message pattern | Cause and fix |
| --- | --- |
| `PLATFORM_NOT_SUPPORTED`: session bus or accessibility bus unavailable | Must run in the target's desktop session with `at-spi2-core` installed and a shared accessibility bus. |
| `APP_NOT_FOUND`: running but not on the accessibility bus | Toolkit not registered. Chromium may need `--force-renderer-accessibility`; Qt needs `QT_ACCESSIBILITY=1` at launch. |
| `STALE_REF`: `Stored ref does not match any live element` (`resolve_no_candidate`) | Target ref no longer matches a live element. Take a fresh snapshot in the same session. |
| `POLICY_DENIED`: foreground, popup, dialog, or pointer required | Operation cannot run headless. Stop and tell the user which operation needs headed mode. |
| `ACTION_NOT_SUPPORTED`: Wayland pointer input, window operation, or native popup requires input | Display server or toolkit does not provide the route. Use an exposed semantic action or report the limitation. |
| `PERM_DENIED` or `TIMEOUT`: screenshot portal consent | Portal denied or awaits user consent. Ask the user to complete consent; do not loop. |
| `PLATFORM_NOT_SUPPORTED`: missing clipboard owner helper or `wl-clipboard` | X11 needs the packaged `agent-desktop-linux-clipboard-owner` beside the binary; Wayland needs `wl-copy` and `wl-paste`. |
| `PERM_DENIED`: `private file parent is accessible by group or other users` | State root is not private. Ask the user to run `chmod 700 "${AGENT_DESKTOP_HOME:-$HOME/.agent-desktop}"` or set a private `AGENT_DESKTOP_HOME`. |
| `PERM_DENIED`: `private file parent is not owned by the effective user` | State root belongs to another user. Ask the user to point `AGENT_DESKTOP_HOME` at a new directory under their home. |
