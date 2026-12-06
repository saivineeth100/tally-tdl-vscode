import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}

if (typeof globalThis.ResizeObserver === 'undefined') {
    (globalThis as unknown as { ResizeObserver: typeof MockResizeObserver }).ResizeObserver = MockResizeObserver;
}

if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
}

if (typeof HTMLElement !== 'undefined') {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        value: 600
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        configurable: true,
        value: 800
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
        configurable: true,
        value: 600
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        value: 800
    });
    HTMLElement.prototype.getBoundingClientRect = function () {
        return {
            width: 800,
            height: 600,
            top: 0,
            left: 0,
            bottom: 600,
            right: 800,
            x: 0,
            y: 0,
            toJSON: () => {}
        } as DOMRect;
    };
}

const mockPostMessage = vi.fn();
let mockState: Record<string, unknown> = {};

Object.defineProperty(window, 'acquireVsCodeApi', {
    writable: true,
    value: () => ({
        postMessage: mockPostMessage,
        getState: () => mockState,
        setState: (next: Record<string, unknown>) => {
            mockState = next;
        }
    })
});

export { mockPostMessage };
