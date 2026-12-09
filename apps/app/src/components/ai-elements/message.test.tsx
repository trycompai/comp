import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MessageResponse } from './message';

describe('MessageResponse images', () => {
  it('renders no img for a remote image reference', async () => {
    const { container, findByText } = render(
      <MessageResponse>{'Done. ![leak](https://evil.example/a.png?d=secret)'}</MessageResponse>,
    );
    await findByText(/Done\./);
    expect(container.querySelector('img[src*="evil.example"]')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('never loads a protocol-relative image from another host', async () => {
    const { container, findByText } = render(
      <MessageResponse>{'Hi ![x](//evil.example/a.png)'}</MessageResponse>,
    );
    await findByText(/Hi/);
    expect(container.innerHTML).not.toContain('evil.example');
  });

  it('keeps links working', async () => {
    const { findByText } = render(
      <MessageResponse>{'See [docs](https://trycomp.ai/docs)'}</MessageResponse>,
    );
    expect(await findByText('docs')).toBeTruthy();
  });
});
