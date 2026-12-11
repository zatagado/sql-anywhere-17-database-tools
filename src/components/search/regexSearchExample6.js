// Regex search example 6.
//
// Line-based regex search, like VS Code's own search: the pattern is matched against each line on
// its own, never against a whole object, so a match cannot span a line break. SQL Anywhere does all
// regex matching; JavaScript only sends queries and groups the rows it gets back.
//
// Run from the extension root: npm run example:regex-search-6
//
// Two phases, so results come back quickly and the slow part only runs where it is needed:
//   Phase 1. For each chunk of objects, return every matching line with its first match (column
//            and length) and a flag saying whether the line may have more matches. Most lines have
//            one match, so this is already the complete result for them.
//   Phase 2. For lines flagged in phase 1 only, return the position of every match.
//
// What happens, in order:
//   1. Take connections from a pool and set a server-side timeout on each.
//   2. Ask SQL Anywhere for the names where each chunk starts. Chunks follow the display order
//      (owner, then name), so results arrive roughly from the top of the list down.
//   3. Phase 1: each connection takes the next chunk until none are left, and reports each chunk's
//      results as soon as it finishes.
//   4. Phase 2: each connection takes the next batch of objects that have flagged lines, and
//      reports the extra matches as soon as each batch finishes.
//   5. Reset the timeout on each connection, then return it to the pool.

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
// Objects per phase 2 query.
const PHASE_2_BATCH_SIZE = 20;
const REQUEST_TIMEOUT_SECONDS = 30;

// ---------------------------------------------------------------------------------------------
// Regex forms sent to SQL Anywhere
// ---------------------------------------------------------------------------------------------

// REGEXP must match the whole text, so `'xay' REGEXP 'a'` is false. Wrapping the pattern in
// `.*(?: ... ).*` turns it into "occurs anywhere in the line".
const anywhere = pattern => `.*(?:${pattern}).*`;
// Matches any line with two non-overlapping matches. Lines that don't match this have exactly one
// match, so phase 1 already has everything for them.
const twiceAnywhere = pattern => `.*(?:${pattern}).*(?:${pattern}).*`;
// REGEXP_SUBSTR with this returns everything from the start of a match to the end of the line.
// Line length minus that length gives the column where the match starts.
const fromMatchToEnd = pattern => `(?:${pattern}).*`;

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
const sourcesCte = types => `WITH Sources (ObjectId, ObjectType, OwnerName, ObjectName, Definition) AS (
${types.map(type => SOURCE_SELECTS[type]).join('\n UNION ALL\n')}
)`;

// Every query that reads lines uses this: split the object text on line feeds, remove carriage
// returns, and keep the lines that match. One parameter: which lines to keep (a regex).
const MATCHING_LINES = `(SELECT SplitLine.line_num AS LineNumber,
               REPLACE(SplitLine.row_value, CHAR(13), '') AS Line
          FROM sa_split_list(Sources.Definition, CHAR(10)) AS SplitLine
         WHERE REPLACE(SplitLine.row_value, CHAR(13), '') REGEXP ?) AS MatchedLines`;

// Step 1. The ODBC query timeout does not stop SQL Anywhere in the middle of a regex; this does.
const SET_TIMEOUT = `SET TEMPORARY OPTION request_timeout = ${REQUEST_TIMEOUT_SECONDS}`;
// Step 5. A temporary option stays on the connection after it goes back to the pool, so it must be
// removed. Setting it to nothing removes it and restores the default (0, no timeout).
const RESET_TIMEOUT = 'SET TEMPORARY OPTION request_timeout =';

// Step 2. Ranks all chosen objects by owner and name, and returns the owner and name at the start
// of each chunk. Chunks hold about the same number of objects. Sorting happens in SQL Anywhere so
// it uses the database collation, the same one the chunk queries compare with. This query never
// reads Definition, so SQL Anywhere does not build the object text.
// Parameters: chunk count, chunk count.
const boundariesQuery = types => `${sourcesCte(types)}, Ranked (OwnerName, ObjectName, DisplayRank, Total) AS (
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

// Step 3, phase 1. Matching lines for one chunk: this chunk's start name (inclusive) to the next
// chunk's start name (exclusive); the last chunk has no end.
//
// Returns one row per matching line, in display order:
//   ObjectId, ObjectType, OwnerName, ObjectName, LineNumber, LinePreview,
//   FirstColumn, FirstLength (the first match), MayHaveMore (1 if phase 2 is needed).
//
// Things to know:
//   - There is no REGEXP on the whole object. That was the slow part for patterns like
//     lookbehind, and it is what allowed matches across line breaks.
//   - REGEXP_SUBSTR is fast on single lines but too slow on whole objects.
//   - Text is cast to VARCHAR. Fetching LONG VARCHAR through node-odbc was very slow.
//   - ^ and $ mean start and end of the line.
function phase1Query(types, isLastChunk) {
    return `${sourcesCte(types)}
SELECT Sources.ObjectId,
       Sources.ObjectType,
       Sources.OwnerName,
       Sources.ObjectName,
       MatchedLines.LineNumber,
       CAST(LEFT(MatchedLines.Line, 400) AS VARCHAR(400)) AS LinePreview,
       LENGTH(MatchedLines.Line) - LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?)) + 1 AS FirstColumn,
       LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?)) AS FirstLength,
       IF MatchedLines.Line REGEXP ? THEN 1 ELSE 0 ENDIF AS MayHaveMore
  FROM Sources
 CROSS APPLY ${MATCHING_LINES}
 WHERE (Sources.OwnerName > ? OR (Sources.OwnerName = ? AND Sources.ObjectName >= ?))
   ${isLastChunk ? '' : 'AND (Sources.OwnerName < ? OR (Sources.OwnerName = ? AND Sources.ObjectName < ?))'}
 ORDER BY Sources.OwnerName, Sources.ObjectName, Sources.ObjectType, MatchedLines.LineNumber`;
}

function phase1Params(pattern, boundaries, chunk) {
    const [startOwner, startName] = boundaries[chunk];
    const next = boundaries[chunk + 1];
    const endParams = next === undefined ? [] : [next[0], next[0], next[1]];
    return [
        fromMatchToEnd(pattern),                      // first match: column
        pattern,                                      // first match: length
        twiceAnywhere(pattern),                       // may the line have more matches?
        anywhere(pattern),                            // which lines match
        startOwner, startOwner, startName,            // chunk start
        ...endParams                                  // chunk end, unless last chunk
    ];
}

// Step 4, phase 2. Every match position on the flagged lines of a batch of objects.
//
// Returns one row per flagged line: ObjectId, LineNumber, Positions.
// Positions is a list like "5:16,40:16" with the column and length of each place the pattern
// matches. REGEXP_SUBSTR(line, p, 1, k) returns the k-th match, and each search restarts one
// character after the previous match started, so these can overlap; nonOverlapping() keeps the
// ones a normal search would show. At most 100 positions are listed per line.
function phase2Query(types, objectCount) {
    const markers = Array.from({ length: objectCount }, () => '?').join(', ');
    return `${sourcesCte(types)}
SELECT Sources.ObjectId,
       MatchedLines.LineNumber,
       (SELECT CAST(LIST(Occurrences.Position, ',' ORDER BY Occurrences.Number) AS VARCHAR(4000))
          FROM (SELECT Occurrence.row_num AS Number,
                       STRING(LENGTH(MatchedLines.Line)
                              - LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?, 1, Occurrence.row_num)) + 1,
                              ':', LENGTH(REGEXP_SUBSTR(MatchedLines.Line, ?, 1, Occurrence.row_num))) AS Position
                  FROM sa_rowgenerator(1, 100) AS Occurrence
                 WHERE REGEXP_SUBSTR(MatchedLines.Line, ?, 1, Occurrence.row_num) IS NOT NULL) AS Occurrences) AS Positions
  FROM Sources
 CROSS APPLY ${MATCHING_LINES}
 WHERE Sources.ObjectId IN (${markers})`;
}

function phase2Params(pattern, objectIds) {
    return [
        fromMatchToEnd(pattern), pattern, pattern,    // start, length, does match k exist
        twiceAnywhere(pattern),                       // only the lines flagged in phase 1
        ...objectIds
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

// Turns phase 1 rows (one per matching line) into one result per object. Each line starts with its
// first match; `mayHaveMore` lines get their full list in phase 2.
function toObjects(rows) {
    const objects = [];
    for (const [objectId, objectType, ownerName, objectName, lineNumber, preview, column, length, mayHaveMore] of rows) {
        let object = objects[objects.length - 1];
        if (object === undefined || object.objectId !== String(objectId)) {
            // ObjectId arrives as a BigInt; keep it as a string.
            object = { objectId: String(objectId), objectType, ownerName, objectName, lines: [] };
            objects.push(object);
        }
        object.lines.push({
            lineNumber,
            preview,
            matches: [{ column: Number(column), length: Number(length) }],
            mayHaveMore: mayHaveMore === 1
        });
    }
    return objects;
}

// ---------------------------------------------------------------------------------------------
// The search
// ---------------------------------------------------------------------------------------------

/**
 * Runs a line-based regex search.
 *   onLines(chunk, objects)  Called once per chunk in phase 1, as soon as it finishes. Chunks finish
 *                            in any order; `chunk` is the position in display order.
 *   onMatches(lines)         Called once per phase 2 batch: [{ objectId, lineNumber, matches }].
 *                            Replaces the matches of lines reported with mayHaveMore.
 */
async function search(pool, { pattern, types }, { onLines, onMatches }) {
    // Step 1. Take connections and set the timeout. `timeoutSet` records which connections were
    // changed, so step 5 undoes exactly that, even if the search fails partway.
    const connections = await Promise.all(Array.from({ length: CONNECTIONS }, () => pool.connect()));
    const timeoutSet = connections.map(() => false);

    try {
        await Promise.all(connections.map(async (connection, i) => {
            await connection.query(SET_TIMEOUT);
            timeoutSet[i] = true;
        }));

        // Step 2. Chunk boundaries, in display order.
        const boundaries = await connections[0].query(boundariesQuery(types), [CHUNKS, CHUNKS]);

        // Step 3. Phase 1. Objects with flagged lines are collected for phase 2.
        const needPhase2 = [];
        let nextChunk = 0;
        await Promise.all(connections.map(async connection => {
            while (nextChunk < boundaries.length) {
                const chunk = nextChunk++;
                const isLastChunk = chunk === boundaries.length - 1;
                const rows = await connection.query(phase1Query(types, isLastChunk), phase1Params(pattern, boundaries, chunk));
                const objects = toObjects(rows);
                for (const object of objects) {
                    if (object.lines.some(line => line.mayHaveMore)) {
                        needPhase2.push(object.objectId);
                    }
                }
                onLines(chunk, objects);
            }
        }));

        // Step 4. Phase 2, in batches of objects.
        const batches = [];
        for (let i = 0; i < needPhase2.length; i += PHASE_2_BATCH_SIZE) {
            batches.push(needPhase2.slice(i, i + PHASE_2_BATCH_SIZE));
        }
        let nextBatch = 0;
        await Promise.all(connections.map(async connection => {
            while (nextBatch < batches.length) {
                const ids = batches[nextBatch++];
                const rows = await connection.query(phase2Query(types, ids.length), phase2Params(pattern, ids));
                onMatches(rows.map(([objectId, lineNumber, positions]) => ({
                    objectId: String(objectId),
                    lineNumber,
                    matches: nonOverlapping(positions)
                })));
            }
        }));
    } finally {
        // Step 5. Reset the timeout on every connection, then return it to the pool.
        await Promise.all(connections.map(async (connection, i) => {
            if (timeoutSet[i]) {
                await connection.query(RESET_TIMEOUT).catch(error => console.log(`reset timeout failed: ${message(error)}`));
            }
            await connection.close();
        }));
    }
}

const message = error => error.odbcErrors?.[0]?.message ?? error.message;

// Prints one chunk's phase 1 results: each object with up to 3 of its matching lines.
function printLines(chunk, objects) {
    console.log(`chunk ${chunk + 1}: ${objects.length} matching objects`);
    for (const object of objects) {
        console.log(`  ${object.objectType} ${object.ownerName}.${object.objectName}`);
        for (const line of object.lines.slice(0, 3)) {
            const first = line.matches[0];
            const more = line.mayHaveMore ? ' (more in phase 2)' : '';
            console.log(`    ${String(line.lineNumber).padStart(5)}  [col ${first.column} len ${first.length}${more}]  ` +
                line.preview.trim().slice(0, 80));
        }
        if (object.lines.length > 3) {
            console.log(`    ... ${object.lines.length - 3} more lines`);
        }
    }
}

// Prints one phase 2 batch: the full match list for each flagged line.
function printMatches(lines) {
    console.log(`phase 2: ${lines.length} lines with several matches`);
    for (const line of lines.slice(0, 3)) {
        const matches = line.matches.map(m => `col ${m.column} len ${m.length}`).join(', ');
        console.log(`  object ${line.objectId} line ${line.lineNumber}: [${matches}]`);
    }
}

async function main() {
    console.log(`Searching ${DSN} (${TYPES.join(', ')}) for /${PATTERN}/, line by line.`);
    // The extension already has a pool per data source; this stands in for it.
    const pool = await odbc.pool({ connectionString: `DSN=${DSN}`, fetchArray: true, initialSize: CONNECTIONS });
    try {
        await search(pool, { pattern: PATTERN, types: TYPES }, { onLines: printLines, onMatches: printMatches });
    } finally {
        await pool.close();
    }
}

module.exports = { search };

if (require.main === module) {
    main().catch(error => {
        process.stderr.write(`Regex search example 6 failed: ${message(error)}\n`);
        process.exitCode = 1;
    });
}
