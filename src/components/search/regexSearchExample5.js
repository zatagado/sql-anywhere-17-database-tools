// Regex search example 5.
//
// Runs the whole search and returns results bit by bit as each part finishes. SQL Anywhere does all
// regex matching; JavaScript only sends queries and groups the rows it gets back.
//
// Run from the extension root: npm run example:regex-search-5
//
// What happens, in order:
//   1. Take connections from a pool and set a server-side timeout on each.
//   2. Ask SQL Anywhere for the names where each chunk starts. Chunks follow the display order
//      (owner, then name), so results arrive roughly from the top of the list down.
//   3. Each connection takes the next chunk and runs one query that returns, for every matching
//      object in the chunk, its matching lines and the position of every match. Each chunk's
//      results are reported as soon as that chunk finishes.
//   4. Reset the timeout on each connection, then return it to the pool.

// node-odbc runs each query on Node's libuv thread pool, which has 4 threads by default. With 4
// connections busy, the script stalled until this was raised. It must be set before any I/O.
// The extension host has the same limit, so the extension needs to account for it too.
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE ?? '16';

const odbc = require('odbc');

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

const DSN = 'SAMMDev';
// The user's regex, in SQL Anywhere syntax.
const PATTERN = 'INSERT\\s+INTO\\s+(?:LCP|SAMM)\\w*';
// Object types the user chose to search: any of 'Procedure', 'View', 'Table'.
const TYPES = ['Procedure', 'View', 'Table'];

const CONNECTIONS = 4;
const CHUNKS = 16;
const REQUEST_TIMEOUT_SECONDS = 30;

// ---------------------------------------------------------------------------------------------
// Regex forms sent to SQL Anywhere
// ---------------------------------------------------------------------------------------------

// REGEXP must match the whole text, so `'xay' REGEXP 'a'` is false. Wrapping the pattern in
// `.*(?: ... ).*` turns it into "occurs anywhere". `.` matches line breaks in SQL Anywhere.
const ANYWHERE = `.*(?:${PATTERN}).*`;
// Matches any text with two non-overlapping matches. Lines that don't match this have exactly one
// match, so they skip the slower work of listing every match.
const TWICE_ANYWHERE = `.*(?:${PATTERN}).*(?:${PATTERN}).*`;
// REGEXP_SUBSTR with this returns everything from the start of a match to the end of the line.
// Line length minus that length gives the column where the match starts.
const FROM_MATCH_TO_END = `(?:${PATTERN}).*`;

// ---------------------------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------------------------

// Object text for each type. Procedures and views use their stored source; tables use a summary
// of their columns. Only the chosen types are included in the queries.
const SOURCE_SELECTS = {
    Procedure: `SELECT SYSPROCEDURE.object_id,
       'Procedure',
       SYSUSER.user_name,
       SYSPROCEDURE.proc_name,
       ISNULL( SYSPROCEDURE.source, SYSPROCEDURE.proc_defn )
  FROM SYS.SYSPROCEDURE
  JOIN SYS.SYSUSER
       ON SYSUSER.user_id = SYSPROCEDURE.creator
 WHERE SYSUSER.user_name NOT IN ('SYS', 'dbo')`,
    View: `SELECT SYSTABLE.object_id,
       'View',
       SYSUSER.user_name,
       SYSTABLE.table_name,
       ISNULL( SYSTABLE.source, SYSTABLE.view_def )
  FROM SYS.SYSTABLE
  JOIN SYS.SYSUSER
       ON SYSUSER.user_id = SYSTABLE.creator
 WHERE SYSTABLE.table_type = 'VIEW'
   AND SYSUSER.user_name NOT IN ('SYS', 'dbo')`,
    Table: `SELECT SYSTABLE.object_id,
       'Table',
       SYSUSER.user_name,
       SYSTABLE.table_name,
       STRING(
         'TABLE ',
         SYSUSER.user_name,
         '.',
         SYSTABLE.table_name,
         CHAR( 10 ),
         ( SELECT LIST( STRING( SYSTABCOL.column_name, ' ', SYSTABCOL.base_type_str ), CHAR( 10 ) ORDER BY SYSTABCOL.column_id ) FROM SYS.SYSTABCOL WHERE SYSTABCOL.table_id = SYSTABLE.table_id )
       )
  FROM SYS.SYSTABLE
  JOIN SYS.SYSUSER
       ON SYSUSER.user_id = SYSTABLE.creator
 WHERE SYSTABLE.table_type = 'BASE'
   AND SYSUSER.user_name NOT IN ('SYS', 'dbo')`
};
const SOURCES_CTE = `WITH Sources (ObjectId, ObjectType, OwnerName, ObjectName, Definition) AS (
${TYPES.map(type => SOURCE_SELECTS[type]).join('\n UNION ALL\n')}
)`;

// Step 1. The ODBC query timeout does not stop SQL Anywhere in the middle of a regex; this does.
const SET_TIMEOUT = `SET TEMPORARY OPTION request_timeout = ${REQUEST_TIMEOUT_SECONDS}`;
// Step 4. A temporary option stays on the connection after it goes back to the pool, so it must be
// removed. Setting it to nothing removes it and restores the default (0, no timeout).
const RESET_TIMEOUT = 'SET TEMPORARY OPTION request_timeout =';

// Step 2. Ranks all chosen objects by owner and name, and returns the owner and name at the start
// of each chunk. Chunks hold about the same number of objects. Sorting happens in SQL Anywhere so
// it uses the database collation, the same one the chunk queries compare with. This query never
// reads Definition, so SQL Anywhere does not build the object text.
// Parameters: chunk count, chunk count.
const BOUNDARIES_QUERY = `${SOURCES_CTE}, Ranked (OwnerName, ObjectName, DisplayRank, Total) AS (
SELECT OwnerName,
       ObjectName,
       ROW_NUMBER() OVER ( ORDER BY OwnerName, ObjectName ),
       COUNT( * ) OVER ()
  FROM Sources
)
SELECT OwnerName,
       ObjectName
  FROM Ranked
 WHERE DisplayRank = 1
    OR FLOOR((DisplayRank - 1) * ? / CAST(Total AS DOUBLE))
       <> FLOOR((DisplayRank - 2) * ? / CAST(Total AS DOUBLE))
 ORDER BY DisplayRank`;

// Step 3. Everything for one chunk in one query: the chunk covers this chunk's start name
// (inclusive) to the next chunk's start name (exclusive); the last chunk has no end.
//
// Returns one row per matching line, in display order:
//   ObjectId, ObjectType, OwnerName, ObjectName, LineNumber, LinePreview, Positions.
// Positions is a list like "5:16,40:16" with the column and length of each place the pattern
// matches. These can overlap; nonOverlapping() below keeps the ones a normal search would show.
//
// How it works:
//   - Matches: the objects in the chunk whose whole text matches (REGEXP on the full definition).
//   - For each, sa_split_list splits the text on line feeds, carriage returns are removed, and only
//     lines that match are kept.
//   - OUTER APPLY keeps objects that match only across line breaks, as one row with no line.
//
// Things to know:
//   - REGEXP_SUBSTR(line, p, 1, k) returns the k-th match. Each search restarts one character
//     after the previous match started, which is why matches can overlap.
//   - REGEXP_SUBSTR is too slow to use on whole definitions (about 250 ms per 25 KB procedure),
//     but fast on single lines. That is why positions are found per line.
//   - Text is cast to VARCHAR. Fetching LONG VARCHAR through node-odbc was very slow.
//   - Each line is matched on its own, so ^ and $ mean start and end of line here.
function chunkQuery(isLastChunk) {
    return `${SOURCES_CTE}
SELECT Matches.ObjectId,
       Matches.ObjectType,
       Matches.OwnerName,
       Matches.ObjectName,
       MatchedLines.LineNumber,
       CAST(LEFT(MatchedLines.Line, 400) AS VARCHAR(400)) AS LinePreview,
       CASE
           WHEN MatchedLines.Line IS NULL THEN NULL
           -- Line may have several matches: list every match position, up to 100.
           WHEN MatchedLines.Line REGEXP ? THEN
               (SELECT CAST(LIST(Occurrences.Position, ',' ORDER BY Occurrences.Number) AS VARCHAR(4000))
                  FROM (SELECT Occurrence.row_num AS Number,
                               STRING(LENGTH(MatchedLines.Line)
                                      - LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?, 1, Occurrence.row_num)) + 1,
                                      ':', LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?, 1, Occurrence.row_num))) AS Position
                          FROM sa_rowgenerator(1, 100) AS Occurrence
                         WHERE REGEXP_SUBSTR(MatchedLines.Line, ?, 1, Occurrence.row_num) IS NOT NULL) AS Occurrences)
           -- Line has one match: just its position.
           ELSE CAST(STRING(LENGTH(MatchedLines.Line) - LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?)) + 1,
                            ':', LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?))) AS VARCHAR(4000))
       END AS Positions
  FROM (SELECT Sources.ObjectId,
               Sources.ObjectType,
               Sources.OwnerName,
               Sources.ObjectName,
               Sources.Definition
          FROM Sources
         WHERE (Sources.OwnerName > ? OR (Sources.OwnerName = ? AND Sources.ObjectName >= ?))
           ${isLastChunk ? '' : 'AND (Sources.OwnerName < ? OR (Sources.OwnerName = ? AND Sources.ObjectName < ?))'}
           AND Sources.Definition REGEXP ?) AS Matches
 OUTER APPLY (SELECT SplitLine.line_num AS LineNumber,
                     REPLACE(SplitLine.row_value, CHAR(13), '') AS Line
                FROM sa_split_list(Matches.Definition, CHAR(10)) AS SplitLine
               WHERE REPLACE(SplitLine.row_value, CHAR(13), '') REGEXP ?) AS MatchedLines
 ORDER BY Matches.OwnerName, Matches.ObjectName, Matches.ObjectType, Matches.ObjectId, MatchedLines.LineNumber`;
}

function chunkParams(boundaries, chunk) {
    const [startOwner, startName] = boundaries[chunk];
    const next = boundaries[chunk + 1];
    const endParams = next === undefined ? [] : [next[0], next[0], next[1]];
    return [
        TWICE_ANYWHERE,                               // can the line have several matches?
        FROM_MATCH_TO_END, PATTERN, PATTERN,          // several: start, length, does match k exist
        FROM_MATCH_TO_END, PATTERN,                   // one: start, length
        startOwner, startOwner, startName,            // chunk start
        ...endParams,                                 // chunk end, unless last chunk
        ANYWHERE,                                     // which objects match
        ANYWHERE                                      // which lines match
    ];
}

// Picks the matches a normal left-to-right search would show from the overlapping list: take a
// match, skip any that start before it ends, repeat. Only integer arithmetic; no regex.
function nonOverlapping(positions) {
    const matches = [];
    let nextStart = 1;
    for (const position of positions.split(',')) {
        const [column, length] = position.split(':').map(Number);
        if (column >= nextStart) {
            matches.push({ column, length });
            nextStart = column + Math.max(length, 1);
        }
    }
    return matches;
}

// Turns one chunk's rows (one per matching line) into one result per object.
function toObjects(rows) {
    const objects = [];
    for (const [objectId, objectType, ownerName, objectName, lineNumber, preview, positions] of rows) {
        let object = objects[objects.length - 1];
        if (object === undefined || object.objectId !== String(objectId)) {
            // ObjectId arrives as a BigInt; keep it as a string.
            object = { objectId: String(objectId), objectType, ownerName, objectName, lines: [] };
            objects.push(object);
        }
        if (lineNumber !== null) {
            object.lines.push({ lineNumber, preview, matches: nonOverlapping(positions) });
        }
        // lineNumber null: the object matches only across line breaks, so it has no lines.
    }
    return objects;
}

// ---------------------------------------------------------------------------------------------
// The search
// ---------------------------------------------------------------------------------------------

/**
 * Runs the search. onResults(chunk, objects) is called once per chunk, as soon as it finishes.
 * Chunks finish in any order; `chunk` is its position in display order, so the caller can place
 * the results correctly.
 */
async function search(pool, onResults) {
    // Step 1. Take connections and set the timeout. `timeoutSet` records which connections were
    // changed, so step 4 undoes exactly that, even if the search fails partway.
    const connections = await Promise.all(Array.from({ length: CONNECTIONS }, () => pool.connect()));
    const timeoutSet = connections.map(() => false);

    try {
        await Promise.all(connections.map(async (connection, i) => {
            await connection.query(SET_TIMEOUT);
            timeoutSet[i] = true;
        }));

        // Step 2. Chunk boundaries, in display order.
        const boundaries = await connections[0].query(BOUNDARIES_QUERY, [CHUNKS, CHUNKS]);

        // Step 3. Each connection takes the next chunk until there are none left.
        let nextChunk = 0;
        await Promise.all(connections.map(async connection => {
            while (nextChunk < boundaries.length) {
                const chunk = nextChunk++;
                const isLastChunk = chunk === boundaries.length - 1;
                const rows = await connection.query(chunkQuery(isLastChunk), chunkParams(boundaries, chunk));
                onResults(chunk, toObjects(rows));
            }
        }));
    } finally {
        // Step 4. Reset the timeout on every connection, then return it to the pool.
        await Promise.all(connections.map(async (connection, i) => {
            if (timeoutSet[i]) {
                await connection.query(RESET_TIMEOUT).catch(error => console.log(`reset timeout failed: ${message(error)}`));
            }
            await connection.close();
        }));
    }
}

const message = error => error.odbcErrors?.[0]?.message ?? error.message;

// Prints one chunk's results: each object with up to 3 of its matching lines.
function printResults(chunk, objects) {
    console.log(`chunk ${chunk + 1}: ${objects.length} matching objects`);
    for (const object of objects) {
        const occurrences = object.lines.reduce((sum, line) => sum + line.matches.length, 0);
        console.log(`  ${object.objectType} ${object.ownerName}.${object.objectName} (${occurrences} matches)`);
        if (object.lines.length === 0) {
            console.log('    (matches only across line breaks)');
        }
        for (const line of object.lines.slice(0, 3)) {
            const matches = line.matches.map(m => `col ${m.column} len ${m.length}`).join(', ');
            console.log(`    ${String(line.lineNumber).padStart(5)}  [${matches}]  ${line.preview.trim().slice(0, 90)}`);
        }
        if (object.lines.length > 3) {
            console.log(`    ... ${object.lines.length - 3} more lines`);
        }
    }
}

// For this example only, not the extension: takes connections from the pool again and shows that
// step 4 removed the timeout.
async function checkPoolIsClean(pool) {
    const connections = await Promise.all(Array.from({ length: CONNECTIONS }, () => pool.connect()));
    for (const connection of connections) {
        const [[number, timeout]] = await connection.query(
            "SELECT CONNECTION_PROPERTY('Number'), CONNECTION_PROPERTY('request_timeout')");
        console.log(`pooled connection ${number}: request_timeout ${timeout}`);
        await connection.close();
    }
}

async function main() {
    console.log(`Searching ${DSN} (${TYPES.join(', ')}) for /${PATTERN}/.`);
    // The extension already has a pool per data source; this stands in for it.
    const pool = await odbc.pool({ connectionString: `DSN=${DSN}`, fetchArray: true, initialSize: CONNECTIONS });
    try {
        let total = 0;
        await search(pool, (chunk, objects) => {
            total += objects.length;
            printResults(chunk, objects);
        });
        console.log(`done: ${total} matching objects.`);
        await checkPoolIsClean(pool);
    } finally {
        await pool.close();
    }
}

main().catch(error => {
    process.stderr.write(`Regex search example 5 failed: ${message(error)}\n`);
    process.exitCode = 1;
});

// ---------------------------------------------------------------------------------------------
// Business logic for the extension
// ---------------------------------------------------------------------------------------------
//
// What a regex search must do, in order. Steps marked (example) are shown above; the rest are
// needed in the extension but not covered by this script.
//
// Input
//   1. Take the user's regex, the data source, and the object types to search (procedures, views,
//      tables). The regex is SQL Anywhere syntax and is sent to the server unchanged; JavaScript
//      never runs it.
//   2. Reject an empty regex. Let SQL Anywhere report invalid syntax: the first query fails with
//      SQLSTATE 2201B "Invalid regular expression", and that message is shown to the user.
//      Patterns that can match empty text (like `a*`) match every object and need a decision:
//      reject them, or allow them and accept a full-database result.
//
// Connections (example)
//   3. Take a few connections from the data source's pool. More than 4 also needs a larger
//      libuv thread pool (see UV_THREADPOOL_SIZE at the top), which affects the whole extension
//      host, so keep the count small.
//   4. On each connection, set `request_timeout`. This is the only way to stop a slow regex on the
//      server; the ODBC query timeout does not.
//   5. When the search ends for any reason (finished, failed, cancelled), reset `request_timeout`
//      on every connection that had it set, then return the connection to the pool. Do this in a
//      `finally`. If it is skipped, later queries on that pooled connection keep the search's
//      timeout.
//
// Search (example)
//   6. Get the chunk boundaries: the owner and name where each chunk starts, in display order.
//   7. Each connection runs chunks until none are left. One chunk query returns each matching
//      object with its matching lines and every match position.
//   8. Report each chunk's results as soon as it finishes, with its chunk number, so the view can
//      insert them in display order. Chunks finish out of order.
//
// Results (example)
//   9. Per object: name, type, owner, and its matching lines. Per line: line number, a preview
//      (first 400 characters), and the column and length of each match, using the non-overlapping
//      matches from nonOverlapping().
//  10. Objects that match only across line breaks have no lines. Show them as matches without a
//      line location, not as "0 matches".
//  11. Lines with more than 100 match positions are cut off at 100 (sa_rowgenerator(1, 100)).
//      Decide whether to show that a line's count is incomplete.
//
// Not covered by this script
//  12. Cancel: stop taking new chunks and drop results from chunks still running. A running query
//      can only end by finishing or by its request_timeout. Step 5 still runs.
//  13. New search while one is running: cancel the old one first, so its late results can't
//      appear in the new search.
//  14. Timeouts and failures in one chunk: keep the other chunks' results and tell the user which
//      part of the search is incomplete, not just that it failed.
//  15. Opening a result: open the object at the reported line and column (the existing open-object
//      code), and highlight the match by its length.
//  16. Semantics to tell the user, since they differ from searching a file:
//        - REGEXP is case-sensitive, even in a case-insensitive database.
//        - Line results match each line on its own, so ^ and $ mean start and end of a line, and
//          lookbehind can't see the previous line.
//        - Not supported by SQL Anywhere 16: lazy quantifiers (*?), possessive quantifiers (*+),
//          backreferences (\1), inline flags like (?i), and named groups. \b is accepted but never
//          matches.
//        - Lookbehind is very slow on long objects (minutes over all procedures) and is likely to
//          hit the timeout.
//        - Tables are searched by a summary of their columns, not by their DDL.
//  17. Retest on SQL Anywhere 17. SAMMDev, where all of this was tested, is SQL Anywhere 16.
