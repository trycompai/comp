import { BadRequestException } from '@nestjs/common';

const BLOCKED_EXTENSIONS = [
  'exe',
  'bat',
  'cmd',
  'com',
  'scr',
  'msi', // Windows executables
  'js',
  'vbs',
  'vbe',
  'wsf',
  'wsh',
  'ps1', // Scripts
  'sh',
  'bash',
  'zsh', // Shell scripts
  'dll',
  'sys',
  'drv', // System files
  'app',
  'deb',
  'rpm', // Application packages
  'jar', // Java archives (can execute)
  'pif',
  'lnk',
  'cpl', // Shortcuts and control panel
  'hta',
  'reg', // HTML apps and registry
  'svg',
  'html',
  'htm',
  'xhtml',
  'shtml', // Renderable markup: stored-XSS carriers on the bucket origin
];

const BLOCKED_MIME_TYPES = [
  'application/x-msdownload', // .exe
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-sh', // Shell scripts
  'application/x-bat', // Batch files
  'text/x-sh',
  'text/x-python',
  'text/x-perl',
  'text/x-ruby',
  'application/x-httpd-php', // PHP files
  'application/x-javascript', // Executable JS (not JSON)
  'application/javascript',
  'text/javascript',
  'image/svg+xml', // SVG carries inline script
  'text/html',
  'application/xhtml+xml',
];

/** Reject executables, scripts and renderable markup at every upload path. */
export function assertAllowedUploadFileType({
  fileName,
  fileType,
}: {
  fileName: string;
  fileType: string;
}): void {
  const fileExt = fileName.split('.').pop()?.toLowerCase();
  if (fileExt && BLOCKED_EXTENSIONS.includes(fileExt)) {
    throw new BadRequestException(
      `File extension '.${fileExt}' is not allowed for security reasons`,
    );
  }

  const mimeType = fileType.split(';')[0].trim().toLowerCase();
  if (BLOCKED_MIME_TYPES.includes(mimeType)) {
    throw new BadRequestException(
      `File type '${fileType}' is not allowed for security reasons`,
    );
  }
}

// The app previews these in <img> and <iframe>, so they stay inline, but with
// a response type fixed by the key's extension instead of the stored one.
const INLINE_PREVIEW_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * Response overrides for a presigned GET of a user-uploaded object, so the
 * stored (caller-declared) Content-Type can never make the bucket origin
 * render a document or script.
 */
export function getSafeSignedUrlResponseHeaders(s3Key: string): {
  ResponseContentDisposition: string;
  ResponseContentType?: string;
} {
  const fileExt = s3Key.split('/').pop()?.split('.').pop()?.toLowerCase();
  const inlineType = fileExt ? INLINE_PREVIEW_TYPES[fileExt] : undefined;
  if (inlineType) {
    return {
      ResponseContentDisposition: 'inline',
      ResponseContentType: inlineType,
    };
  }
  return {
    ResponseContentDisposition: 'attachment',
    ResponseContentType: 'application/octet-stream',
  };
}
