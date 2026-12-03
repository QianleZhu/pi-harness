# agent-desktop on Windows

> Synchronized from `agent-desktop` v1.4.0 (`skills get windows`). Use the core skill's headless observe, act, verify workflow. A platform capability never authorizes headed mode; only the user's explicit request does.

## Setup and permissions

Run `desktop_status` in the signed-in user's interactive desktop session:
- `permissions.accessibility` reports whether UI Automation (UIA) can be created: `granted`, `denied`, or `unknown`.
- `automation` is `not_required`; `screen_recording` is `not_required` when a capture backend is available, otherwise `unknown`.
- There is no OS permission dialog that bypasses a session or integrity boundary. Windows services, secure/locked desktops, and another user's session are not supported targets.

## Platform behavior

- A covered window can be driven headless; minimized controls report offscreen. Headless `desktop_restore` of a minimized window refuses with `POLICY_DENIED` because some Windows apps force activation when restored; restoring a maximized window stays headless.
- **UIPI (User Interface Privilege Isolation)** blocks input into a higher-integrity (Administrator/elevated) process. A working observation does not establish input permission; inform the user if the target requires matching elevation.
- Headless routes use UIA patterns, legacy accessibility, and native control messages without taking focus. `desktop_type`, `desktop_right_click`, `desktop_focus`, an expand that opens a popup (combo box, menu), `desktop_scroll_to` on a Win32 tree view item, and physical input require headed mode; prefer semantic `desktop_set_value` when it fits the task, and never retry a headed-only refusal.
- A ref must be unique in its window or inside its nearest unique ancestor (e.g. a cell inside its row) at capture and resolution. A `root` drill cannot disambiguate identical twins; pick a distinct control.
- `desktop_press({ "combo": "escape", "app": "<app>" })` on a background window collapses an open menu, combo box, or split button via `ExpandCollapsePattern.Collapse` (`delivered_verified` once closed; tree items are never collapsed). `desktop_collapse` works headless on open combo boxes or menus.
- `desktop_press` with `app` or `window_id` works headless only when that process owns the foreground window; otherwise it returns `ACTION_FAILED` (`details.check: process_focus`, `not_delivered`).
- Grids report `row_count` and `column_count`. Locate a row by name and its cells through that row; clicking a grid cell that lists `Click` selects its row.
- Text fields longer than 2048 characters cannot be read via `desktop_get` (`ACTION_FAILED`, `details.kind: "value_exceeds_read_limit"`). Do not retry `desktop_get`; `clear`, `set_value`, `focus`, and `click` still work.
- `desktop_launch` accepts an absolute executable path or a bare program name in Windows / System32 (not arbitrary display names or PATH searches). Without `activate: true`, Windows suppresses activation and returns focus if stolen (`focus_returned`).
- Chromium/Electron trees can be sparse while accessibility settles; finish a bounded observation (`timeout_ms`) before assuming content is absent.
- Open application menus use `surface: "menu"` (no `menubar` surface). Owned popup windows (ribbon drop-downs) use `surface: "popover"`; when multiple popovers exist, disambiguate with `window_id` from `desktop_list_surfaces`. Use `action-center` rather than `quick-settings`.
- Notification reads adopt an already-open Action Center headless; opening it or mutating notifications requires headed mode. Notification waits take ~1.25s median per poll and can miss transient toasts.
- Value verification (`delivered_verified` with `element_value`) confirms only the field, not application commit. `post_action_verification` means readback differed after delivery (e.g. app reformatted the value) — inspect `details.post_state` without repeating the write.

## Troubleshooting

Read `error.disposition` before applying a fix and match both code and message:

| Code and message pattern | Cause and fix |
| --- | --- |
| `PERM_DENIED`: `UI Automation access is denied for this process` | Restricted token or noninteractive session cannot use UIA. Must run in the user's interactive desktop session. |
| `PERM_DENIED`: UIPI, integrity, or elevated target | Target process has higher integrity level. Inform the user; observation does not imply input access. |
| `POLICY_DENIED`: foreground, physical input, or closed Action Center | Route requires headed mode. Stop and tell the user which operation needs headed interaction. |
| `STALE_REF`: `Stored ref does not match any live element` (`resolve_no_candidate`) | Target ref no longer matches a live element. Take a fresh snapshot in the same session. |
| `ACTION_FAILED`: post-action verification or requested value mismatch | Delivery occurred but readback differed (e.g. reformatting). Inspect live state and `details.post_state`; do not repeat blindly. |
| `PERM_DENIED`: `private file DACL grants an untrusted principal` | State folder grants access beyond user/SYSTEM/Administrators. Ask the user to restrict folder permissions or set a private `AGENT_DESKTOP_HOME`. |
| `PERM_DENIED`: `private file parent is owned by a foreign principal` | State folder owner is ineligible. Ask the user to point `AGENT_DESKTOP_HOME` to a fresh folder under their profile. |
