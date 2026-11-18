import { Result } from "odbc";
import { DataSource } from "../../manager/connectionManager";

export class SearchTreeRest {
    static searchKeyword(dataSource: DataSource, keyword: string): Promise<Result<unknown>> {
        return null;
    }

    static searchKeywordRegex(dataSource: DataSource, keyword: string): Promise<Result<unknown>> {
        return null;
    }
}