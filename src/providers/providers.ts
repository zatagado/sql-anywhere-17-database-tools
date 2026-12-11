import * as odbc from 'odbc';
import { CancellationTokenSource } from 'vscode';
import { DataSource } from '../manager/connectionManager';
import { DatabaseObjectType } from '../shared/webviewUtils';

export interface ObjectListProvider {
    getTables(dataSource: DataSource): Promise<odbc.Result<unknown>>;
    getViews(dataSource: DataSource): Promise<odbc.Result<unknown>>;
    getProcedures(dataSource: DataSource): Promise<odbc.Result<unknown>>;
}

export interface ObjectDetailsProvider {
    getColumns(dataSource: DataSource, objectName: string, type: DatabaseObjectType): Promise<odbc.Result<unknown>>;
    getConstraints(dataSource: DataSource, objectName: string, type: DatabaseObjectType): Promise<odbc.Result<unknown>>;
    getReferencingConstraints(dataSource: DataSource, objectName: string, type: DatabaseObjectType): Promise<odbc.Result<unknown>>;
    getPrivileges(dataSource: DataSource, objectName: string, type: DatabaseObjectType): Promise<odbc.Result<unknown>>;
}

export interface ObjectDefinitionProvider {
    getTable(dataSource: DataSource, tableName: string): Promise<odbc.Result<unknown>>;
    getView(dataSource: DataSource, viewName: string): Promise<odbc.Result<unknown>>;
    getProcedure(dataSource: DataSource, procedureName: string): Promise<odbc.Result<unknown>>;
}

export interface SearchResultProvider {
    searchKeyword(dataSource: DataSource, keyword: string): Promise<odbc.Result<unknown>>;
    // searchRegex(dataSource: DataSource, keyword: string): Promise<odbc.Result<unknown>>;
}

export interface ScriptResultProvider {
    executeScript(
        dataSource: DataSource,
        sql: string,
        updateRecent?: boolean,
        queryOptions?: odbc.QueryOptions,
        cancellationTokenSource?: CancellationTokenSource
    ): Promise<odbc.Result<unknown>[]>;
}

export interface ScriptProvider {
    getSelectFromObjectScript(objectName: string): string;
}

export interface Dialect {
    /** Shown to the user as the data source type. */
    readonly name: string;
    objectList: ObjectListProvider;
    objectDetails: ObjectDetailsProvider;
    objectDefinition: ObjectDefinitionProvider;
    searchResult: SearchResultProvider;
    scriptResult: ScriptResultProvider;
    script: ScriptProvider;
}
