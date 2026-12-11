import { DataSource } from '../manager/connectionManager';
import SQLAnywhere17Dialect from '../rest/sqlAnywhere17Dialect';
import { DatabaseObjectType } from '../shared/webviewUtils';

const SEARCH_REGEX = 'LCP';

async function main(): Promise<void> {
    const dialect = new SQLAnywhere17Dialect();
    const dataSource = new DataSource('SAMMDev', dialect.name);
    console.log(`Searching ${dataSource.getName()} for ${SEARCH_REGEX}`);
    let count = 0;
    for await (const result of dialect.searchResult.searchRegexRoutine(dataSource, SEARCH_REGEX, Object.values(DatabaseObjectType))) {
        console.log(result);
        count++;
    }
    console.log(`Provider yielded ${count} results.`);
}

void main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
