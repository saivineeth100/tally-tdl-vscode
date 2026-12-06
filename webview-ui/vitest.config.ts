import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
    resolve: {
        alias: {
            'tally-tdl-shared': path.resolve(__dirname, '../shared/src/index.ts')
        }
    },
    test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: ['./src/__tests__/setup.ts'],
        include: ['src/__tests__/**/*.test.{ts,tsx}'],
        exclude: ['dist/**', 'node_modules/**']
    }
});
