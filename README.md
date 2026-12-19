# LeadDesk

Local, adaptive client outreach workspace for Windows.

## Start

Install Python 3.11+ and Node.js 20+. Run `setup.bat` once to create the Python environment, install packages and build the frontend. Run `start.bat` to serve the app at http://127.0.0.1:8000. Keep the terminal open while using it.

The database lives at `data/leaddesk.sqlite3`. Use the settings icon to download a backup or restore a saved database. Imported source files are never modified and remain outside application storage until imported.

Set your Gmail account and informational sender alias in Dataset settings. An optional `data/local-settings.json` file can supply local defaults, for example `{"gmailAccount":"sender@example.com","senderAliases":["contact@example.com"]}`. Leave the account blank to use the current Gmail session.

## Development

From the project directory, run `python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload` after installing `backend/requirements.txt`. In a second terminal, run `cd frontend`, `npm.cmd install`, then `npm.cmd run dev`. Open http://127.0.0.1:5173. Build with `npm.cmd run build` inside frontend.

## Workflows

- Import CSV or selected XLSX sheets. Check the detected header and preview before committing. Header notes remain available in dataset settings. Empty rows are omitted with a warning; all nonempty data after the chosen header is retained.
- Double-click a cell for inline editing. Click it to open the detailed editor, including native links. Use Columns to reorder, hide, pin or override types. Use Filters to combine conditions and save named views. Slash-separated dates with ambiguous day/month ordering use day-first interpretation; imported values stay intact.
- Drag through the selection checkbox column or Shift-click a range. Select filtered records using the toolbar. Outreach tracking has its own checkbox and status. Click and drag down the Contacted checkboxes to mark or unmark multiple records; each completed drag can be undone in one step.
- Open Links previews stored destinations, supports batches and tracks browser launch requests. It does not send messages or submit forms. Gmail sender aliases must be verified in Gmail.
- Import a correction file as a separate source dataset, or choose the import option to use it directly as a merge source. Then use Merge / Update on the target. Choose matching keys, mappings, conditional rules and append behavior. For daily imports, choose Append new records only to preserve existing matching records and outreach history. For Gmail repair choose the preset and identify any separate official form columns. Approve changes individually. Undo restores the previous snapshot.
- Use the data tools menu to generate draft URLs from existing fields, map outreach statuses, clean data and detect duplicate keys. Export CSV or XLSX from the toolbar. For very long links or multiple links per cell, use CSV.
- Use Ctrl+F for search, Ctrl+A to select filtered records, Ctrl+C to copy, Ctrl+Z to undo, Escape to dismiss dialogs, and Delete to clear an active cell after confirmation.

## Security

The backend binds to the loopback interface; state-changing requests require the local application header and reject foreign origins. Link launch resolves stored destinations and validates schemes. Spreadsheet formulas are retained as data, not evaluated. No accounts, analytics or external API calls.

The Git ignore rules allowlist source files, dependency manifests, tests, documentation, and startup scripts. Local databases, spreadsheets, settings, credentials, and generated files are excluded. Review new files and the staged diff before committing, and extend the allowlist deliberately when adding source directories.

## Tests

Run `python -m pytest backend/tests -q`. For browser tests, install Google Chrome, then run `npm.cmd run test:e2e` inside frontend. Tests use a temporary database and a dedicated localhost port. Synthetic fixtures are generated in memory. Browser-opening calls in tests are mocked.
