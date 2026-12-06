import React, { useCallback, useEffect, useRef, useState } from 'react';

interface SplitPaneProps {
    left: React.ReactNode;
    right: React.ReactNode;
    initialLeftWidth?: number;
    minLeftWidth?: number;
    maxLeftWidth?: number;
}

export const SplitPane: React.FC<SplitPaneProps> = ({
    left,
    right,
    initialLeftWidth = 320,
    minLeftWidth = 240,
    maxLeftWidth = 540
}) => {
    const [leftWidth, setLeftWidth] = useState(initialLeftWidth);
    const [isDragging, setIsDragging] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        setIsDragging(true);
    }, []);

    useEffect(() => {
        if (!isDragging) return;

        const handleMouseMove = (e: MouseEvent) => {
            if (!containerRef.current) return;
            const rect = containerRef.current.getBoundingClientRect();
            const next = Math.min(maxLeftWidth, Math.max(minLeftWidth, e.clientX - rect.left));
            setLeftWidth(next);
        };

        const handleMouseUp = () => {
            setIsDragging(false);
        };

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDragging, minLeftWidth, maxLeftWidth]);

    return (
        <div
            ref={containerRef}
            className={`explorer-split-pane ${isDragging ? 'is-resizing' : ''}`}
        >
            <aside
                className="explorer-left-pane"
                style={{ width: `${leftWidth}px`, minWidth: `${minLeftWidth}px` }}
            >
                {left}
            </aside>
            <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Explorer Sidebar"
                className={`explorer-resizer ${isDragging ? 'active' : ''}`}
                onMouseDown={handleMouseDown}
                onDoubleClick={() => setLeftWidth(initialLeftWidth)}
                title="Drag to resize (double-click to reset)"
            />
            <section className="explorer-right-pane">{right}</section>
        </div>
    );
};
