import { BadRequestException } from '@nestjs/common';
import { evidenceFormDefinitionList } from '@trycompai/company';
import { assertAllowedEvidenceUpload } from './evidence-upload-file-type';

// Start of a real OOXML package (zip local file header, then [Content_Types].xml).
const vsdxBytes = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
  Buffer.from('[Content_Types].xml'),
]);

describe('assertAllowedEvidenceUpload', () => {
  it.each([
    'application/vnd.ms-visio.drawing.main+xml',
    'application/vnd.visio',
    'application/octet-stream',
  ])('accepts a .vsdx network diagram declared as %s', (fileType) => {
    expect(() =>
      assertAllowedEvidenceUpload({
        fileName: 'network.vsdx',
        fileType,
        fileBuffer: vsdxBytes,
      }),
    ).not.toThrow();
  });

  it('still refuses SVG', () => {
    expect(() =>
      assertAllowedEvidenceUpload({
        fileName: 'diagram.svg',
        fileType: 'image/svg+xml',
        fileBuffer: Buffer.from('<svg/>'),
      }),
    ).toThrow(BadRequestException);
  });

  it('allows every extension an evidence form field advertises', () => {
    const extensions = evidenceFormDefinitionList.flatMap((form) =>
      form.fields.flatMap((field) =>
        field.type === 'file' && field.accept
          ? field.accept.split(',').map((ext) => ext.trim())
          : [],
      ),
    );
    expect(extensions.length).toBeGreaterThan(0);
    for (const ext of extensions) {
      expect(() =>
        assertAllowedEvidenceUpload({
          fileName: `evidence${ext}`,
          fileType: 'application/octet-stream',
          fileBuffer: Buffer.from('plain bytes'),
        }),
      ).not.toThrow();
    }
  });
});
