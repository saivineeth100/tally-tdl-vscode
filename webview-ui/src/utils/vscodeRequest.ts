import { vscode } from './vscode';

export function sendWebviewRequest<T = any>(
    command: string,
    resultEventName: string,
    payload: Record<string, any> = {},
    timeoutMs = 15000
): Promise<T> {
    const reqId = `req_${Math.random().toString(36).substring(2, 10)}`;
    return new Promise<T>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;

        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (!detail || (detail.reqId && detail.reqId !== reqId)) return;
            window.removeEventListener(resultEventName, handler);
            if (timer) clearTimeout(timer);
            resolve((detail.data ?? detail) as T);
        };

        window.addEventListener(resultEventName, handler);

        timer = setTimeout(() => {
            window.removeEventListener(resultEventName, handler);
            reject(new Error(`Webview request ${command} timed out`));
        }, timeoutMs);

        vscode.postMessage({
            command,
            reqId,
            ...payload
        });
    });
}
