import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvCell, toCsv } from '../../src/lib/csv';

test('door list download: a cell that a spreadsheet would run as a formula is kept as text', () => {
  // The four ways a formula begins.
  for (const start of ['=', '+', '-', '@']) assert.equal(csvCell(`${start}HYPERLINK("http://example.invalid")`), `"'${start}HYPERLINK(""http://example.invalid"")"`);
  assert.equal(csvCell("=cmd|' /C calc'!A0"), `"'=cmd|' /C calc'!A0"`);
  // Behind a blank, a tab, a line break or a mark nobody sees it is a formula all the same: a spreadsheet passes over those.
  for (const hidden of [' ', '   ', '\t', '\r', '\n', '\r\n', '\u00a0', '\u200b', '\ufeff', '\u0000', ' \t ']) {
    assert.equal(csvCell(`${hidden}=1+1`), `"'${hidden}=1+1"`, `behind ${JSON.stringify(hidden)}`);
    assert.equal(csvCell(`${hidden}@SUM(A1:A9)`), `"'${hidden}@SUM(A1:A9)"`, `behind ${JSON.stringify(hidden)}`);
  }
  // A tab or a line break at the very start is not left as it is, whatever follows.
  assert.equal(csvCell('\tMaya'), `"'\tMaya"`);
  assert.equal(csvCell('\rMaya'), `"'\rMaya"`);
  // The same signs as an East Asian keyboard types them in full width.
  for (const wide of ['\uff1d', '\uff0b', '\uff0d', '\uff20']) assert.equal(csvCell(`${wide}1+1`), `"'${wide}1+1"`);
});

test('door list download: names, codes and amounts that are no formula stay exactly as they are', () => {
  for (const plain of ['Maya', 'Jean-Luc', 'a=b', 'me@example.invalid', '12.50', '1800', '0.300', 'ABCD-1234', ' Maya', 'Zoë + Ana', '', ' ', "O'Neil", '7 Geocoder Lane, Stubtown']) {
    assert.equal(csvCell(plain), `"${plain}"`, JSON.stringify(plain));
  }
  // Quotes are doubled, and a line break inside a name stays inside its cell.
  assert.equal(csvCell('Maya "the DJ"'), '"Maya ""the DJ"""');
  assert.equal(csvCell('Maya\nLopez'), '"Maya\nLopez"');
});

test('door list download: rows are joined the way a spreadsheet reads them', () => {
  assert.equal(
    toCsv([
      ['Name', 'Paid', 'Currency'],
      ['=SUM(1,2)', '12.50', 'CHF'],
      ['Ana, the first', '1800', 'JPY'],
    ]),
    '"Name","Paid","Currency"\r\n"\'=SUM(1,2)","12.50","CHF"\r\n"Ana, the first","1800","JPY"',
  );
});
