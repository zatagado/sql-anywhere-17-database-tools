import type { CancellationToken } from 'vscode';

// These imports belong to extension UI paths outside the standalone search.
export const ProgressLocation = undefined;
export const window = undefined;
export const Uri = undefined;

// The standalone search uses direct ODBC connections and has no VS Code workspace.
export const workspace = {
    getConfiguration: () => ({
        get: <T>(_key: string, defaultValue?: T): T | undefined => defaultValue
    })
};

export class CancellationTokenSource {
    private readonly controller = new AbortController();

    constructor() {
        const signal = this.controller.signal;
        this.token = {
            get isCancellationRequested() {
                return signal.aborted;
            },
            onCancellationRequested: listener => {
                const notify = () => listener(undefined);
                signal.addEventListener('abort', notify, { once: true });
                return { dispose: () => signal.removeEventListener('abort', notify) };
            }
        };
    }

    readonly token: CancellationToken;

    cancel(): void {
        this.controller.abort();
    }

    dispose(): void {
        this.cancel();
    }
}
