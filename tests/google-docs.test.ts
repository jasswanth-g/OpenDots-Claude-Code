import { describe, expect, it, vi } from 'vitest';
import {
  googleDocAllowed,
  googleDocList,
  googleDocTarget,
  readGoogleDoc,
} from '../src/server/google-docs.js';

const ID = '1CLz6Qn2v_xpTnKOfVOmIY2M_vATW0tiHt6nhORoG_KQ';
const LINK = `https://docs.google.com/document/d/${ID}/edit?tab=t.ps0nbzcec4rq`;
const signal = new AbortController().signal;
const redirect = (location: string) =>
  new Response(null, { status: 307, headers: { location } });
const markdown = (body: string) =>
  new Response(body, {
    headers: { 'content-type': 'text/x-markdown; charset=utf-8' },
  });
// The export first redirects to a Google content host, then serves the text.
const shared = (body: string) =>
  vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      redirect('https://doc-14-2o-docstext.googleusercontent.com/export/x'),
    )
    .mockResolvedValueOnce(markdown(body));

describe('Google Docs reader', () => {
  it('accepts only docs.google.com document links', () => {
    expect(googleDocTarget(LINK)).toEqual({ id: ID, tab: 't.ps0nbzcec4rq' });
    expect(
      googleDocTarget(`https://docs.google.com/document/u/0/d/${ID}/edit`),
    ).toEqual({ id: ID, tab: undefined });
    for (const link of [
      'not a link',
      `http://docs.google.com/document/d/${ID}/edit`,
      `https://docs.google.com.evil.test/document/d/${ID}/edit`,
      `https://docs.google.com/spreadsheets/d/${ID}/edit`,
      'https://docs.google.com/document/d/short/edit',
    ])
      expect(() => googleDocTarget(link)).toThrow('docs.google.com');
  });

  it('allows only the listed documents, in any tab or link form', () => {
    const other =
      'https://docs.google.com/document/d/1AAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit';
    const allowed = googleDocList([
      LINK,
      ` https://docs.google.com/document/d/${ID}/view `,
    ]);
    expect(allowed).toEqual([LINK]);
    expect(
      googleDocAllowed(
        allowed,
        `https://docs.google.com/document/d/${ID}/edit?tab=t.other`,
      ),
    ).toBe(true);
    expect(googleDocAllowed(allowed, other)).toBe(false);
    expect(googleDocAllowed([], LINK)).toBe(false);
    expect(() => googleDocAllowed(allowed, 'https://example.com/x')).toThrow(
      'docs.google.com',
    );
    expect(() => googleDocList([LINK, 'https://example.com/x'])).toThrow(
      'docs.google.com',
    );
  });

  it('reads a link-shared document tab as Markdown without image data', async () => {
    const transport = shared(
      '\uFEFF## **Plan**\r\n\r\nBody ![][image1]\r\n\r\n[image1]: <data:image/png;base64,AAAA>\r\n',
    );
    const doc = await readGoogleDoc({ url: LINK }, signal, transport);
    expect(String(transport.mock.calls[0]![0])).toBe(
      `https://docs.google.com/document/d/${ID}/export?format=md&tab=t.ps0nbzcec4rq`,
    );
    expect(transport.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
    expect(doc).toEqual({
      title: 'Plan',
      url: LINK,
      tab: 't.ps0nbzcec4rq',
      text: '## **Plan**\n\nBody [image]',
      totalChars: 25,
    });
  });

  it('returns a long document in parts', async () => {
    const body = 'a'.repeat(30_000);
    const first = await readGoogleDoc({ url: LINK }, signal, shared(body));
    expect(first.text).toHaveLength(24_000);
    expect(first).toMatchObject({ totalChars: 30_000, nextOffset: 24_000 });
    const rest = await readGoogleDoc(
      { url: LINK, offset: first.nextOffset },
      signal,
      shared(body),
    );
    expect(rest.text).toHaveLength(6_000);
    expect(rest.nextOffset).toBeUndefined();
  });

  it('reports a document that needs sign-in and never follows the redirect', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        redirect('https://accounts.google.com/ServiceLogin?continue=x'),
      );
    await expect(
      readGoogleDoc({ url: LINK }, signal, transport),
    ).rejects.toThrow('not shared publicly');
    expect(transport).toHaveBeenCalledTimes(1);
    for (const response of [
      new Response('', { status: 401 }),
      new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    ])
      await expect(
        readGoogleDoc(
          { url: LINK },
          signal,
          vi.fn<typeof fetch>().mockResolvedValueOnce(response),
        ),
      ).rejects.toThrow('not shared publicly');
  });

  it('reports a missing document', async () => {
    await expect(
      readGoogleDoc(
        { url: LINK },
        signal,
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(new Response('', { status: 404 })),
      ),
    ).rejects.toThrow('no document at that link');
  });
});
