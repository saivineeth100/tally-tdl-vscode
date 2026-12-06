import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        maxWorkers: 4,
        projects: [
            'server',
            'client',
            'webview-ui'
        ]
    }
});
