// Reading and changing one `##` section of a Markdown page, so a long page
// never has to be read or written back whole. The Memory bank's pages share
// a shape: a status block at the top, then sections such as ## Open, ## Log.

const TOP = '(top)';
export type SectionMode = 'replace' | 'append' | 'prepend';

export class SectionError extends Error {}

interface Heading {
  level: number;
  text: string;
  start: number;
  bodyStart: number;
}

const normal = (text: string) =>
  text
    .replace(/^#+\s*/, '')
    .replace(/\s*#*\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

// Headings outside code fences, with where each line starts and ends.
function headings(content: string): Heading[] {
  const found: Heading[] = [];
  let fence = false;
  let start = 0;
  for (const line of content.split('\n')) {
    const next = start + line.length + 1;
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence) {
      const match = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
      if (match)
        found.push({
          level: match[1].length,
          text: match[2].trim(),
          start,
          bodyStart: Math.min(next, content.length),
        });
    }
    start = next;
  }
  return found;
}

export interface SectionInfo {
  section: string;
  chars: number;
}

export function outline(content: string): SectionInfo[] {
  const all = headings(content);
  const spans = [
    { section: TOP, chars: (all[0]?.start ?? content.length) as number },
    ...all.map((heading, index) => {
      const end = all.find(
        (later, after) => after > index && later.level <= heading.level,
      )?.start;
      return {
        section: `${'#'.repeat(heading.level)} ${heading.text}`,
        chars: (end ?? content.length) - heading.start,
      };
    }),
  ];
  return spans.filter((span) => span.section !== TOP || span.chars > 0);
}

function span(content: string, section: string) {
  const all = headings(content);
  if (['', TOP, 'top'].includes(section.trim().toLowerCase()))
    return { start: 0, bodyStart: 0, end: all[0]?.start ?? content.length };
  const wanted = normal(section);
  const matches = all.filter((heading) => normal(heading.text) === wanted);
  if (!matches.length)
    throw new SectionError(
      `No section "${section}". Sections: ${outline(content)
        .map((item) => item.section)
        .join(', ')}.`,
    );
  if (matches.length > 1)
    throw new SectionError(
      `${matches.length} sections are named "${section}". Name one with its # marks, such as "## Log".`,
    );
  const heading = matches[0];
  const end = all.find(
    (later) => later.start > heading.start && later.level <= heading.level,
  )?.start;
  return {
    start: heading.start,
    bodyStart: heading.bodyStart,
    end: end ?? content.length,
  };
}

// A slice of one section's text (its heading line included), for long ones.
export function readSection(
  content: string,
  section: string,
  offset: number,
  limit: number,
) {
  const found = span(content, section);
  const text = content.slice(found.start, found.end).replace(/\s+$/, '');
  return {
    text: text.slice(offset, offset + limit),
    totalChars: text.length,
    ...(offset + limit < text.length ? { nextOffset: offset + limit } : {}),
  };
}

const item = /^\s*([-*+]|\d+[.)])\s/;
const join = (first: string, second: string) =>
  item.test(first.split('\n').at(-1)!) && item.test(second.split('\n')[0])
    ? `${first}\n${second}`
    : `${first}\n\n${second}`;

export function changeSection(
  content: string,
  section: string,
  mode: SectionMode,
  text: string,
) {
  const found = span(content, section);
  // Only blank lines are trimmed, so a line's own spacing is never touched.
  const blankEnd = /(\r?\n[ \t]*)+$/;
  const add = text.replace(/^(\s*\n)+/, '').replace(blankEnd, '');
  const current = content
    .slice(found.bodyStart, found.end)
    .replace(/^(\s*\n)+/, '')
    .replace(blankEnd, '');
  const body =
    mode === 'replace' || !current
      ? add
      : mode === 'prepend'
        ? join(add, current)
        : join(current, add);
  const after = content.slice(found.end);
  // One blank line under the heading and before the next one.
  return `${content.slice(0, found.bodyStart)}${found.start === found.bodyStart ? '' : '\n'}${body}${body ? (after ? '\n\n' : '\n') : after ? '\n' : ''}${after}`;
}

// Longer pages are read a section at a time: a tool result of about this size
// reaches the model whole, while a page of 80,000 characters does not.
const READ_CHARS = 20000;

// What a reader gets for a page: a short page whole, with its outline; a long
// one as its outline alone, or one section of it (in parts, if that is long).
export function viewContent(
  content: string,
  options: { section?: string; offset?: number },
) {
  if (options.section !== undefined)
    return {
      section: options.section,
      ...readSection(content, options.section, options.offset ?? 0, READ_CHARS),
    };
  const sections = outline(content);
  if (content.length <= READ_CHARS) return { content, outline: sections };
  return {
    totalChars: content.length,
    outline: sections,
    note: `This page is ${content.length} characters, too long to return whole. Read one section with the section argument, such as "## Open".`,
  };
}
