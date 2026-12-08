import { BadRequestException } from '@nestjs/common';
import { validateFileContent } from '../utils/file-type-validation';

// Union of the `accept` lists the evidence-form UIs offer
// (packages/company/src/evidence-forms/definitions.ts, CompanyFormPageClient).
const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'csv',
  'xlsx',
  'xls',
  'md',
  'markdown',
  'vsdx',
]);

// Browsers send an empty type for some of the extensions above; the UI then
// declares application/octet-stream, which no browser renders.
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'image/png',
  'image/jpeg',
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/markdown',
  'text/x-markdown',
  'application/vnd.ms-visio.drawing.main+xml',
  'application/vnd.visio',
  'application/octet-stream',
]);

/**
 * Evidence files are stored with the caller's declared Content-Type, so only
 * document and image types may be declared, and the bytes must match them.
 */
export function assertAllowedEvidenceUpload({
  fileName,
  fileType,
  fileBuffer,
}: {
  fileName: string;
  fileType: string;
  fileBuffer: Buffer;
}): void {
  const extension = fileName.includes('.')
    ? fileName.split('.').pop()?.toLowerCase()
    : undefined;
  if (!extension || !ALLOWED_EXTENSIONS.has(extension)) {
    throw new BadRequestException(
      `File extension '${extension ? `.${extension}` : fileName}' is not allowed for evidence uploads`,
    );
  }

  const mimeType = fileType.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new BadRequestException(
      `File type '${fileType}' is not allowed for evidence uploads`,
    );
  }

  validateFileContent(fileBuffer, mimeType, fileName);
}
