import { generateCSV } from './export-generator';

describe('generateCSV formula neutralisation', () => {
  it('prefixes formula-leading question and answer cells', () => {
    const csv = generateCSV([
      { question: '=HYPERLINK("http://x","y")', answer: '+1' },
      { question: '\uFF1Dcmd', answer: '@SUM(A1)' },
      { question: 'Plain?', answer: null },
    ]);
    const lines = csv.split('\n');
    expect(lines[1]).toBe(`"1","'=HYPERLINK(""http://x"",""y"")","'+1"`);
    expect(lines[2]).toBe(`"2","'\uFF1Dcmd","'@SUM(A1)"`);
    expect(lines[3]).toBe('"3","Plain?",""');
  });
});
