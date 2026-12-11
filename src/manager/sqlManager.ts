import {
    ExtensionContext
} from "vscode";
import { Dialect } from "../providers/providers";
import dialectLoaders from 'virtual:dialects';

export enum DatabaseObjectType {
    Table = 'Tables',
    View = 'Views',
    Procedure = 'Procedures',
}

export class SqlManager {

    private static sqlDialects: Map<string, Dialect> = new Map();

    static async activate(context: ExtensionContext) {

        // dialectLoaders has one entry per *Dialect.ts file present at build time (see esbuild.js).
        const results = await Promise.allSettled(dialectLoaders.map(load => load()));
        for (const result of results) {
            if (result.status === 'rejected') {
                console.error('Failed to load SQL dialect', result.reason);
                continue;
            }
            const DialectClass = result.value.default as new () => Dialect;
            const dialect = new DialectClass();
            this.sqlDialects.set(dialect.name, dialect);
        }
    }
    static getDialectTypes(): string[] {
        return Array.from(this.sqlDialects.keys());
    }
    static getDialect(dialectType: string): Dialect {
        const dialect = this.sqlDialects.get(dialectType);
        if (dialect) {
            return dialect;
        }
        throw new Error(`SQL dialect ${dialectType} not found`);
    }
}