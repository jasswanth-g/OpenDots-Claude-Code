import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatTranscript } from '../src/client/ChatTranscript';

describe('chat tables', () => {
  it('draws a markdown table as a table', () => {
    const html = renderToStaticMarkup(
      <ChatTranscript
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            content: '| Field | on_status |\n|---|---|\n| order.id | Yes |',
          },
        ]}
        calls={[]}
      />,
    );
    expect(html).toContain('<table>');
    expect(html).toContain('<th>Field</th>');
    expect(html).toContain('<td>Yes</td>');
  });
});
