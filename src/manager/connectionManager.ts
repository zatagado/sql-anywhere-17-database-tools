import * as odbc from 'odbc';
import { CancellationError, CancellationToken, CancellationTokenSource, Disposable, ExtensionContext, ProgressLocation, window, workspace } from 'vscode';

const LOADING_RESPONSE_TIMEOUT_MS = 5000;

function getQueryTimeout(): number {
    return workspace.getConfiguration('sql-anywhere-17-database-tools.results')
        .get<number>('timeout', 15);
}

export class Executor {

    private static progressWindows = new Map<string, { promise: Promise<unknown>, cancellationTokenSource: CancellationTokenSource } | null>();
    private static progressWindowQueues = new Map<string, Array<{ promise: Promise<unknown>, cancellationTokenSource: CancellationTokenSource }>>();

    static getConnection(
        dataSource: DataSource,
        updateRecent: boolean = true
    ): Promise<odbc.Connection> {
        if (updateRecent) {
            DataSourceManager.updateRecentStack(dataSource);
        }

        return dataSource.getConnectionWithRetry();
    }

    static execute(
        connection: odbc.Connection,
        query: string,
        queryOptions: odbc.QueryOptions = {}
    ): Promise<odbc.Result<unknown>[]> {
        return connection.query(query, queryOptions).then(results => results as odbc.Result<unknown>[]);
    }

    static prepare(
        connection: odbc.Connection,
        query: string
    ): Promise<PreparedStatement> {
        return PreparedStatement.create(connection, query);
    }

    static withTimeout<T>(
        dataSource: DataSource,
        promise: Promise<T>,
        cancellationTokenSource: CancellationTokenSource
    ) : Promise<T> {
        promise.finally(() => {
            if (!cancellationTokenSource.token.isCancellationRequested) {
                cancellationTokenSource.cancel();
            }
        });

        const racePromise = Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                if (cancellationTokenSource.token.isCancellationRequested) {
                    reject(new Error(`${dataSource.getName()} could not get results because the user canceled the request.`));
                }
                cancellationTokenSource.token.onCancellationRequested(() => {
                    reject(new Error(`${dataSource.getName()} could not get results because the user canceled the request.`));
                });
            }),
            new Promise<T>((_, reject) => {
                setTimeout(() => {
                    if (!cancellationTokenSource.token.isCancellationRequested) {
                        reject(new Error(`${dataSource.getName()} could not get results because the request timed out.`));
                        cancellationTokenSource.cancel();
                    }
                }, getQueryTimeout() * 1000);
            })
        ]);

        return racePromise;
    }

    private static nextWithProgress<T>(dataSource: DataSource) {
        if (this.progressWindows.get(dataSource.getName()) !== null) {
            return;
        }

        const nextProgressWindow = this.progressWindowQueues.get(dataSource.getName())?.shift();
        if (nextProgressWindow === undefined) {
            return;
        }

        window.withProgress({
            location: ProgressLocation.Notification,
            title: `${dataSource.getName()} is taking longer than expected to get results...`,
            cancellable: true
        },
        (_, token: CancellationToken) => {
            token.onCancellationRequested(() => {
                this.progressWindowQueues.get(dataSource.getName())?.forEach(item => {
                    item.cancellationTokenSource.cancel();
                });
                this.progressWindows.set(dataSource.getName(), null);
                this.progressWindowQueues.set(dataSource.getName(), []);
            });
            return nextProgressWindow.promise;
        });

        this.progressWindows.set(dataSource.getName(), nextProgressWindow);
    }

    private static removePromiseFromWindow<T>(dataSource: DataSource, promise: Promise<T>) {
        const progressWindow = this.progressWindows.get(dataSource.getName());
        const progressWindowQueue = this.progressWindowQueues.get(dataSource.getName())!;
        if (progressWindow?.promise === promise) {
            this.progressWindows.set(dataSource.getName(), null);
            this.nextWithProgress(dataSource);
        }
        const queueIndex = progressWindowQueue.findIndex(entry => entry.promise === promise);
        if (queueIndex !== -1) {
            progressWindowQueue.splice(queueIndex, 1);
        }
    }

    static withWaitingProgress<T>(
        dataSource: DataSource,
        promise: Promise<T>,
        cancellationTokenSource: CancellationTokenSource
    ): Promise<T> {
        if (!this.progressWindows.has(dataSource.getName())) {
            this.progressWindows.set(dataSource.getName(), null);
            this.progressWindowQueues.set(dataSource.getName(), []);
        }

        cancellationTokenSource.token.onCancellationRequested(() => this.removePromiseFromWindow(dataSource, promise));
        promise.finally(() => this.removePromiseFromWindow(dataSource, promise));

        new Promise<T>((_, reject) => {
            setTimeout(() => {
                if (!cancellationTokenSource.token.isCancellationRequested) {
                    reject(new Error('loading'));
                }
            }, LOADING_RESPONSE_TIMEOUT_MS);
        }).catch(err => {
            if (err instanceof Error && err.message === 'loading') {
                this.progressWindowQueues.get(dataSource.getName())?.push({ promise, cancellationTokenSource });
                this.nextWithProgress(dataSource);
            }
            else {
                throw err;
            }
        });

        return promise;
    }
}

export class SimpleExecutor {
    private static isGeneralError(error: odbc.NodeOdbcError) {
        return error.odbcErrors[0].state === 'HY000';
    }

    static execute(
        dataSource: DataSource,
        query: string,
        updateRecent: boolean = true,
        queryOptions: odbc.QueryOptions = {},
        cancellationTokenSource: CancellationTokenSource = new CancellationTokenSource()
    ): Promise<odbc.Result<unknown>[]> {
        return Executor.withWaitingProgress(
            dataSource,
            Executor.getConnection(dataSource, updateRecent).then(connection => Executor.withTimeout(
                dataSource,
                Executor.execute(connection, query, queryOptions)
                    .catch(error => {
                        if (this.isGeneralError(error)) {
                            dataSource.disconnect();
                            return Executor.getConnection(dataSource, false).then(reconnection =>
                                Executor.execute(reconnection, query, queryOptions)
                                    .finally(() => reconnection.close())
                            );
                        }
                        throw error;
                    })
                    .finally(() => connection.close()),
                cancellationTokenSource
            )),
            cancellationTokenSource
        );
    }

    static prepare<T>(
        dataSource: DataSource,
        query: string,
        bindAndExecute: (preparedStatement: PreparedStatement) => Promise<T>,
        updateRecent: boolean = true,
        cancellationTokenSource: CancellationTokenSource = new CancellationTokenSource()
    ): Promise<T> {
        return Executor.withWaitingProgress(
            dataSource,
            Executor.getConnection(dataSource, updateRecent).then(connection => Executor.withTimeout(
                dataSource,
                Executor.prepare(connection, query)
                    .then(bindAndExecute)
                    .catch(error => {
                        if (this.isGeneralError(error)) {
                            dataSource.disconnect();
                            return Executor.getConnection(dataSource, false).then(reconnection =>
                                Executor.prepare(reconnection, query)
                                    .then(bindAndExecute)
                                    .finally(() => reconnection.close())
                            );
                        }
                        throw error;
                    })
                    .finally(() => connection.close()),
                cancellationTokenSource
            )),
            cancellationTokenSource
        );
    }
}

// TODO maybe datasource manager is a more appropriate name
export class DataSourceManager {

    // TODO removing a datasource should trigger an event that tree will need to subscribe to

    private static context: ExtensionContext;
    private static stack: DataSource[] = [];

    static activate(context: ExtensionContext): DataSource[] {
        this.context = context;
        this.stack = (this.context.globalState.get('dataSources') as { name: string, type: string }[] ?? []).map(
            dataSource => new DataSource(dataSource.name, dataSource.type));
        return this.stack;
    }

    static reload(): void {
        this.stack.forEach(dataSource => dataSource.disconnect());
    }

    static saveDataSource(dataSource: DataSource | string): void {
        let newDataSource: DataSource;
        if (typeof dataSource === 'string') {
            newDataSource = this.stack.find(otherDataSource => otherDataSource.getName() === dataSource)!;
            if (!newDataSource) {
                throw new Error(`DataSource ${dataSource} not found in stack`);
            }
        }
        else {
            newDataSource = dataSource;
        }
        if (this.stack.some(otherDataSource => otherDataSource.getName() === newDataSource.getName())) {
            this.stack = this.stack.filter(otherDataSource => otherDataSource.getName() !== newDataSource.getName());
        }
        this.stack.unshift(newDataSource);
        this.context.globalState.update('dataSources', this.stack);
    }

    static removeDataSource(dataSource: DataSource | string): void {
        let dataSourceToRemove: DataSource;
        if (typeof dataSource === 'string') {
            dataSourceToRemove = this.stack.find(otherDataSource => otherDataSource.getName() === dataSource)!;
            if (!dataSourceToRemove) {
                throw new Error(`DataSource ${dataSource} not found in stack`);
            }
        }
        else {
            dataSourceToRemove = dataSource;
        }
        this.stack = this.stack.filter(otherDataSource => otherDataSource.getName() !== dataSourceToRemove.getName());
        this.context.globalState.update('dataSources', this.stack);
    }

    static getDataSources(): DataSource[] {
        return this.stack;
    }

    static getDataSource(name: string, updateRecent: boolean = false): DataSource | undefined {
        const dataSource = this.stack.find(dataSource => dataSource.getName() === name);
        if (dataSource && updateRecent) {
            this.updateRecentStack(dataSource);
        }
        return dataSource;
    }

    static updateRecentStack(dataSource: DataSource) {
        if (this.stack.some(otherDataSource => 
            otherDataSource.getName() === dataSource.getName() && otherDataSource.getType() === dataSource.getType())) {
            this.stack = this.stack.filter(otherDataSource => otherDataSource.getName() !== dataSource.getName());
            this.stack.unshift(dataSource);
        }
        else {
            throw new Error(`DataSource ${dataSource.getName()} not found in stack`);
        }
    }
}

export class DataSource {
    private static readonly MAX_RECONNECT_ATTEMPTS = 3;
    private static readonly RECONNECT_DELAY_MS = 2000;

    private name: string;
    private type: string;
    private pool?: Promise<odbc.Pool>;

    constructor(name: string, type: string) {
        this.name = name;
        this.type = type;
    }

    private async getPool(): Promise<odbc.Pool> {
        this.pool = this.pool ?? odbc.pool({
            connectionString: `DSN=${this.name}`,
            fetchArray: true
        });
        return this.pool;
    }

    private disposePool(): void {
        this.pool?.then(pool => pool.close());
        this.pool = undefined;
    }

    private static getUsePooling(): boolean {
        return workspace.getConfiguration('sql-anywhere-17-database-tools.connection').get<boolean>('usePooling')!;
    }

    isConnected(): boolean {
        return !DataSource.getUsePooling() || this.pool !== undefined;
    }

    private getDirectConnection(): Promise<odbc.Connection> {
        return odbc.connect({
            connectionString: `DSN=${this.name}`,
            fetchArray: true
        });
    }

    getConnection(): Promise<odbc.Connection> {
        return DataSource.getUsePooling() ? this.getPool().then(pool => pool.connect().catch(() => { throw new Error(); }))
            .catch(() => { throw new Error(); }) : this.getDirectConnection();
    }

    async getConnectionWithRetry(): Promise<odbc.Connection> {
        for (let attempt = 0; attempt < DataSource.MAX_RECONNECT_ATTEMPTS; attempt++) {
            try {
                // May need a special timeout for when this takes too long
                return await this.getConnection().catch(() => { throw new Error(); });
            } catch (error) {
                if (DataSource.getUsePooling()) {
                    this.disposePool();
                }
            }
            await new Promise(resolve => setTimeout(resolve, DataSource.RECONNECT_DELAY_MS));
        }

        throw new Error(`Failed to reconnect to datasource ${this.name} ` +
            `after ${DataSource.MAX_RECONNECT_ATTEMPTS} attempts.`);
    }

    disconnect(): Promise<void> | undefined {
        const pool = this.pool;
        this.pool = undefined;
        return pool?.then(pool => pool.close());
    }

    getName() {
        return this.name;
    }

    getType() {
        return this.type;
    }
}

export class PreparedStatement {
    private statement: odbc.Statement;
    private positions: { value: any }[];
    private parameters: Map<string, { value: any }>;

    constructor(statement: odbc.Statement, query: string) {
        this.statement = statement;
        this.positions = [];
        this.parameters = new Map<string, { parameter: string, positions: number[], value: any }>();
        query.match(/(?<=\$)\w+/gm)?.forEach(parameter => {
            let parameterData;
            if (!this.parameters.has(parameter)) {
                parameterData = { value: undefined };
                this.parameters.set(parameter, parameterData);
            }
            else {
                parameterData = this.parameters.get(parameter)!;
            }
            this.positions.push(parameterData);
        });
    }

    static create(connection: odbc.Connection, query: string): Promise<PreparedStatement> {
        return connection.createStatement().then(statement => {
            const preparedStatement = new PreparedStatement(statement, query);
            return preparedStatement.statement.prepare(query.replace(/\$\w+/gm, '?')).then(() => preparedStatement);
        });
    }

    bind(parameter: string, value: any) {
        const parameterData = this.parameters.get(parameter);
        if (!parameterData) {
            throw new Error(`Parameter ${parameter} not found in query`);
        }
        parameterData.value = value;
    }

    execute(): Promise<odbc.Result<unknown>> {
        if (Array.from(this.parameters.values()).some(parameterData => parameterData.value === undefined)) {
            throw new Error('Not all parameters are bound');
        }

        return this.statement.bind(this.positions.map(parameterData => parameterData.value)).then(
            () => this.statement.execute().then(
                result => {
                    this.statement.close();
                    return result;
                },
                err => {
                    this.statement.close();
                    throw err;
                }
            )
        );
    }
}
