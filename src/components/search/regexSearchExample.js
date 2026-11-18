// Run from the extension root: npm run example:regex-search
// Also used by the "Run Regex Search V2 Example" Command Palette command.
const odbc = require('odbc');
const { performance } = require('node:perf_hooks');

const example = {
    dsn: 'SAMMDev',
    // This example uses the verified, case-sensitive literal LCP in both regex engines.
    pattern: 'LCP',
    includeProcedures: 1,
    includeViews: 1,
    includeTables: 1,
    pageSize: 50,
    maxObjects: 500,
    maxHitsPerObject: 500,
    computeTotalOccurrences: false
};

// Sources and candidate selection are copied from the V2 guide.
// Tables search catalog names/columns/types, rather than generating table DDL.
const sources = `WITH Sources (ObjectId, ObjectType, TextKind, OwnerName, ObjectName, Definition) AS (
    SELECT SYSPROCEDURE.object_id,
           'Procedure',
           CASE
               WHEN SYSPROCEDURE.source IS NULL THEN 'Reconstructed'
               ELSE 'Original'
           END,
           SYSUSER.user_name,
           SYSPROCEDURE.proc_name,
           ISNULL(SYSPROCEDURE.source, SYSPROCEDURE.proc_defn)
      FROM SYS.SYSPROCEDURE
      JOIN SYS.SYSUSER
        ON SYSUSER.user_id = SYSPROCEDURE.creator
     WHERE CAST(? AS BIT) = 1
       AND SYSUSER.user_name NOT IN ('SYS', 'dbo')
    UNION ALL
    SELECT SYSTABLE.object_id,
           'View',
           CASE
               WHEN SYSTABLE.source IS NULL THEN 'Reconstructed'
               ELSE 'Original'
           END,
           SYSUSER.user_name,
           SYSTABLE.table_name,
           ISNULL(SYSTABLE.source, SYSTABLE.view_def)
      FROM SYS.SYSTABLE
      JOIN SYS.SYSUSER
        ON SYSUSER.user_id = SYSTABLE.creator
     WHERE CAST(? AS BIT) = 1
       AND SYSTABLE.table_type = 'VIEW'
       AND SYSUSER.user_name NOT IN ('SYS', 'dbo')
    UNION ALL
    SELECT SYSTABLE.object_id,
           'Table',
           'Catalog',
           SYSUSER.user_name,
           SYSTABLE.table_name,
           STRING(
               'TABLE ', SYSUSER.user_name, '.', SYSTABLE.table_name,
               CHAR(10),
               (SELECT LIST(
                           STRING(SYSTABCOL.column_name, ' ',
                                  SYSTABCOL.base_type_str),
                           CHAR(10) ORDER BY SYSTABCOL.column_id
                       )
                  FROM SYS.SYSTABCOL
                 WHERE SYSTABCOL.table_id = SYSTABLE.table_id)
           )
      FROM SYS.SYSTABLE
      JOIN SYS.SYSUSER
        ON SYSUSER.user_id = SYSTABLE.creator
     WHERE CAST(? AS BIT) = 1
       AND SYSTABLE.table_type = 'BASE'
       AND SYSUSER.user_name NOT IN ('SYS', 'dbo')
)`;

const candidatesQuery = `${sources}
SELECT SourceObject.ObjectId,
       SourceObject.ObjectType,
       SourceObject.TextKind,
       SourceObject.OwnerName,
       SourceObject.ObjectName
  FROM Sources AS SourceObject
 WHERE SourceObject.Definition REGEXP ?
 ORDER BY SourceObject.OwnerName,
          SourceObject.ObjectType,
          SourceObject.ObjectName,
          SourceObject.ObjectId;`;

async function runExample(report, isCancelled = () => false) {
    const started = performance.now();
    const elapsed = () => `${((performance.now() - started) / 1000).toFixed(3)}s`;
    report(`Searching ${example.dsn} for case-sensitive ${example.pattern}.`);
    // Match the extension's array-row contract; SELECT order defines the indices below.
    const connection = await odbc.connect({ connectionString: `DSN=${example.dsn}`, fetchArray: true });
    const typeParameters = [example.includeProcedures, example.includeViews, example.includeTables];
    const queryOptions = { timeout: 30 };
    try {
        const candidates = await connection.query(candidatesQuery,
            [...typeParameters, `[\\s\\S]*(?:${example.pattern})[\\s\\S]*`], queryOptions);
        report(`[${elapsed()}] Matching objects: ${candidates.length}.`);
        const objectLimit = example.computeTotalOccurrences
            ? candidates.length : Math.min(candidates.length, example.maxObjects);
        let scannedObjects = 0;
        let displayedObjects = 0;
        let totalOccurrences = 0;
        for (let offset = 0; offset < objectLimit; offset += example.pageSize) {
            // Cancellation takes effect between queries. An active query has a 30-second driver timeout.
            if (isCancelled()) {
                report('Cancelled. Counts from this run are incomplete.');
                return;
            }
            const page = candidates.slice(offset, Math.min(offset + example.pageSize, objectLimit));
            const markers = page.map(() => '?').join(', ');
            // Reuse the V2 definition query with one bound marker per candidate ID.
            const definitionsQuery = `${sources}
SELECT SourceObject.ObjectId,
       SourceObject.ObjectType,
       SourceObject.TextKind,
       SourceObject.OwnerName,
       SourceObject.ObjectName,
       SourceObject.Definition
  FROM Sources AS SourceObject
 WHERE SourceObject.ObjectId IN (${markers})
 ORDER BY SourceObject.OwnerName,
          SourceObject.ObjectType,
          SourceObject.ObjectName,
          SourceObject.ObjectId;`;
            const definitions = await connection.query(definitionsQuery,
                [...typeParameters, ...page.map(candidate => candidate[0])], queryOptions);
            const byIdentity = new Map(definitions.map(row => [`${row[1]}:${row[0]}`, row]));
            const pageOutput = [];
            for (const candidate of page) {
                const row = byIdentity.get(`${candidate[1]}:${candidate[0]}`);
                if (!row || typeof row[5] !== 'string') {
                    throw new Error('A candidate definition changed or disappeared. Rerun the example.');
                }
                const [objectId, objectType, textKind, ownerName, objectName, definition] = row;
                const showObject = scannedObjects < example.maxObjects;
                const hits = [];
                const regex = new RegExp(example.pattern, 'g');
                let count = 0;
                let match;
                while ((match = regex.exec(definition)) !== null) {
                    if (match[0].length === 0) {
                        throw new Error('This example supports nonempty matches only.');
                    }
                    count++;
                    if (showObject && hits.length < example.maxHitsPerObject) {
                        const start = match.index;
                        const lineStart = Math.max(definition.lastIndexOf('\n', start - 1),
                            definition.lastIndexOf('\r', start - 1)) + 1;
                        const lineBreak = definition.slice(lineStart).search(/[\r\n]/);
                        const lineEnd = lineBreak === -1 ? definition.length : lineStart + lineBreak;
                        hits.push({
                            matchNumber: count,
                            start,
                            end: start + match[0].length,
                            line: definition.slice(lineStart, lineEnd)
                        });
                    }
                }
                totalOccurrences += count;
                scannedObjects++;
                if (showObject) {
                    displayedObjects++;
                    // Only previews/metadata leave this batch; full definitions are not retained.
                    // SQL Anywhere object IDs arrive as BigInt; use lossless strings in JSON output.
                    pageOutput.push({ objectId: String(objectId), objectType, textKind,
                        ownerName, objectName, count, hits });
                }
            }
            report(`[${elapsed()}] Scanned ${scannedObjects}/${objectLimit} objects; ` +
                `${totalOccurrences} occurrences counted so far.`);
            if (pageOutput.length > 0) {
                report(JSON.stringify(pageOutput, null, 2));
            }
            if (offset === 0) {
                report(`[${elapsed()}] First page delivered (10 seconds is the target, not a guarantee).`);
            }
            // Let the extension/output UI process each page before requesting another batch.
            await new Promise(resolve => setImmediate(resolve));
        }
        const scope = scannedObjects === candidates.length
            ? 'all matching objects' : `the first ${scannedObjects} matching objects (database total not computed)`;
        report(`[${elapsed()}] Done. ${displayedObjects} objects displayed; ${totalOccurrences} occurrences in ${scope}.`);
        report('Counts reflect definitions fetched during this run; concurrent database changes can affect them.');
    } finally {
        await connection.close();
    }
}

module.exports = { runExample };

if (require.main === module) {
    runExample(message => process.stdout.write(`${message}\n`)).catch(error => {
        process.stderr.write(`Regex search example failed: ${error.message}\n`);
        process.exitCode = 1;
    });
}
