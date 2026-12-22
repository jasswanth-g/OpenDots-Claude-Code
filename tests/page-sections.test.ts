import { describe, expect, it } from 'vitest';
import {
  changeSection,
  outline,
  readSection,
} from '../src/server/page-sections.js';
import { pageAccess, pageTools } from '../src/server/page-tools.js';
import { WorkspaceStore } from '../src/server/workspace.js';

const PAGE = `- Status: active
- Updated: 2026-12-15
- Tags: itc, dms

## What this is

An integration.

## Where it stands now

Waiting on UAT.

## Open

- [ ] Share the API sheet (due 2026-12-20)
  note one
- [ ] Confirm the host

## Log

**2026-12-15** Kicked off.

**2026-12-10** First call.

## Files

\`\`\`
## not a heading
\`\`\`
- sheet.xlsx
`;

describe('page sections', () => {
  it('outlines the status block and the sections, ignoring code fences', () => {
    expect(outline(PAGE).map((s) => s.section)).toEqual([
      '(top)',
      '## What this is',
      '## Where it stands now',
      '## Open',
      '## Log',
      '## Files',
    ]);
    expect(outline(PAGE)[0].chars).toBe(
      '- Status: active\n- Updated: 2026-12-15\n- Tags: itc, dms\n\n'.length,
    );
  });

  it('reads a section by name, with or without the marks, and the top block', () => {
    expect(readSection(PAGE, '## Open', 0, 5000).text).toBe(
      '## Open\n\n- [ ] Share the API sheet (due 2026-12-20)\n  note one\n- [ ] Confirm the host',
    );
    expect(readSection(PAGE, 'log', 0, 5000).text).toContain('**2026-12-10**');
    expect(readSection(PAGE, '(top)', 0, 5000).text).toBe(
      '- Status: active\n- Updated: 2026-12-15\n- Tags: itc, dms',
    );
    expect(readSection(PAGE, 'Files', 0, 5000).text).toContain(
      '## not a heading',
    );
  });

  it('reads a long section in parts', () => {
    const first = readSection(PAGE, '## Log', 0, 30);
    expect(first.text).toHaveLength(30);
    expect(first.nextOffset).toBe(30);
    const rest = readSection(PAGE, '## Log', 30, 5000);
    expect(first.text + rest.text).toBe(
      readSection(PAGE, '## Log', 0, 5000).text,
    );
    expect(rest.nextOffset).toBeUndefined();
  });

  it('names the sections when one is missing, and refuses an ambiguous name', () => {
    expect(() => readSection(PAGE, '## Nope', 0, 10)).toThrow(
      'Sections: (top), ## What this is',
    );
    expect(() => readSection('## A\n\nx\n\n## A\n\ny\n', 'A', 0, 10)).toThrow(
      '2 sections are named',
    );
  });

  it('prepends a log entry above the older ones and leaves everything else alone', () => {
    const next = changeSection(
      PAGE,
      '## Log',
      'prepend',
      '**2026-12-22** Sent the sheet.',
    );
    expect(next).toContain(
      '## Log\n\n**2026-12-22** Sent the sheet.\n\n**2026-12-15** Kicked off.',
    );
    expect(next.replace('**2026-12-22** Sent the sheet.\n\n', '')).toBe(PAGE);
  });

  it('appends a point to a list without splitting the list', () => {
    const next = changeSection(
      PAGE,
      '## Open',
      'append',
      '- [ ] Book the UAT slot',
    );
    expect(next).toContain(
      '- [ ] Confirm the host\n- [ ] Book the UAT slot\n\n## Log',
    );
    expect(readSection(next, '## Log', 0, 999)).toEqual(
      readSection(PAGE, '## Log', 0, 999),
    );
  });

  it('replaces one section and rewrites the status block', () => {
    const next = changeSection(
      PAGE,
      '## Where it stands now',
      'replace',
      'UAT passed.',
    );
    expect(next).toContain('## Where it stands now\n\nUAT passed.\n\n## Open');
    expect(next).not.toContain('Waiting on UAT');
    const top = changeSection(
      PAGE,
      '(top)',
      'replace',
      '- Status: done\n- Updated: 2026-12-22',
    );
    expect(
      top.startsWith(
        '- Status: done\n- Updated: 2026-12-22\n\n## What this is',
      ),
    ).toBe(true);
    expect(top).toContain('## Files');
  });

  it('fills an empty section and the last one, ending with one newline', () => {
    expect(changeSection('## A\n\n## B\n', 'A', 'append', 'x')).toBe(
      '## A\n\nx\n\n## B\n',
    );
    expect(changeSection('## A\n\nold\n', 'A', 'append', 'new')).toBe(
      '## A\n\nold\n\nnew\n',
    );
  });
});

// A page shaped like the Memory bank's longest one, which is too long to read
// whole through a tool.
function longPage() {
  const log = Array.from(
    { length: 700 },
    (_, i) =>
      `**2026-11-${String((i % 28) + 1).padStart(2, '0')}** Entry ${i}: ${'detail '.repeat(10)}`,
  ).join('\n\n');
  return `- Status: active\n- Updated: 2026-12-15\n\n## What this is\n\nITC.\n\n## Open\n\n- [ ] One\n\n## Log\n\n${log}\n\n## Files\n\n- a.xlsx\n`;
}

function fixture() {
  const ws = new WorkspaceStore(':memory:', 'owner');
  const dot = ws.dots()[0];
  ws.bindThread('thread', dot.id, 'Thread');
  const content = longPage();
  const page = ws.pages.create(dot.spaceId, { title: 'ITC', content });
  const access = pageAccess(ws, dot.spaceId, 'thread', () => {});
  return { ws, dot, page, content, access };
}

describe('page tools on a long page', () => {
  it('returns a long page as an outline, and a short one whole', () => {
    const { ws, dot, page, content, access } = fixture();
    expect(content.length).toBeGreaterThan(60000);
    const long = access.view(page.id, {});
    expect(long).not.toHaveProperty('content');
    expect(long).toMatchObject({ revision: 1, totalChars: content.length });
    expect(JSON.stringify(long).length).toBeLessThan(2000);
    const short = ws.pages.create(dot.spaceId, {
      title: 'Short',
      content: '## A\n\nx\n',
    });
    expect(access.view(short.id, {})).toMatchObject({
      content: '## A\n\nx\n',
      outline: [{ section: '## A' }],
    });
    ws.close();
  });

  it('reads one section in parts that fit a tool result', () => {
    const { ws, page, access } = fixture();
    const first = access.view(page.id, { section: '## Log' }) as {
      text: string;
      nextOffset?: number;
      totalChars: number;
    };
    expect(first.text.length).toBe(20000);
    expect(first.nextOffset).toBe(20000);
    const second = access.view(page.id, {
      section: '## Log',
      offset: first.nextOffset,
    }) as {
      text: string;
    };
    expect(second.text.slice(0, 40)).not.toBe(first.text.slice(0, 40));
    expect(() => access.view(page.id, { section: '## Missing' })).toThrow(
      'Sections:',
    );
    ws.close();
  });

  it('adds a log entry without the rest of the page and without a revision', () => {
    const { ws, page, content, access } = fixture();
    const result = access.editSection(page.id, {
      section: '## Log',
      mode: 'prepend',
      content: '**2026-12-22** probe',
    });
    expect(result).toMatchObject({ revision: 2 });
    expect(JSON.stringify(result).length).toBeLessThan(1000);
    const saved = ws.pages.get(page.spaceId, page.id).content;
    expect(saved.length).toBe(
      content.length + '**2026-12-22** probe\n\n'.length,
    );
    expect(saved.replace('**2026-12-22** probe\n\n', '')).toBe(content);
    ws.close();
  });

  it('needs the revision to replace, and refuses a stale one', () => {
    const { ws, page, access } = fixture();
    expect(() =>
      access.editSection(page.id, {
        section: '## Open',
        mode: 'replace',
        content: '- [ ] Two',
      }),
    ).toThrow('needs the page revision');
    access.editSection(page.id, {
      section: '## Open',
      mode: 'append',
      content: '- [ ] Two',
    });
    expect(() =>
      access.editSection(page.id, {
        section: '## Open',
        mode: 'replace',
        content: '- [ ] Three',
        expectedRevision: 1,
      }),
    ).toThrow('changed');
    expect(
      access.editSection(page.id, {
        section: '## Open',
        mode: 'replace',
        content: '- [ ] Three',
        expectedRevision: 2,
      }),
    ).toMatchObject({ revision: 3 });
    ws.close();
  });

  it('refuses to push a page past its limit, leaving it as it was', () => {
    const { ws, page, access } = fixture();
    ws.pages.editSection(page.spaceId, page.id, {
      section: '## Files',
      mode: 'append',
      content: 'x'.repeat(30000),
    });
    const before = ws.pages.get(page.spaceId, page.id);
    expect(() =>
      access.editSection(page.id, {
        section: '## Files',
        mode: 'append',
        content: 'y'.repeat(20000),
      }),
    ).toThrow('100,000 characters');
    expect(ws.pages.get(page.spaceId, page.id).revision).toBe(before.revision);
    ws.close();
  });

  it('is limited to Spaces the Dot may use, and is offered as a tool', () => {
    const { ws, dot, access } = fixture();
    const other = ws.createSpace('Other', '');
    const foreign = ws.pages.create(other.id, {
      title: 'Foreign',
      content: '## A\n\nx\n',
    });
    expect(() =>
      access.editSection(
        foreign.id,
        { section: '## A', mode: 'append', content: 'y' },
        other.id,
      ),
    ).toThrow(/access/);
    expect(() => access.view(foreign.id, {}, other.id)).toThrow(/access/);
    expect(ws.canAccessSpace(dot.id, other.id)).toBe(false);
    expect(pageTools(access).map((tool) => tool.name)).toContain(
      'edit_space_page_section',
    );
    ws.close();
  });
});
