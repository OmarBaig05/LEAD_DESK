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

## Schedule Gmail emails

For delivery even when your computer is off, select **Gmail Scheduled folder** as the delivery method.

1. Filter and select the desired rows. Open **Open Links**, choose the Gmail link type, and select **Schedule emails**.
2. Enter the Gmail sign-in address, then open the isolated Gmail sign-in window. Sign in to that account in Google Chrome, ensure the Gmail interface is in English, and close the sign-in window. LeadDesk uses that local Chrome profile for up to 24 hours.
3. Enter the From address (the account or an already verified Gmail alias), select the date and time in your local time zone, and review and confirm the exact messages.
4. Keep LeadDesk running until the registration progress reports **Scheduled in Gmail**. Gmail handles delivery afterwards, and registered messages appear in its Scheduled folder. Cancel or change registered messages inside Gmail.

A confirmed pre-submission registration failure retries after five seconds, up to three attempts per message. Subsequent messages continue after a stopped or uncertain registration. In Scheduled emails, use **Retry stopped registrations** to retry an existing batch's eligible stopped messages and confirm their send time. Already confirmed and uncertain messages are excluded from retries.

Gmail permits up to 100 scheduled messages at a time. LeadDesk uses Chrome's web interface, so a changed or unavailable Gmail control stops registration for review. The isolated Chrome profile stays under ignored local data; LeadDesk replaces expired profiles when starting a fresh session. The scheduling review lists matching queued emails by recipient, subject, status, and send time. Remove matches from the current batch to continue with the remaining messages, or resolve each matching record directly. For Gmail-registered messages, first cancel them in Gmail Scheduled, then confirm the cancellation in LeadDesk. For uncertain results, verify Gmail Scheduled or Sent and record the result before another attempt.

A confirmed Gmail registration automatically checks the source row?s Contacted checkbox. Gmail?s actual delivery time and the last-contact date remain separate.

### Local background delivery

Choose **LeadDesk local scheduler** for app-password SMTP delivery.


1. Enable 2-Step Verification on your Google account and create a Google app password at https://myaccount.google.com/apppasswords.
2. Filter your dataset and select the rows to email. Open **Open Links**, choose the Gmail link type, and select **Schedule emails**.
3. Connect the Gmail sign-in address with your app password. Enter the From address (the Gmail account or a verified Gmail Send mail as alias), review the recipients, subjects and bodies, and choose the send date and time in your local time zone.
4. Confirm the reviewed batch. Use **Scheduled emails** in the top bar to inspect, cancel, reconnect accounts, or reschedule blocked messages.

LeadDesk registers a windowless Windows Task Scheduler task which checks the persistent queue every minute. If Task Scheduler is unavailable, it starts an independent windowless background worker that remains active after LeadDesk closes. With the fallback, reopen LeadDesk after restarting Windows to resume delivery. Both modes work when your computer is running, connected to the internet, and your Windows user is signed in. If Windows misses the time, pending messages are processed on the next available run while credentials are valid. Gmail's SMTP service submits each message at delivery time.

The app password and account are encrypted with Windows DPAPI and stored under `data/`. LeadDesk removes credentials 24 hours after connection. A batch scheduled beyond that time requires a renewed connection before delivery. The app password itself remains managed by Google, where it can also be revoked. If credentials are expired or Gmail is unavailable, messages are blocked and can be explicitly rescheduled. Interrupted or partial sends are marked for review to avoid duplicate delivery.

## Security

The backend binds to the loopback interface; state-changing requests require the local application header and reject foreign origins. Link launch resolves stored destinations and validates schemes. Spreadsheet formulas are retained as data, not evaluated. There are no analytics. Scheduled sending connects to Gmail over TLS only after you configure a Gmail account. The queue and encrypted credentials remain in the ignored local data directory, separate from dataset backups.

The Git ignore rules allowlist source files, dependency manifests, tests, documentation, and startup scripts. Local databases, spreadsheets, settings, credentials, and generated files are excluded. Review new files and the staged diff before committing, and extend the allowlist deliberately when adding source directories.

## Tests

Run `python -m pytest backend/tests -q`. For browser tests, install Google Chrome, then run `npm.cmd run test:e2e` inside frontend. Tests use a temporary database and a dedicated localhost port. Synthetic fixtures are generated in memory. Browser-opening calls in tests are mocked.
