import {
  logoDevUrl as buildLogoDevUrl,
  type LogoDevUrlOptions,
} from '@trycompai/integration-platform';

// The literal NEXT_PUBLIC_ reference lives in app source so Next.js inlines it into client bundles.
export function logoDevUrl(options: Omit<LogoDevUrlOptions, 'token'>): string {
  return buildLogoDevUrl({ ...options, token: process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN });
}
