import { type KeyboardEvent, type ReactNode, useRef } from 'react';

/** The tab a key moves to (WAI-ARIA tabs pattern), or null when the key does nothing here. */
export function tabForKey(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

const tabId = (id: string, key: string) => `${id}-tab-${key}`;
const panelId = (id: string) => `${id}-panel`;

/**
 * A row of tabs. The arrow keys, Home and End move between them; only the active tab is in the
 * Tab order. Show the content in a `TabPanel` with the same `id`.
 */
export function TabList<K extends string>({
  id,
  label,
  tabs,
  active,
  onChange,
  className,
  tabClass,
}: {
  id: string;
  label: string;
  tabs: { key: K; label: ReactNode }[];
  active: K;
  onChange: (key: K) => void;
  className: string;
  tabClass: (selected: boolean) => string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const index = tabs.findIndex((x) => x.key === active);
    const next = tabForKey(e.key, index, tabs.length);
    if (next === null) return;
    e.preventDefault();
    onChange(tabs[next]!.key);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div ref={list} role="tablist" aria-label={label} className={className} onKeyDown={onKeyDown}>
      {tabs.map((x) => (
        <button
          key={x.key}
          id={tabId(id, x.key)}
          type="button"
          role="tab"
          aria-selected={x.key === active}
          aria-controls={panelId(id)}
          tabIndex={x.key === active ? 0 : -1}
          onClick={() => onChange(x.key)}
          className={tabClass(x.key === active)}
        >
          {x.label}
        </button>
      ))}
    </div>
  );
}

/** The content of the active tab. */
export function TabPanel({
  id,
  active,
  className,
  children,
}: {
  id: string;
  active: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      id={panelId(id)}
      role="tabpanel"
      aria-labelledby={tabId(id, active)}
      tabIndex={0}
      className={className}
    >
      {children}
    </div>
  );
}
