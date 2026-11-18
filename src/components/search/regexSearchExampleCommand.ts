import { commands, Disposable, ProgressLocation, window } from 'vscode';

const { runExample } = require('./regexSearchExample.js');

export function activate(): Disposable[] {
    const output = window.createOutputChannel('Regex Search V2 Example');
    let running = false;
    return [output, commands.registerCommand('sql-anywhere-17-database-tools.search.runV2Example', async () => {
        if (running) {
            output.show(true);
            return;
        }
        running = true;
        output.clear();
        output.show(true);
        try {
            await window.withProgress({
                location: ProgressLocation.Notification,
                title: 'Regex Search V2 Example: SAMMDev / LCP',
                cancellable: true
            }, async (_progress, token) => {
                await runExample((message: string) => output.appendLine(message), () => token.isCancellationRequested);
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            output.appendLine(`Regex search example failed: ${message}`);
            void window.showErrorMessage(`Regex search example failed: ${message}`);
        } finally {
            running = false;
        }
    })];
}
