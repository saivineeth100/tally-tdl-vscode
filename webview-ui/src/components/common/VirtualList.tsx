import React, { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

interface VirtualListProps<T> {
    items: T[];
    estimateSize?: number;
    height?: number | string;
    className?: string;
    overscan?: number;
    getItemKey?: (item: T, index: number) => string | number;
    renderItem: (item: T, index: number) => React.ReactNode;
    emptyState?: React.ReactNode;
}

export function VirtualList<T>({
    items,
    estimateSize = 40,
    height = '100%',
    className,
    overscan = 8,
    getItemKey,
    renderItem,
    emptyState
}: VirtualListProps<T>) {
    const parentRef = useRef<HTMLDivElement>(null);

    const virtualizer = useVirtualizer({
        count: items.length,
        getScrollElement: () => parentRef.current,
        estimateSize: () => estimateSize,
        overscan,
        initialRect: { width: 320, height: typeof height === 'number' ? height : 520 },
        getItemKey: getItemKey ? index => getItemKey(items[index], index) : undefined
    });

    const resolvedHeight = typeof height === 'number' ? `${height}px` : height;

    if (items.length === 0 && emptyState) {
        return (
            <div
                className={className}
                style={{
                    height: resolvedHeight,
                    minHeight: 0,
                    width: '100%',
                    overflow: 'auto',
                    boxSizing: 'border-box'
                }}
            >
                {emptyState}
            </div>
        );
    }

    const virtualItems = virtualizer.getVirtualItems();

    return (
        <div
            ref={parentRef}
            className={className}
            style={{
                height: resolvedHeight,
                minHeight: 0,
                width: '100%',
                overflowY: 'auto',
                overflowX: 'hidden',
                position: 'relative',
                boxSizing: 'border-box'
            }}
        >
            <div
                style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                    boxSizing: 'border-box'
                }}
            >
                {virtualItems.map(virtualRow => (
                    <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        ref={virtualizer.measureElement}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            minWidth: 0,
                            boxSizing: 'border-box',
                            transform: `translateY(${virtualRow.start}px)`
                        }}
                    >
                        {renderItem(items[virtualRow.index], virtualRow.index)}
                    </div>
                ))}
            </div>
        </div>
    );
}
