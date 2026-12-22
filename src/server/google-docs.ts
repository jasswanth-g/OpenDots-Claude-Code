// Reads a Google Doc that is shared as "Anyone with the link", through
// Google's own export endpoint. No Google account, key or OAuth is involved:
// a document that needs sign-in is reported as not shared, never read.

const PAGE_CHARS = 24_000;
const MAX_BYTES = 8_000_000;
const MAX_REDIRECTS = 5;

export interface GoogleDocPage {
  title: string;
  url: string;
  tab?: string;
  text: string;
  totalChars: number;
  // Present when there is more: pass it back as `offset` to keep reading.
  nextOffset?: number;
}

const NOT_SHARED =
  'This Google Doc is not shared publicly. Ask the owner to set General access to "Anyone with the link", or paste the content here.';

export function googleDocTarget(link: string) {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new Error('Provide a docs.google.com document link.');
  }
  const id =
    /^\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,100})(?:\/|$)/.exec(
      url.pathname,
    )?.[1];
  if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || !id)
    throw new Error(
      'Provide a docs.google.com document link, like https://docs.google.com/document/d/…/edit.',
    );
  const tab = url.searchParams.get('tab') ?? undefined;
  return {
    id,
    tab: tab && /^t\.[A-Za-z0-9_-]{1,64}$/.test(tab) ? tab : undefined,
  };
}

// The export answers with a redirect to a Google content host. Anything
// else, such as the sign-in page, means the document is not public.
const allowedHost = (hostname: string) =>
  hostname === 'docs.google.com' || hostname.endsWith('.googleusercontent.com');

async function exportMarkdown(
  id: string,
  tab: string | undefined,
  signal: AbortSignal,
  transport: typeof fetch,
) {
  let url = new URL(`https://docs.google.com/document/d/${id}/export`);
  url.searchParams.set('format', 'md');
  if (tab) url.searchParams.set('tab', tab);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await transport(url, { redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) break;
      url = new URL(location, url);
      if (url.protocol !== 'https:' || !allowedHost(url.hostname))
        throw new Error(NOT_SHARED);
      continue;
    }
    if ([401, 403].includes(response.status)) throw new Error(NOT_SHARED);
    if (response.status === 404)
      throw new Error('Google Docs has no document at that link.');
    if (!response.ok)
      throw new Error(`Google Docs returned HTTP ${response.status}.`);
    // A public document exports as text; an HTML answer is a sign-in or
    // error page.
    if (
      !/^text\/(x-markdown|markdown|plain)/.test(
        response.headers.get('content-type') ?? '',
      )
    ) {
      await response.body?.cancel();
      throw new Error(NOT_SHARED);
    }
    return bounded(response);
  }
  throw new Error('Google Docs redirected too many times.');
}

async function bounded(response: Response) {
  if (!response.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error('This Google Doc is too large to read.');
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

// Embedded pictures arrive as base64 reference definitions, which are large
// and of no use to the model.
const clean = (markdown: string) =>
  markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/^\[image\d+\]: <data:[^>\n]*>\n?/gm, '')
    .replace(/!\[\]\[image\d+\]/g, '[image]')
    .trim();

const titleOf = (text: string) =>
  (text
    .split('\n')
    .find((line) => line.trim())
    ?.replace(/^#+\s*/, '')
    .replace(/[*_\\]/g, '')
    .trim()
    .slice(0, 120) ??
    '') ||
  'Google Doc';

const googleDocLink = (target: { id: string; tab?: string }) =>
  `https://docs.google.com/document/d/${target.id}/edit${target.tab ? `?tab=${target.tab}` : ''}`;

// The owner's list for one Dot: canonical links, one per document.
export function googleDocList(links: string[]) {
  const byId = new Map<string, string>();
  for (const link of links) {
    const target = googleDocTarget(link.trim());
    if (!byId.has(target.id)) byId.set(target.id, googleDocLink(target));
  }
  return [...byId.values()];
}

export const googleDocAllowed = (allowed: string[], link: string) => {
  const { id } = googleDocTarget(link);
  return allowed.some((item) => googleDocTarget(item).id === id);
};

export async function readGoogleDoc(
  input: { url: string; tab?: string; offset?: number },
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<GoogleDocPage> {
  const target = googleDocTarget(input.url);
  const tab = input.tab ?? target.tab;
  const text = clean(await exportMarkdown(target.id, tab, signal, transport));
  const offset = Math.min(input.offset ?? 0, text.length);
  const end = Math.min(offset + PAGE_CHARS, text.length);
  return {
    title: titleOf(text),
    url: googleDocLink({ id: target.id, tab }),
    ...(tab ? { tab } : {}),
    text: text.slice(offset, end),
    totalChars: text.length,
    ...(end < text.length ? { nextOffset: end } : {}),
  };
}
