import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TabList, TabPanel, tabForKey } from './Tabs.js';

describe('tabs', () => {
  it('moves with the arrow keys and wraps around', () => {
    expect(tabForKey('ArrowRight', 0, 3)).toBe(1);
    expect(tabForKey('ArrowRight', 2, 3)).toBe(0);
    expect(tabForKey('ArrowLeft', 0, 3)).toBe(2);
    expect(tabForKey('Home', 2, 3)).toBe(0);
    expect(tabForKey('End', 0, 3)).toBe(2);
    expect(tabForKey('a', 1, 3)).toBeNull();
    expect(tabForKey('Home', 0, 0)).toBeNull();
  });

  it('links tabs and panel, with only the active tab in the Tab order', () => {
    const html = renderToStaticMarkup(
      <>
        <TabList
          id="x"
          label="Views"
          tabs={[
            { key: 'a', label: 'A' },
            { key: 'b', label: 'B' },
          ]}
          active="b"
          onChange={() => {}}
          className=""
          tabClass={() => ''}
        />
        <TabPanel id="x" active="b">
          content
        </TabPanel>
      </>,
    );
    expect(html).toMatch(/id="x-tab-a"[^>]*aria-selected="false"[^>]*tabindex="-1"/);
    expect(html).toMatch(/id="x-tab-b"[^>]*aria-selected="true"[^>]*tabindex="0"/);
    expect(html).toContain('aria-controls="x-panel"');
    expect(html).toMatch(/id="x-panel" role="tabpanel" aria-labelledby="x-tab-b"/);
  });
});
