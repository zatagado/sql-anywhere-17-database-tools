# SQL Anywhere 17 Database Tools

Browse tables, views, and procedures over **ODBC**, run SQL from the editor, and view results in a side panel.

## Prerequisites

- **ODBC Data Sources**
- **SQL Anywhere 17 ODBC Driver**

## Installation

1. Download the `.vsix` file.
2. In **VS Code** or a related fork, install the extension using either method:
   - Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) → **Extensions: Install from VSIX…**, then select the `.vsix` file.
   - In the Explorer, right-click the `.vsix` file → **Install Extension VSIX**.
3. Reload instances of **VS Code**.

## Quick start

1. Open **Database Tools** in the Activity Bar → **Add Datasource** and pick your DSN and database **type**. DSN is the datasource name in the ODBC Data Sources application.
2. Expand a datasource to see **Tables**, **Views**, and **Procedures**. Click a view or procedure to preview its definition; use **Select** on a table or view for a generated query.
3. Open a `.sql` file → run **Execute SQL** from the editor toolbar button, or **Alt**+click that button for **Execute SQL with Datasource**, or run either command from the Command Palette.

## Settings

Extension settings can be found under **Settings** → **Extensions** → **SQL Anywhere 17 Database Tools**.

## Commands

You can assign **keybindings** to these commands in **Keyboard Shortcuts**.

| Command | Description |
| --- | --- |
| Add Datasource | Save a datasource: DSN name and database type. |
| Remove Datasource | Remove a saved datasource from the extension. |
| Execute SQL | Run the active **SQL** editor’s selection (if any) or full document; show results in the webview. |
| Execute SQL with Datasource | Pick a datasource, then run SQL like **Execute SQL** (active editor must be **SQL**). |
| Search: Datasource | Search tables, views, and procedures by name and open the chosen object. |
| File: New Scratch SQL File... | Open a new unsaved SQL document for scratch work. |

## Hard-coded V2 regex search example

From the extension root, run:

```bash
npm run example:regex-search
```

Or launch the extension with F5 and run **Run Regex Search V2 Example** from
the Command Palette. Results appear in the **Regex Search V2 Example** output channel.

The example in `src/components/search/regexSearchExample.js` searches the `SAMMDev`
ODBC DSN for case-sensitive `LCP` across procedures, views, and table catalog text.
It selects matching object IDs in SQL, fetches definitions in batches of 50, and
extracts matches in JavaScript. Each page prints object counts, line previews,
0-based match offsets (exclusive end), and elapsed time. It displays at most 500
objects and 500 hits per object, while counting every occurrence in fetched objects.
Definitions stay in the current batch; only previews go to the output channel.

Edit the constants at the top of that file to change the DSN or type filters.
The fixed `LCP` pattern is shared by the SQL and JavaScript regex engines; arbitrary
user regex syntax is outside this example. Set `computeTotalOccurrences` to `true`
to keep fetching remaining candidates after the displayed objects and compute a
database-wide occurrence count. This adds work after the first page. The
10-second first-page goal is measured, not guaranteed. Cancel stops between queries;
each active query has a 30-second driver timeout.

The terminal example needs the existing `odbc` dependency built for the installed
Node runtime and the SQL Anywhere ODBC DSN/driver available to that runtime.

## Building

```bash
yarn install
yarn run rebuild-odbc
yarn run vsce package
```
