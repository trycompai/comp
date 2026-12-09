import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';

async function buildWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Questions');
  sheet.getCell('A1').value = 'Question';
  sheet.getCell('B1').value = 'Answer';
  sheet.getCell('A2').value = 'Do you encrypt data at rest?';
  sheet.getCell('B2').value = 'Yes';
  const data = await workbook.xlsx.writeBuffer();
  return Buffer.from(data);
}

describe('exceljs streaming workbook reader', () => {
  it('reads back the rows of a written workbook', async () => {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(
      Readable.from(await buildWorkbook()),
      { sharedStrings: 'cache', worksheets: 'emit' },
    );

    const rows: unknown[][] = [];
    for await (const worksheet of reader) {
      for await (const row of worksheet) {
        rows.push(row.values as unknown[]);
      }
    }

    expect(rows).toEqual([
      [undefined, 'Question', 'Answer'],
      [undefined, 'Do you encrypt data at rest?', 'Yes'],
    ]);
  });
});
