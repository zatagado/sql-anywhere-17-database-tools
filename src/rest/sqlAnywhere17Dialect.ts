import * as odbc from 'odbc';
import { CancellationTokenSource } from 'vscode';
import { DataSource, Executor, PreparedStatement, SimpleExecutor } from '../manager/connectionManager';
import { DatabaseObjectType } from '../shared/webviewUtils';
import {
    ObjectListProvider,
    Dialect,
    ObjectDetailsProvider,
    ObjectDefinitionProvider,
    ScriptResultProvider,
    ScriptProvider,
    SearchResultProvider
} from '../providers/providers';

class SQLAnywhere17ObjectListProvider implements ObjectListProvider {
    getTables(dataSource: DataSource) {
        return SimpleExecutor.execute(dataSource, `
            SELECT STRING(user_name, '.', table_name) AS TableName
              FROM SYS.SYSTABLE
              LEFT OUTER
              JOIN SYS.SYSUSER 
                   ON creator = user_id
             WHERE table_type = 'BASE'
               AND user_name NOT IN ('SYS', 'dbo')
             ORDER
                BY user_name,
                   table_name;
        `, false).then(results => results as unknown as odbc.Result<unknown>);
    }
    getViews(dataSource: DataSource) {
        return SimpleExecutor.execute(dataSource, `
            SELECT STRING( vcreator, '.', viewname ) AS ViewName
              FROM SYS.SYSVIEWS
             WHERE vcreator NOT IN ('SYS', 'dbo')
             ORDER
                BY vcreator,
                   viewname;
        `, false).then(results => results as unknown as odbc.Result<unknown>);
    }
    getProcedures(dataSource: DataSource) {
        return SimpleExecutor.execute(dataSource, `
            SELECT STRING( user_name, '.', proc_name ) AS ProcedureName
              FROM SYS.SYSPROCEDURE
              LEFT OUTER
              JOIN SYS.SYSUSER
                   ON creator = user_id
             WHERE user_name NOT IN ('SYS', 'dbo')
             ORDER
                BY user_name,
                   proc_name;
        `, false).then(results => results as unknown as odbc.Result<unknown>);
    }
}

class SQLAnywhere17ObjectDetailsProvider implements ObjectDetailsProvider {
    async getColumns(dataSource: DataSource, objectName: string, type: DatabaseObjectType) {
        switch (type) {
            case DatabaseObjectType.Table:
                return SimpleExecutor.prepare(dataSource, `
                    SELECT CASE WHEN ( SYSIDXCOL.index_id IS NOT NULL ) THEN 1 ELSE 0 END AS PKey,
                           SYSTABCOL.column_name                                          AS Name,
                           SYSTABCOL.base_type_str                                        AS DataType,
                           CAST( SYSTABCOL.width AS INTEGER )                             AS Size,
                           SYSTABCOL.scale                                                AS Scale,
                           CASE WHEN ( SYSTABCOL.nulls = 'Y' ) THEN 1 ELSE 0 END          AS Nullable,
                           SYSTABCOL.[default]                                            AS DefaultValue
                      FROM SYS.SYSTAB
                      JOIN SYS.SYSUSER
                           ON SYSTAB.creator = SYSUSER.user_id
                      JOIN SYS.SYSTABCOL
                           ON SYSTAB.table_id = SYSTABCOL.table_id
                      LEFT OUTER
                      JOIN SYS.SYSIDX
                           ON SYSTAB.table_id = SYSIDX.table_id
                           AND SYSIDX.index_category = 1
                      LEFT OUTER
                      JOIN SYS.SYSIDXCOL
                           ON SYSIDX.table_id = SYSIDXCOL.table_id
                           AND SYSIDX.index_id = SYSIDXCOL.index_id
                           AND SYSTABCOL.column_id = SYSIDXCOL.column_id
                     WHERE STRING( SYSUSER.user_name, '.', SYSTAB.table_name ) = $objectName
                     ORDER
                        BY SYSTABCOL.column_id;
                `, preparedStatement => {
                    preparedStatement.bind('objectName', objectName);
                    return preparedStatement.execute();
                }, false);
            case DatabaseObjectType.View:
                return SimpleExecutor.prepare(dataSource, `
                    SELECT column_name   AS Name,
                           base_type_str AS Type
                      FROM SYS.SYSTABCOL
                      JOIN SYS.SYSTABLE
                           ON SYSTABCOL.table_id = SYSTABLE.table_id
                      JOIN SYS.SYSUSER
                           ON SYSTABLE.creator = SYSUSER.user_id
                     WHERE STRING( SYSUSER.user_name, '.', SYSTABLE.table_name ) = $objectName
                     ORDER
                        BY SYSTABCOL.column_id;
                `, preparedStatement => {
                    preparedStatement.bind('objectName', objectName);
                    return preparedStatement.execute();
                }, false);
            case DatabaseObjectType.Procedure:
                throw new Error('Procedures do not have columns');
            default:
                throw new Error(`Unknown object type: ${type}`);
        }
    }
    async getConstraints(dataSource: DataSource, objectName: string, type: DatabaseObjectType) {
        if (type !== DatabaseObjectType.Table) {
            throw new Error('Only tables have constraints');
        }
        return SimpleExecutor.prepare(dataSource, `
            SELECT SYSCONSTRAINT.constraint_name                                            AS Name,
                   CASE SYSCONSTRAINT.constraint_type
                     WHEN 'P' THEN
                       'Primary Key'
                     WHEN 'F' THEN
                       'Foreign Key'
                     WHEN 'U' THEN
                       'Unique'
                     WHEN 'C' THEN
                       'Check'
                     WHEN 'T' THEN
                       'Trigger'
                     ELSE
                       SYSCONSTRAINT.constraint_type
                   END                                                                      AS ConstraintType,
                   CASE WHEN ( SYSIDX.[unique] = 2 ) THEN 'Yes' ELSE 'No' END               AS [Unique],
                   (
                     SELECT LIST( SYSTABCOL.column_name, ', ' ORDER BY SYSIDXCOL.sequence )
                       FROM SYS.SYSIDXCOL
                       JOIN SYS.SYSTABCOL
                            ON SYSIDXCOL.table_id = SYSTABCOL.table_id
                            AND SYSIDXCOL.column_id = SYSTABCOL.column_id
                      WHERE SYSIDXCOL.table_id = SYSIDX.table_id
                        AND SYSIDXCOL.index_id = SYSIDX.index_id
                   )                                                                        AS [Columns]
              FROM SYS.SYSCONSTRAINT
              JOIN SYS.SYSTAB
                   ON SYSCONSTRAINT.table_object_id = SYSTAB.object_id
              LEFT OUTER
              JOIN SYS.SYSIDX
                   ON SYSCONSTRAINT.ref_object_id = SYSIDX.object_id
             WHERE STRING( USER_NAME( SYSTAB.creator ), '.', SYSTAB.table_name ) = $objectName
             ORDER
                BY CASE SYSCONSTRAINT.constraint_type WHEN 'P' THEN 1 WHEN 'F' THEN 2 WHEN 'U' THEN 3 WHEN 'C' THEN 4 WHEN 'T' THEN 5 ELSE 6 END,
                   SYSCONSTRAINT.constraint_name;
        `, preparedStatement => {
            preparedStatement.bind('objectName', objectName);
            return preparedStatement.execute();
        }, false);
    }
    async getReferencingConstraints(dataSource: DataSource, objectName: string, type: DatabaseObjectType) {
        if (type !== DatabaseObjectType.Table) {
            throw new Error('Only tables have referencing constraints');
        }
        return SimpleExecutor.prepare(dataSource, `
            SELECT DISTINCT
                   ForSYSIDX.index_name                                          AS Name,
                   USER_NAME( ForSYSTAB.creator )                                AS TableOwner,
                   ForSYSTAB.table_name                                          AS [Table],
                   CASE WHEN ( ForSYSIDX.[unique] = 2 ) THEN 'Yes' ELSE 'No' END AS [Unique],
                   SYSFOREIGNKEYS.columns                                        AS [Columns]
              FROM SYS.SYSFKEY
              JOIN SYS.SYSTAB AS PriSYSTAB
                   ON SYSFKEY.primary_table_id = PriSYSTAB.table_id
              JOIN SYS.SYSTAB AS ForSYSTAB
                   ON SYSFKEY.foreign_table_id = ForSYSTAB.table_id
              JOIN SYS.SYSIDX AS ForSYSIDX
                   ON SYSFKEY.foreign_table_id = ForSYSIDX.table_id
                   AND SYSFKEY.foreign_index_id = ForSYSIDX.index_id
              JOIN SYS.SYSIDXCOL AS ForSYSIDXCOL
                   ON ForSYSIDX.table_id = ForSYSIDXCOL.table_id
                   AND ForSYSIDX.index_id = ForSYSIDXCOL.index_id
              JOIN SYS.SYSTABCOL AS ForSYSTABCOL
                   ON ForSYSIDXCOL.table_id = ForSYSTABCOL.table_id
                   AND ForSYSIDXCOL.column_id = ForSYSTABCOL.column_id
              JOIN SYS.SYSFOREIGNKEYS
                   ON USER_NAME( PriSYSTAB.creator ) = SYSFOREIGNKEYS.primary_creator
                   AND PriSYSTAB.table_name = SYSFOREIGNKEYS.primary_tname
                   AND USER_NAME( ForSYSTAB.creator ) = SYSFOREIGNKEYS.foreign_creator
                   AND ForSYSTAB.table_name = SYSFOREIGNKEYS.foreign_tname
             WHERE STRING( USER_NAME( PriSYSTAB.creator ), '.', PriSYSTAB.table_name ) = $objectName
             ORDER
                BY ForSYSIDX.index_name,
                   USER_NAME( ForSYSTAB.creator ),
                   ForSYSTAB.table_name;
        `, preparedStatement => {
            preparedStatement.bind('objectName', objectName);
            return preparedStatement.execute();
        }, false);
    }
    async getPrivileges(dataSource: DataSource, objectName: string, type: DatabaseObjectType) {
        switch (type) {
            case DatabaseObjectType.Table:
                return SimpleExecutor.prepare(dataSource, `
                    SELECT USER_NAME( SYSTABLEPERM.grantee ) AS Grantee,
                           USER_NAME( SYSTABLEPERM.grantor ) AS Grantor,
                           CASE SYSTABLEPERM.selectauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS SelectAuth,
                           CASE SYSTABLEPERM.insertauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS InsertAuth,
                           CASE SYSTABLEPERM.deleteauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS DeleteAuth,
                           CASE SYSTABLEPERM.updateauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS UpdateAuth,
                           CASE SYSTABLEPERM.alterauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS AlterAuth,
                           CASE SYSTABLEPERM.referenceauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS ReferenceAuth
                      FROM SYS.SYSTABLEPERM
                      JOIN SYS.SYSTAB
                           ON SYSTABLEPERM.stable_id = SYSTAB.table_id
                     WHERE STRING( USER_NAME( SYSTAB.creator ), '.', SYSTAB.table_name ) = $objectName
                     ORDER
                        BY Grantee,
                           Grantor;
                `, preparedStatement => {
                    preparedStatement.bind('objectName', objectName);
                    return preparedStatement.execute();
                }, false);
            case DatabaseObjectType.View:
                return SimpleExecutor.prepare(dataSource, `
                    SELECT USER_NAME( SYSTABLEPERM.grantee ) AS Grantee,
                           USER_NAME( SYSTABLEPERM.grantor ) AS Grantor,
                           CASE SYSTABLEPERM.selectauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS SelectAuth,
                           CASE SYSTABLEPERM.insertauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS InsertAuth,
                           CASE SYSTABLEPERM.deleteauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS DeleteAuth,
                           CASE SYSTABLEPERM.updateauth
                             WHEN 'Y' THEN
                               'Yes'
                             WHEN 'N' THEN
                               'No'
                           END                               AS UpdateAuth
                      FROM SYS.SYSTABLEPERM
                      JOIN SYS.SYSTAB
                           ON SYSTABLEPERM.stable_id = SYSTAB.table_id
                     WHERE STRING( USER_NAME( SYSTAB.creator ), '.', SYSTAB.table_name ) = $objectName
                     ORDER
                        BY Grantee,
                           Grantor;
                `, preparedStatement => {
                    preparedStatement.bind('objectName', objectName);
                    return preparedStatement.execute();
                }, false);
            case DatabaseObjectType.Procedure:
                return SimpleExecutor.prepare(dataSource, `
                    SELECT USER_NAME( SYSPROCPERM.grantee ) AS Grantee,
                           'Yes'                            AS ExecuteAuth
                      FROM SYS.SYSPROCPERM
                      JOIN SYS.SYSPROCEDURE
                           ON SYSPROCPERM.proc_id = SYSPROCEDURE.proc_id
                      JOIN SYS.SYSUSER
                           ON SYSPROCEDURE.creator = SYSUSER.user_id
                     WHERE STRING( SYSUSER.user_name, '.', SYSPROCEDURE.proc_name ) = $objectName
                     ORDER
                        BY Grantee;
                `, preparedStatement => {
                    preparedStatement.bind('objectName', objectName);
                    return preparedStatement.execute();
                }, false);
            default:
                throw new Error(`Unknown object type: ${type}`);
        }
    }
}

class SQLAnywhere17ObjectDefinitionProvider implements ObjectDefinitionProvider {
    getTable(dataSource: DataSource, tableName: string) {
        return SimpleExecutor.prepare(dataSource, `
            SELECT REPLACE(
                     sa_get_table_definition(
                       SYSUSER.user_name,
                       SYSTABLE.table_name
                     ),
                     'commit work;',
                     ''
                   )                          AS TableDefinition
              FROM SYS.SYSTABLE
              JOIN SYS.SYSUSER
                   ON SYSTABLE.creator = SYSUSER.user_id
             WHERE SYSTABLE.table_type = 'BASE'
               AND STRING( SYSUSER.user_name, '.', SYSTABLE.table_name ) = $tableName;
        `, preparedStatement => {
            preparedStatement.bind('tableName', tableName);
            return preparedStatement.execute();
        }, false);
    }
    getView(dataSource: DataSource, viewName: string) {
        return SimpleExecutor.prepare(dataSource, `
            SELECT ISNULL( SYSTABLE.source, SYSTABLE.view_def ) AS ViewDefinition
              FROM SYS.SYSTABLE
              JOIN SYS.SYSUSER
                   ON SYSTABLE.creator = SYSUSER.user_id
             WHERE SYSTABLE.table_type = 'VIEW'
               AND STRING( SYSUSER.user_name, '.', SYSTABLE.table_name ) = $viewName;
        `, preparedStatement => {
            preparedStatement.bind('viewName', viewName);
            return preparedStatement.execute();
        }, false);
    }
    getProcedure(dataSource: DataSource, procedureName: string) {
        return SimpleExecutor.prepare(dataSource, `
            SELECT ISNULL( SYSSOURCE.source, SYSPROCEDURE.proc_defn ) AS ProcedureDefinition
              FROM SYS.SYSPROCEDURE
              JOIN SYS.SYSUSER
                   ON SYSPROCEDURE.creator = SYSUSER.user_id
              LEFT OUTER
              JOIN SYS.SYSSOURCE
                   ON SYSPROCEDURE.object_id = SYSSOURCE.object_id
             WHERE STRING( SYSUSER.user_name, '.', SYSPROCEDURE.proc_name ) = $procedureName;
        `, preparedStatement => {
            preparedStatement.bind('procedureName', procedureName);
            return preparedStatement.execute();
        }, false);
    }
}

class SQLAnywhere17SearchResultProvider implements SearchResultProvider {
    searchKeyword(_dataSource: DataSource, _keyword: string): Promise<odbc.Result<unknown>> {
        return Promise.reject(new Error('Keyword search is not implemented'));
    }
    // searchKeywordRegex(_dataSource: DataSource, _keyword: string): Promise<odbc.Result<unknown>> {
    //     return Promise.reject(new Error('Regex search is not implemented'));
    // }

    private readonly connections = 'SAMMDev';
    private readonly connectionsLength = 4;

    private readonly sources = {
        [DatabaseObjectType.Table]: `
            SELECT SYSPROCEDURE.object_id,
                   'Procedure',
                   SYSUSER.user_name,
                   SYSPROCEDURE.proc_name,
                   ISNULL( SYSPROCEDURE.source, SYSPROCEDURE.proc_defn )
              FROM SYS.SYSPROCEDURE
              JOIN SYS.SYSUSER
                   ON SYSUSER.user_id = SYSPROCEDURE.creator
             WHERE SYSUSER.user_name NOT IN ('SYS', 'dbo')`,
        [DatabaseObjectType.View]: `
            SELECT SYSTABLE.object_id,
                   'View',
                   SYSUSER.user_name,
                   SYSTABLE.table_name,
                   ISNULL( SYSTABLE.source, SYSTABLE.view_def )
              FROM SYS.SYSTABLE
              JOIN SYS.SYSUSER
                   ON SYSUSER.user_id = SYSTABLE.creator
             WHERE SYSTABLE.table_type = 'VIEW'
               AND SYSUSER.user_name NOT IN ('SYS', 'dbo')`,
        [DatabaseObjectType.Procedure]: `
            SELECT SYSTABLE.object_id,
                   'Table',
                   SYSUSER.user_name,
                   SYSTABLE.table_name,
                   STRING(
                     'TABLE ',
                     SYSUSER.user_name,
                     '.',
                     SYSTABLE.table_name,
                     CHAR( 10 ),
                     (
                       SELECT LIST(
                                STRING( SYSTABCOL.column_name, ' ', SYSTABCOL.base_type_str ),
                                CHAR( 10 )
                                ORDER BY SYSTABCOL.column_id
                              )
                         FROM SYS.SYSTABCOL
                        WHERE SYSTABCOL.table_id = SYSTABLE.table_id
                     )
                   )
              FROM SYS.SYSTABLE
              JOIN SYS.SYSUSER
                   ON SYSUSER.user_id = SYSTABLE.creator
             WHERE SYSTABLE.table_type = 'BASE'
               AND SYSUSER.user_name NOT IN ('SYS', 'dbo')`
    };

    private readonly setTimeout = `SET TEMPORARY OPTION request_timeout =`;
    private readonly timeout = 180;

    private readonly chunkBounds = `
        Ranked (
          OwnerName,
          ObjectName,
          DisplayRank,
          Total
        ) AS (
          SELECT OwnerName                                            AS OwnerName,
                 ObjectName                                           AS ObjectName,
                 ROW_NUMBER() OVER ( ORDER BY OwnerName, ObjectName ) AS DisplayRank,
                 COUNT( * ) OVER ()                                   AS Total
            FROM Sources
        )
        SELECT OwnerName,
               ObjectName
          FROM Ranked
         WHERE (
                 ( DisplayRank = 1 ) OR
                 ( FLOOR((DisplayRank - 2) * $numChunks / CAST(Total AS DOUBLE)) <> 
                   FLOOR((DisplayRank - 1) * $numChunks / CAST(Total AS DOUBLE)) )
               )
         ORDER
            BY DisplayRank`;
    private readonly numChunks = 4;

    private readonly phase1 = `
        SELECT Sources.ObjectId                                                                 AS ObjectId,
               Sources.ObjectType                                                               AS ObjectType,
               Sources.OwnerName                                                                AS OwnerName,
               Sources.ObjectName                                                               AS ObjectName,
               MatchedLines.LineNumber                                                          AS LineNumber,
               CAST(LEFT(MatchedLines.Line, 400) AS VARCHAR(400))                               AS LinePreview,
               LENGTH(MatchedLines.Line) - LENGTH(REGEXP_SUBSTR(MatchedLines.Line, $regex)) + 1 AS FirstColumn,
               LENGTH(REGEXP_SUBSTR(MatchedLines.Line, $regex))                                 AS FirstLength,
               IF MatchedLines.Line REGEXP $regex THEN 1 ELSE 0 ENDIF                           AS MayHaveMore
          FROM Sources
         CROSS
         APPLY (
                 SELECT SplitLine.line_num                          AS LineNumber,
                        REPLACE(SplitLine.row_value, CHAR(13), '')  AS Line
                   FROM sa_split_list(Sources.Definition, CHAR(10)) AS SplitLine
                  WHERE REPLACE(SplitLine.row_value, CHAR(13), '') REGEXP $regex
               ) AS MatchedLines
         WHERE ( 
                 ( Sources.OwnerName > $ownerNameLowerBound ) OR
                 (
                   ( Sources.OwnerName = $ownerNameLowerBound ) AND
                   ( Sources.ObjectName >= $objectNameLowerBound )
                 )
               )`;

    private readonly phase2 = `
        SELECT Sources.ObjectId        AS ObjectId,
               MatchedLines.LineNumber AS LineNumber,
               (
                 SELECT CAST(LIST(Occurrences.Position, ',' ORDER BY Occurrences.Number) AS VARCHAR(4000))
                   FROM (
                          SELECT Occurrence.row_num                                                                                         AS Number,
                                 STRING(
                                   LENGTH(MatchedLines.Line) - LENGTH(REGEXP_SUBSTR(MatchedLines.Line, $regex, 1, Occurrence.row_num)) + 1,
                                   ':',
                                   LENGTH(REGEXP_SUBSTR(MatchedLines.Line, $regex, 1, Occurrence.row_num)))                                 AS Position
                            FROM sa_rowgenerator(1, 100) AS Occurrence
                           WHERE REGEXP_SUBSTR(MatchedLines.Line, $regex, 1, Occurrence.row_num) IS NOT NULL
                        ) AS Occurrences
               ) AS Positions
          FROM Sources
         CROSS
         APPLY (
                 SELECT SplitLine.line_num                         AS LineNumber,
                        REPLACE(SplitLine.row_value, CHAR(13), '') AS Line
                   FROM sa_split_list(Sources.Definition, CHAR(10)) AS SplitLine
                  WHERE REPLACE(SplitLine.row_value, CHAR(13), '') REGEXP $regex
               ) AS MatchedLines`;

    private async getChunkBounds(connection: odbc.Connection, sourcesCte: string) {
        const preparedStatement: PreparedStatement = await Executor.prepare(connection, `${sourcesCte}, ${this.chunkBounds};`);
        preparedStatement.bind('numChunks', this.numChunks);
        return preparedStatement.execute();
    }

    private async searchLinesRegex(
        connection: odbc.Connection,
        regex: string,
        ownerNameLowerBound: string,
        objectNameLowerBound: string,
        ownerNameUpperBound: string,
        objectNameUpperBound: string,
        sourcesCte: string
    ) {
        const hasUpperBound = Boolean(ownerNameUpperBound && objectNameUpperBound);

        const query = `
            ${sourcesCte}
            ${this.phase1}
            ${hasUpperBound ? `
              AND (
                    ( Sources.OwnerName < $ownerNameUpperBound ) OR
                    (
                      ( Sources.OwnerName = $ownerNameUpperBound ) AND
                      ( Sources.ObjectName < $objectNameUpperBound )
                    )
                  )`: ''}
            ORDER
               BY Sources.OwnerName,
                  Sources.ObjectName,
                  Sources.ObjectType,
                  MatchedLines.LineNumber;`;
        const preparedStatement: PreparedStatement = await Executor.prepare(connection, query);
        // TODO replace the ?s and set the bindings
        preparedStatement.bind('regex', regex);
        preparedStatement.bind('ownerNameLowerBound', ownerNameLowerBound);
        preparedStatement.bind('objectNameLowerBound', objectNameLowerBound);

        if (hasUpperBound) {
            preparedStatement.bind('ownerNameUpperBound', ownerNameUpperBound);
            preparedStatement.bind('objectNameUpperBound', objectNameUpperBound);
        }

        return preparedStatement.execute();
    }

    private toObjects(rows: odbc.Result<unknown>) {
        const objects = [];
        for (const row in rows) {
            const object = {
                
            };
        }
    }

    // TODO need a coroutine or something to sequentially
    async *searchRegexRoutine(
        dataSource: DataSource,
        regex: string,
        sources: DatabaseObjectType[],
        cancellationTokenSource: CancellationTokenSource = new CancellationTokenSource()
    ): AsyncGenerator<string, void, unknown> {
        const updateRecent: boolean = false;

        const sourcesCte = `
            WITH Sources (
              ObjectId,
              ObjectType,
              OwnerName,
              ObjectName,
              Definition
            ) AS (
                ${sources.map(source => this.sources[source]).join('\nUNION ALL\n')}
            )`;

        const connections = await Promise.all(Array.from({ length: this.connectionsLength }, () => Executor.getConnection(dataSource, updateRecent)));

        try {
            await Promise.all(connections.map(async connection => {
                await Executor.execute(connection, `${this.setTimeout} ${this.timeout};`);
            }));

            const chunkBounds = await this.getChunkBounds(connections[0], sourcesCte);

            let currChunk = 0;
            await Promise.all(connections.map(async connection => {
                while (currChunk < chunkBounds.length) {
                    const [ownerNameLowerBound, objectNameLowerBound] = chunkBounds[currChunk];
                    const [ownerNameUpperBound, objectNameUpperBound] = currChunk < chunkBounds.length - 1 ? chunkBounds[currChunk + 1] : [null, null]; // todo 
                    const rows = await this.searchLinesRegex(connection, regex, ownerNameLowerBound, objectNameLowerBound, ownerNameUpperBound, objectNameUpperBound, sourcesCte);
                    // TODO turn these rows into objects
                    currChunk++;
                }
            }));

            await Promise.all(connections.map(async connection => {
                
            }));
        }
        finally {
            await Promise.all(connections.map(async connection => {
                await Executor.execute(connection, `${this.setTimeout};`); // TODO check if we need to catch, but we probably dont
                await connection.close();
            }));
        }

    }

    // searchRegexNext(dataSource: DataSource, regex: string): 
}

class SQLAnywhere17ScriptResultProvider implements ScriptResultProvider {
    executeScript(
        dataSource: DataSource,
        sql: string,
        updateRecent: boolean = true,
        queryOptions: odbc.QueryOptions = {},
        cancellationTokenSource: CancellationTokenSource = new CancellationTokenSource()
    ): Promise<odbc.Result<unknown>[]> {
        return SimpleExecutor.execute(dataSource, sql, updateRecent, { multipleResultSets: true, ...queryOptions }, cancellationTokenSource);
    }
}

class SQLAnywhere17ScriptProvider implements ScriptProvider {
    getSelectFromObjectScript(objectName: string): string {
        return `SELECT * FROM ${objectName};`;
    }
}

export default class SQLAnywhere17Dialect implements Dialect {
    readonly name = 'SQL Anywhere 17';
    readonly objectList = new SQLAnywhere17ObjectListProvider();
    readonly objectDetails = new SQLAnywhere17ObjectDetailsProvider();
    readonly objectDefinition = new SQLAnywhere17ObjectDefinitionProvider();
    readonly searchResult = new SQLAnywhere17SearchResultProvider();
    readonly scriptResult = new SQLAnywhere17ScriptResultProvider();
    readonly script = new SQLAnywhere17ScriptProvider();
}
