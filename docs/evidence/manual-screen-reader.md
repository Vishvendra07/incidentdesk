# Manual screen-reader check

An agent operated Chrome with real NVDA on December 6, 2026, against the local synthetic IncidentDesk stack.

## Setup and evidence

- Browser: Google Chrome in an Incognito window. The test used the private local session at `http://localhost:3000`; it did not use a signed-in website account.
- Screen reader: NVDA 2026.3.2 with add-ons disabled and a task-specific configuration directory. The signed NVDA installer SHA-256 was checked before launch: `DAF2ABFE6F94BA4CB842D39F1A65224A6C6954AD1CB965332D554B70169BD13E`.
- Data: local seeded demo responders, incident, tasks, and synthetic logs. No production service was involved.
- Evidence came from the keyboard and speech events emitted by NVDA. The table records the spoken sequences passed to its synthesizer.

## Observed actions and announcements

| Action | NVDA announcement |
| --- | --- |
| Load responder chooser | “main landmark”; “IncidentDesk, heading, level 1”; “Choose a seeded team to open the incident room”; responder buttons were announced by name. |
| Navigate the responder choices | Tab focused Taylor Singh; Shift+Tab focused Jordan Reed, then Avery Kim. Each was announced as a Platform team demo-access button. Enter selected Avery. |
| Open the incident room before the fix | NVDA briefly said “unavailable”; the next Tab landed on “Main navigation … Overview, button.” The incident title had not been announced. |
| Recheck sign-in after the fix | NVDA briefly said “unavailable,” then “Checkout latency elevated, heading, level 1.” The heading receives programmatic focus after the incident loads. |
| Tab through the Investigation panel to the editor | “Investigation notes, section, multi line, editable, heading, level 2, Investigation.” A one-character `x` was typed and removed with Backspace; the displayed note text was restored. |
| Save a note change | NVDA announced “Saving…” and “Saved to server.” |
| Focus the first task checkbox | “Check DB load and slow query log AK, check box, not checked.” The checkbox was focused but not toggled. |
| Filter loaded logs for `checkout` | The input was announced as “Filter logs, edit, Filter loaded log records”; the live result status was announced as “Showing 67 matches in loaded records.” |
| Filter loaded logs for `database` | NVDA announced “Showing 0 matches in loaded records.” |

NVDA briefly announced “unavailable” before the incident heading. The browser's automation infobar was also spoken once during the test; it is not IncidentDesk content and is omitted from the app transcript.

## Changes and limits

The incident heading now receives focus after a successful sign-in and incident load. The editor save text is a polite atomic status region. The log-count text becomes a polite atomic status region only while a filter is active, so the unfiltered virtual-scroll loaded count does not announce on every page fetch.

This was a manual check of one Windows/Chrome/NVDA combination on one seeded incident. It is not a WCAG conformance audit, a production acceptance test, or a recording of audible output. The task-choice keyboard path, editor focus and save status, task checkbox, and empty/nonempty log filter status were checked; the rest of the application was not exhaustively reviewed.

After the check, the temporary Incognito window and task-owned NVDA processes were closed. Narrator was not running at cleanup. The notes text was restored and no task checkbox was changed.
