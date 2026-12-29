import test from 'node:test';
import assert from 'node:assert/strict';
import {tidy, byName, sectorGroups} from '../site/names.js';

test('company names lose SEC tags and all-capitals, and keep their own spelling', () => {
  for (const [ticker, name, want] of [
    ['DHI', 'HORTON D R INC /DE/', 'Horton D R Inc'], ['COST', 'COSTCO WHOLESALE CORP /NEW', 'Costco Wholesale Corp'],
    ['MP', 'MP Materials Corp. / DE', 'MP Materials Corp.'], ['USB', 'US BANCORP \\DE\\', 'US Bancorp'],
    ['TJX', 'TJX COMPANIES INC /DE/', 'TJX Companies Inc'], ['T', 'AT&T INC.', 'AT&T Inc.'], ['KLAC', 'KLA CORP', 'KLA Corp'],
    ['TMUS', 'T-MOBILE US, INC.', 'T-Mobile Us, Inc.'], ['TSM', 'TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD', 'Taiwan Semiconductor Manufacturing Co Ltd'],
    ['BAC', 'BANK OF AMERICA CORP /DE/', 'Bank of America Corp'], ['META', 'Meta Platforms, Inc.', 'Meta Platforms, Inc.']]) assert.equal(tidy(name, ticker), want);
});

test('the list groups by sector, Other after the named sectors, and never drops a company', () => {
  const sectors = [{id: 'shops', name: 'Retail'}, {id: 'other', name: 'Other'}, {id: 'buseq', name: 'Business Equipment'}, {id: 'utils', name: 'Utilities'}];
  const companies = [{ticker: 'WMT', name: 'Walmart Inc.', sector: {id: 'shops'}}, {ticker: 'J', name: 'JACOBS', sector: {id: 'other'}},
    {ticker: 'MSFT', name: 'MICROSOFT CORP', sector: {id: 'buseq'}}, {ticker: 'AAPL', name: 'Apple Inc.', sector: {id: 'buseq'}},
    {ticker: 'NOSIC', name: 'No Code', sector: {available: false}}, {ticker: 'ZZZ', available: false, reason: 'SEC answered 503'}];
  const g = sectorGroups(sectors, companies);
  assert.deepEqual(g.map(x => x.name), ['Business Equipment', 'Retail', 'Other', 'No sector', 'Not loaded']);
  assert.equal(g.flatMap(x => x.list).length, companies.length);
  assert.deepEqual([...companies].sort(byName).map(c => c.ticker), ['AAPL', 'J', 'MSFT', 'NOSIC', 'WMT', 'ZZZ']);
});
