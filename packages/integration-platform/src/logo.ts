export interface LogoDevUrlOptions {
  domain: string;
  format?: 'png' | 'jpg' | 'webp';
  retina?: boolean;
  size?: number;
  /** Overrides the env lookup, e.g. a value the caller's bundler inlined. */
  token?: string;
}

function readLogoDevToken(): string | undefined {
  // Literal NEXT_PUBLIC_ reference so Next.js inlines it into client bundles.
  return process.env.LOGO_DEV_TOKEN || process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN || undefined;
}

/** Builds an img.logo.dev URL. The token is omitted when no env var is set. */
export function logoDevUrl({
  domain,
  format,
  retina,
  size,
  token: tokenOverride,
}: LogoDevUrlOptions): string {
  const params = new URLSearchParams();
  const token = tokenOverride || readLogoDevToken();
  if (token) params.set('token', token);
  if (size !== undefined) params.set('size', String(size));
  if (format) params.set('format', format);
  if (retina) params.set('retina', 'true');
  const query = params.toString();
  return `https://img.logo.dev/${domain}${query ? `?${query}` : ''}`;
}
