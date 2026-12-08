import { getSchema } from '@tiptap/core';
import { DOMParser } from '@tiptap/pm/model';
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileAttachment } from './file-attachment';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SCRIPT_URL = 'javascript:document.title="ran"';
const HTTPS_URL = 'https://files.example.com/bucket/probe.png?X-Amz-Signature=abc';

const docWith = (attrs: Record<string, unknown>): JSONContent => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'fileAttachment', attrs }] }],
});

type Resolver = (attachmentId: string) => Promise<string | null>;

function TestEditor({ content, resolver }: { content: JSONContent; resolver?: Resolver }) {
  const editor = useEditor({
    extensions: [
      StarterKit,
      resolver ? FileAttachment.configure({ getDownloadUrl: resolver }) : FileAttachment,
    ],
    content,
    editable: false,
    immediatelyRender: true,
  });
  return <EditorContent editor={editor} />;
}

let mounted: { container: HTMLDivElement; root: Root } | null = null;

const renderEditor = async (content: JSONContent, resolver?: Resolver) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  await act(async () => {
    root.render(<TestEditor content={content} resolver={resolver} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return container;
};

afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  vi.restoreAllMocks();
});

describe('FileAttachment HTML parsing', () => {
  const parseDownloadUrl = (url: string) => {
    const schema = getSchema([StarterKit, FileAttachment]);
    const element = document.createElement('div');
    const span = document.createElement('span');
    span.setAttribute('data-type', 'file-attachment');
    span.setAttribute('data-name', 'probe.png');
    span.setAttribute('data-download-url', url);
    element.appendChild(span);
    let found: unknown;
    DOMParser.fromSchema(schema)
      .parse(element)
      .descendants((node) => {
        if (node.type.name === 'fileAttachment') found = node.attrs.downloadUrl;
      });
    return found;
  };

  it('drops a non-http(s) URL from pasted HTML', () => {
    expect(parseDownloadUrl(SCRIPT_URL)).toBe('');
  });

  it('keeps an https URL from pasted HTML', () => {
    expect(parseDownloadUrl(HTTPS_URL)).toBe(HTTPS_URL);
  });
});

describe('FileAttachmentView URL scheme check', () => {
  it('does not load or open a non-http(s) image URL from the document', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const container = await renderEditor(
      docWith({ id: '', name: 'probe.png', type: 'image/png', downloadUrl: SCRIPT_URL }),
    );

    container.querySelector<HTMLImageElement>('img[alt="probe.png"]')?.click();

    expect(container.querySelector('img[alt="probe.png"]')).toBeNull();
    expect(container.innerHTML).not.toContain('javascript:');
    expect(open).not.toHaveBeenCalled();
  });

  it('does not show a download button for a non-http(s) file URL', async () => {
    const container = await renderEditor(
      docWith({ id: '', name: 'probe.pdf', type: 'application/pdf', downloadUrl: SCRIPT_URL }),
    );

    expect(container.textContent).toContain('probe.pdf');
    expect(container.querySelector('button[title="Download file"]')).toBeNull();
  });

  it('opens a same-origin image URL without opener or referrer', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const sameOrigin = `${window.location.origin}/files/probe.png`;
    const container = await renderEditor(
      docWith({ id: '', name: 'probe.png', type: 'image/png', downloadUrl: sameOrigin }),
    );

    const img = container.querySelector<HTMLImageElement>('img[alt="probe.png"]');
    expect(img?.getAttribute('src')).toBe(sameOrigin);

    await act(async () => {
      img?.click();
    });
    expect(open).toHaveBeenCalledWith(sameOrigin, '_blank', 'noopener,noreferrer');
  });
});

describe('FileAttachmentView stored URL host check', () => {
  const ATTACKER_URL = 'https://attacker.example/phish.png';

  it('does not load, open or fetch a foreign-host URL without a resolver', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const container = await renderEditor(
      docWith({ id: '', name: 'probe.png', type: 'image/png', downloadUrl: ATTACKER_URL }),
    );

    expect(container.innerHTML).not.toContain('attacker.example');
    expect(container.querySelector('img[alt="probe.png"]')).toBeNull();
    expect(container.querySelector('button[title="Download file"]')).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores the stored URL and re-resolves from the attachment id', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const resolver = vi.fn<Resolver>().mockResolvedValue(HTTPS_URL);
    const container = await renderEditor(
      docWith({ id: 'att_1', name: 'probe.png', type: 'image/png', downloadUrl: ATTACKER_URL }),
      resolver,
    );

    expect(resolver).toHaveBeenCalledWith('att_1');
    expect(container.innerHTML).not.toContain('attacker.example');
    const img = container.querySelector<HTMLImageElement>('img[alt="probe.png"]');
    expect(img?.getAttribute('src')).toBe(HTTPS_URL);

    await act(async () => {
      img?.click();
    });
    expect(open).toHaveBeenCalledWith(HTTPS_URL, '_blank', 'noopener,noreferrer');
  });

  it('downloads a file through the resolver, not the stored URL', async () => {
    const resolver = vi.fn<Resolver>().mockResolvedValue(HTTPS_URL);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('x', { status: 200 }));
    window.URL.createObjectURL = vi.fn(() => 'blob:x');
    window.URL.revokeObjectURL = vi.fn();
    const container = await renderEditor(
      docWith({ id: 'att_2', name: 'report.pdf', type: 'application/pdf', downloadUrl: ATTACKER_URL }),
      resolver,
    );

    const button = container.querySelector<HTMLButtonElement>('button[title="Download file"]');
    expect(button).not.toBeNull();
    await act(async () => {
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(resolver).toHaveBeenCalledWith('att_2');
    expect(fetchSpy).toHaveBeenCalledWith(HTTPS_URL);
    expect(fetchSpy).not.toHaveBeenCalledWith(ATTACKER_URL);
  });
});
