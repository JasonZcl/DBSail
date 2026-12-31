# DBSail

Open DBSail and select **EN** in the title bar or on the sign-in page. Open **Preferences** to switch languages, choose Light, Dark or System, adjust the editor and set result limits. Language changes leave SQL, identifiers and data intact.

Use **Sail Demo** to explore a local SQLite database. Double-click a table to browse. Use **File → New connection** to connect to your own database. Check the destination before writing and use a read-only account for production browsing.

Press Ctrl+Enter to run the selection or current statement. Ctrl+Shift+Enter runs the script. Ctrl+K searches the workspace. On macOS use Command instead of Ctrl for these actions.

Double-click a cell to edit a table with a primary key, then press Enter to stage the edit. Review the SQL before applying it. A manual transaction spans tabs using the same database and schema session. Commit or roll back before disconnecting.

## Use the same connections on desktop and in your browser

Click the globe on the left in the desktop app. The default browser signs in to a local service and shows the saved connections. Changes, groups, pins and removals appear in both windows. Removing a connection keeps the database file. The desktop process uses the OS vault for remembered passwords. Re-enter temporary credentials after restarting the app. Configure SSH tunnels and change database file paths on desktop.

Choose **File → Manage web workspace…** or right-click the globe to check active sessions, copy the address without the sign-in key, or stop the service. Choose **Merge previous browser connections** to copy older profiles without overwriting existing ones. To keep a separate list, finish active work and stop the service before selecting **Independent mode**. Start it again from the desktop app. Standalone Web and Docker deployments use separate storage.

The two windows have separate SQL tabs, transaction state, history, personal scripts, reports and sample databases. If a destination changes, review it and choose the correct connection before running a retained draft. Save pending edits before closing either window. Quitting the desktop application stops its local service.

## Reports and team access

Choose **Result tools → Save to dashboard…** to capture selected fields. Open **File → Dashboard…** to view a saved table, chart or metric. To refresh it, run the query again and replace the snapshot. In a browser, **Share read-only result…** creates a link to an independent snapshot of up to 500 rows, 60 columns and 1 MiB. Review sensitive data first. Revoke the link separately even if you remove the report. Local links work only on this computer while the service is running.

In a managed team workspace, open **File → Team workspace…**. An administrator publishes connection details without passwords. A different reviewer or administrator must approve production writes. Check the full SQL before submitting. Run the identical SQL with the original target and parameters within 24 hours of submission. Approval alone never executes the query. Team administrators can configure OIDC or LDAPS using the deployment guide in the Web archive.

See [macOS.md](macOS.md) for the Mac development packages and [使用指南.md](使用指南.md) for the full Chinese guide.

## Finding PostgreSQL tables

Expand a PostgreSQL data source, then a database and a schema to see its tables and views. For example, an empty `postgres / public` does not rule out tables in `sales / reporting` on the same server. Double-click a table or right-click a schema and choose **New query**. Click the count next to a data source to choose visible databases. For databases with multiple schemas, click the count next to the database to choose visible schemas. Both preferences are saved locally.

Browsing the tree leaves the current SQL tab in place. Click the database and schema in the query toolbar to **Switch current query** or open a **New query**. Switching preserves the SQL text and clears the previous result. Finish a manual transaction before switching that query. DBSail reuses your saved settings and opens database sessions as needed. Disconnecting the data source closes all of its sessions.

To find a pending transaction, click the orange key count or right-click the data source and select **Sessions and transactions…**. Use **Go to query** to return to that database and schema. **Release** closes an idle query session and drops its temporary tables. Its SQL tabs remain open. Resolve transactions and staged changes first.

Wait until the destination is visible in the toolbar before running SQL. Pressing Run during a switch sends no query. If another browser tab has changed the data source, download your SQL drafts, refresh the page and check the destination. Use F12 over a table name or alias to open its definition, including references to another schema in the same database.

Changing the default database or schema keeps existing drafts, history, favorites and private scripts on their original targets. Generated PostgreSQL statements include the schema. For handwritten SQL, qualify table names if a temporary table has the same name. If a connection drops during a write, check the outcome before running it again. DBSail never automatically repeats user SQL.

In a new or edited connection, select **Test connection** to choose the database and schema before saving. If `public` is unavailable, choose an accessible schema. The directory checks database `CONNECT` and schema `USAGE` privileges. Reading table contents requires the corresponding data privileges.

## Other databases on the same server

Expand the existing data source in the sidebar. MySQL, MariaDB, TiDB, OceanBase in MySQL mode, seekdb and ClickHouse list databases directly. CockroachDB and SQL Server group schemas under each database. Oracle lists schemas within a service. DuckDB shares the open file across schema sessions. With SQL Server, check the login's default schema in the toolbar and qualify names like `[reports].[customers]` in handwritten SQL.

Redis, MongoDB and Neo4j open their own browsers under the saved source. Redis lists the current number and databases reported by `INFO keyspace`. Enter a number manually for an empty or unlisted database. Missing permissions can limit discovery.

If the server allows access to a database but restricts enumeration, click the database name and choose **Enter database name**. For servers with multiple schemas, choose **Load schemas** and review the destination first. This action does not create a new database or grant additional permissions.

Try typing `FROM reports.` in a PostgreSQL query or `FROM sales.` in a MySQL query. Choose **Load tables and views** for an unopened branch. This retrieves metadata only when selected. It preserves your active query and transaction. Choose a suggested name to insert it with dialect-specific quoting.

## Finding a table, view or column

Use **Database → Search database objects** (Ctrl+Shift+O or ⌘+Shift+O) to search visible databases, including collapsed branches. For a narrower search, right-click a database or schema and choose **Search this database…** or **Search this schema…**. From the editor, **Current schema** follows the active SQL tab. Searching leaves the tab and its transaction in place.

In Sail Demo, choose **Column**, enter `customer_id` and set **Table or view** to `orders`. **Exact match** applies to both names. To find a stored value, use data search.

The current database comes first if visible. Within each database, whole names rank above prefixes, then other matches. Use Page Down and Page Up to browse 100 results at a time. Press an arrow key to select a result and Enter to inspect its definition. Results can change between pages if permissions or objects change. Expand any errors to see which databases could not be searched. You can stop and immediately start another search.

The tree shows 100 databases per page, keeping the entry and active databases visible when they fall on a later page. Hidden databases remain hidden. With a table focused in the tree, use F5 to refresh the branch, F12 to inspect columns or Alt+F7 to find references.

Right-click a table and choose **Find table usages** (Alt+F7 or Option+F7). Review bound scripts, open SQL tabs and foreign keys in the current schema before editing the table. Selecting a reference navigates to it without executing SQL. Only the first 300 SQL references are shown. Long scripts above 100,000 characters, dynamic SQL and stored code may be missed.

View results show one shortest path to each dependent. Filter for indirect references or search by an intermediate view name, then open its DDL. PostgreSQL checks views and materialized views across visible schemas in the current database. MySQL with `VIEW_TABLE_USAGE` checks the current database. SQLite, DuckDB, MariaDB and older MySQL servers use accessible view definitions within the current scope. Checks skip active transactions. Results stop at eight layers, 300 dependents or 4,096 catalog edges per layer. SQL analysis reads up to 300 definitions of 65,536 characters each, with a combined budget of 524,288 characters. Review hidden schemas, other databases, dynamic SQL and external callers separately.

If a broken view shows **Columns unavailable**, choose **View DDL**. Repair the dependency or check permissions and press F5. For an unpopulated PostgreSQL materialized view, **Generate refresh SQL** opens a qualified command in the editor. Check the target, privileges and workload before running it.

If a session temporary table shadows a stored MySQL table, DBSail blocks table operations on that name. Resolve the temporary table first or finish your transaction and reconnect. A database prefix alone cannot bypass a MySQL temporary table in the same database. SQLite and DuckDB tools qualify stored tables with their schema and, for DuckDB, catalog.

## Navigate a wide table

Click a cell and press **Ctrl+G** (**⌘+G** on Mac), or select **Columns**. Search by name, type, comment or original column number such as `#320`. Use the arrow keys and press Enter to reveal the column in the current row. Use **Show matches only** and **Apply** to narrow the view.

Right-click a column header and choose **Pin to left** to keep one identifier visible. **Reset column layout** restores all columns, their original order and their default widths. The layout stays with the open table tab.

Press **F12** to inspect a column definition. Select the table icon beside a field to return to the same row on the same page. A query result can link to a definition when the driver supplies the source and DBSail can resolve it. Duplicate result names have numbered labels in local filters.

You can also right-click a field in the tree or the field preview to go to its definition or data. The tree expands 180 columns at a time. Search the navigation pane to find a field beyond the first batch.

Tab-separated row copies and pastes follow the visible column order. Full-row JSON, INSERT and exports may include hidden fields. Review the fields before sharing data.

## Select cells, inspect records and sort

- Drag across cells, Shift-click the opposite corner or press Shift with the arrow keys. Right-click a header to select that column on the current page. Row numbers still select complete records. Escape clears the selection.
- Click the Σ summary below the grid to see counts, sum, average, minimum and maximum. Choose **Entire selection** or a single column. Click a statistic to copy it or press Ctrl+Shift+C for the displayed summary. Numeric columns and numeric values contribute to totals. Invalid numbers suppress those totals. Distinct counts are omitted for binary values and for over 100,000 distinct values.
- Copy a rectangle with Ctrl+C, right-click for headers or JSON, or choose **Export selection**. Only visible fields inside the rectangle are included. Pasting over a rectangle requires matching height and width. Review the preview before staging. NULL and DEFAULT in copied tab-separated text are literal words.
- Press Shift+Enter for the value editor. Switch between **Value**, **Record** and **Aggregates**. Search the record by name, type or value. Copy the raw value or read formatted JSON. Ctrl+F searches the displayed value literally, with case sensitivity. Use Enter and Shift+Enter to cycle through matches. In Record view the same shortcut focuses the column and value search. Use the pencil to edit multiline values in writable table cells and stage with Ctrl+Enter. Review SQL before applying. Shift+Esc closes the panel.
- Click a header, then Shift-click others for additional sort keys. Shift-click again to reverse a key, then remove it. Use **Sort by multiple columns** to change priority or clear keys. Tables sort on the server with remaining primary key columns as tie breakers. Query results sort locally across loaded rows without running more SQL. For untyped expressions with mixed values, numbers precede text in ascending order. Use Command in place of Ctrl on macOS.

## Find, filter, compare and clone

Open **Grid Tools** next to the search field, or right-click a cell. Use ⌘ in place of Ctrl on a Mac.

- **Ctrl+F** finds cells on the current page in display order, including staged edits. Start with a rectangle or selected row numbers to narrow the scope. Enter or F3 advances, Shift reverses direction, and Esc returns to the grid. Text, NULL, blank strings and unassigned DEFAULT values are distinct. If the value inspector is open, use **Grid Tools → Find on Page**.
- Hover over a column header and click the funnel. Check several values, then apply. Within a column, any checked value matches. Across columns, all filters apply. Filters operate only on this page and clear on paging, refresh or sort. **Export page** includes matching rows with all columns, including hidden ones. Export a rectangle to limit the fields. Pending edits hidden by a filter are included in the commit review.
- **Ctrl+Shift+D** compares two cells. Pick a row and column on each side, display whitespace or indent JSON. The arrows navigate differences. Copying returns the original value.
- Select row numbers and choose **Transpose View** to show records side by side. Click a record number to change the baseline. Use **Differences only** to hide equal fields. Double-click to return to the original cell. This view is read-only. Binary previews are excluded from comparisons.
- **Ctrl+D** opens **Clone Rows** in a writable table. Review each source row, including hidden columns, edits, manual keys and unique indexes. Auto-increment, computed and binary fields use database defaults. A required binary field without a default prevents cloning. The whole batch is staged as inserts and can be undone with Ctrl+Z. Only a confirmed commit writes the changes.

## Review pending changes

1. Select **Apply** to preview the target, statements and changed fields. Search by key, field or value. Revert individual fields or a whole row. Show all changes before copying the full script or applying the batch.
2. Choose **Check database** for one row or **Check 2 rows** for a batch of two. Checks use original keys and skip inserts. In a manual transaction you see the values available to that transaction.
3. Use **Unresolved** to move between conflicts. For each column edited on both sides, choose **Use database** or **Keep pending**. **Merge locally** updates the pending changes and replaces that row’s old undo history. Unrelated database changes are preserved.
4. Confirm the revised SQL. DBSail checks comparable original values again when writing. If a record changed or disappeared, the batch rolls back and you can review the affected row. Binary previews cannot establish full binary equality. Writes in a manual transaction still require a commit.
5. Use **Export pending changes** to save a JSON copy of the original rows and pending values. After a schema change, cancel the discard prompt and choose **Export a copy** before reloading. Keep this file private. It is for manual recovery and contains only previews for binary cells.

## Work faster with SQL

- Choose **Edit → Personal SQL templates** to turn selected SQL into a private template. Give it a shortcut, select an engine or all SQL engines and save. Type the shortcut and press Control+Space. Tab moves between `${name}` placeholders. Editing a name updates every linked occurrence. Inserting SQL never runs it.
- Use **Result tools → Pin current result** before running a second query. Choose **Compare with pinned result** and select one or more unique, non-null key columns. Row-number matching follows the original query order. Only columns with matching names are compared. Duplicate names match by occurrence. Binary columns are skipped. Four results can be held in memory per window.
- Open **Group and summarize** in Result tools, select grouping columns and a measure, and double-click a group to see its original rows. The tools work on the full set of rows already fetched, independently of grid search and pagination. For complete totals on a truncated query, use SQL aggregation.
- In **Query history**, filter by connection, date, status and minimum duration. Search also matches error messages. Removing filtered entries leaves your database and saved scripts unchanged.

## Connect

Choose **New connection → Fill from URL** to populate the form locally. DBSail supports single-host MySQL, MariaDB, PostgreSQL, MongoDB, Redis and Bolt URLs. JDBC URLs are supported for MySQL, MariaDB and PostgreSQL. Inspect the server, account, database and TLS settings before testing. This action replaces the server and authentication settings, clears the remember-password option and makes no network request. Avoid sharing URLs with embedded passwords.

```text
postgresql://reader@db.example.com:5432/orders?sslmode=verify-full
jdbc:mysql://db.example.com:3306/orders?user=reader&sslMode=VERIFY_IDENTITY
```

Select **Firebird** for a Firebird 4 or 5 server. Enter the host, port (default 3050), credentials and a server-side database alias or file path. DBSail requires native WireCrypt. Use the SQL editor for ordinary statements and previews of query plans. BLOB and array fields are read-only in the data grid. Firebird commits a new table before loading data in a separate transaction. If loading fails or is canceled, inspect the table before retrying.

Select **Prometheus** for the read-only metrics explorer. Enter the host and port (default 9090) and an optional proxy prefix such as `/prometheus`. Omit `/api/v1`. Use a username and password for Basic authentication, or leave the username blank for a bearer token. Use HTTPS for credentials over the network.

## Explore metrics

Start with `up` to check scrape targets, or run `sum by (job) (up)` to group them by job. Choose a metric to build label filters. Select **Instant** or a time range from five minutes to 30 days. The clock button sets a fixed end time. Auto refresh is off by default and pauses when the tab is hidden.

Hover over a chart or use the arrow keys to inspect samples. Select a legend entry to focus on a single series. Auto refresh keeps the same series selected by its labels, even if the result order changes. Open **Table** for exact value strings, native histogram JSON and UTC timestamps. Export applies to the returned data. A response is limited to 100 series and 25,000 samples. The chart plots up to 12 numeric series at a time.

## Working with production data

Set the connection environment to **Production**. Keep read-only on for browsing and use a database account with limited permissions. For intentional writes, check the server or file, then type the destination shown in the dialog. This can be a database, a name such as `orders / public` or `PROD` for names that cannot fit in the field. The same check applies when committing a manual transaction. You can still roll back without typing a name. Check qualified names and routines in your SQL separately. The dialog shows the session target and SQL detection covers common patterns only.

Choose **File → New temporary query** before typing sensitive SQL. A temporary tab skips automatic drafts, query history and the list of recently closed tabs. You cannot reopen it. DBSail also recognizes some common password statements and connection strings. Explicitly saved scripts, exports, earlier history and database logs are outside this feature.

If a workspace file cannot be loaded, back it up and restore a known good copy or correct its permissions. Select **Retry**. On desktop, **Open data folder** opens the application data directory. To report a problem, choose **About DBSail → Copy environment info** and include steps to reproduce. Avoid sharing your workspace, credentials or query results.

## Platforms

Download the installer and its matching `.sha256` file from the same release. Keep both in one folder. On Windows, compare the hash from `Get-FileHash -Algorithm SHA256 .\DBSail-0.8.0-windows-x64-setup.exe` with the first field in the checksum file, ignoring case. On macOS, run the [command for your chip](macOS.md) and look for `OK`. If verification fails, stop before installing.

Save your work, finish transactions and exit DBSail before upgrading. For a signed Windows release, verify the publisher in the file’s Digital Signatures tab. Local test packages are unsigned. To install a package built on 64-bit Windows, double-click `DBSail-0.8.0-windows-x64-setup.exe` and choose your language, folder and desktop shortcut. Updates reuse the registered folder. For the first upgrade from a 0.6.0 portable build, choose the folder containing `DBSail.exe` and `resources`. Removing DBSail in Windows Settings preserves the default workspace.

For macOS 13 or newer, choose the `arm64.pkg` installer for Apple silicon or `x64.pkg` for Intel. The target is `/Applications/DBSail.app`. These builds lack publisher certificates and Apple notarization. See [macOS.md](macOS.md) for verification and local build instructions.

For the standalone Web package, start `node web.cjs` inside `DBSail-Web` with Node.js 24.15 or a compatible newer version. To use DuckDB on platforms other than Windows x64, first run `npm ci --include=optional --ignore-scripts` in the extracted Web directory. Use the link printed in your terminal. Do not share the access key.
