# DBSail

Open DBSail and select **EN** in the title bar or on the sign-in page. Open **Preferences** to switch languages, choose Light, Dark or System, adjust the editor and set result limits. Language changes leave SQL, identifiers and data intact.

Use **Sail Demo** to explore a local SQLite database. Double-click a table to browse. Use **File → New connection** to connect to your own database. Check the destination before writing and use a read-only account for production browsing.

Press Ctrl+Enter to run the selection or current statement. Ctrl+Shift+Enter runs the script. Ctrl+K searches the workspace. On macOS use Command instead of Ctrl for these actions.

Double-click a cell to edit a table with a primary key, then press Enter to stage the edit. Review the SQL before applying it. A manual transaction spans all tabs on that connection. Commit or roll back before disconnecting.

See [macOS.md](macOS.md) for the Mac development packages and [使用指南.md](使用指南.md) for the full Chinese guide.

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

## Platforms

Save your work, finish transactions and exit DBSail before upgrading. On 64-bit Windows, double-click `DBSail-0.7.0-windows-x64-setup.exe` and choose your language, folder and desktop shortcut. Updates reuse the registered folder. For the first upgrade from a 0.6.0 portable build, choose the folder containing `DBSail.exe` and `resources`. Removing DBSail in Windows Settings preserves the default workspace.

For macOS 13 or newer, choose the `arm64.pkg` installer for Apple silicon or `x64.pkg` for Intel. The target is `/Applications/DBSail.app`. These builds lack publisher certificates and Apple notarization. The Mac packages have only been verified statically. See [macOS.md](macOS.md) for verification and local build instructions.

For the standalone Web package, start `node web.cjs` inside `DBSail-Web` with Node.js 24.15 or a compatible newer version. To use DuckDB on platforms other than Windows x64, first run `npm ci --include=optional --ignore-scripts` in the extracted Web directory. Use the link printed in your terminal. Do not share the access key.
