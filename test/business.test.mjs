import test from 'node:test';
import assert from 'node:assert/strict';
import {htmlToBlocks, extractItem1, describe} from '../lib/business.mjs';

const para = (n, w = 'word') => `<p>${Array.from({length: n}, (_, i) => `${w}${i}`).join(' ')}.</p>`;
const html = `<html><head><title>x</title></head><body>
<div style="display:none"><ix:header><ix:hidden>secret 123</ix:hidden></ix:header></div>
<table><tr><td>Item 1.</td><td>Business</td><td>1</td></tr><tr><td>Item 1A.</td><td>Risk Factors</td><td>5</td></tr></table>
<p>Example Corp | 2026 Form 10-K | 1</p>
<div><span>PART I</span></div>
<div><span style="font-weight:700">Item 1.</span></div><div><span style="font-weight:700">Business</span></div>
<p>Company Background</p>
<p>This report contains forward-looking statements within the meaning of the Private Securities Litigation Reform Act, which involve risks and uncertainties.</p>
<p>The Company designs, manufactures and markets things&#160;&amp; services, and sells them to people around the world through its stores &#8212; online and in person.</p>
${para(150, 'alpha')}<div>ITEM 1. BUSINESS</div>${para(150, 'beta')}${para(150, 'gamma')}
<p>Example Corp | 2026 Form 10-K | 2</p>
<div>Item 1A. Risk Factors</div>${para(400, 'risk')}
</body></html>`;

test('turns filing HTML into text blocks without the hidden XBRL header', () => {
  const b = htmlToBlocks(html);
  assert.ok(!b.some(x => x.includes('secret')));
  assert.ok(b.includes('Item 1. Business 1'));
  assert.ok(b.some(x => x.includes('things & services') && x.includes('— online')));
});

test('quotes the first paragraphs of Item 1, not the table of contents', () => {
  const r = extractItem1(htmlToBlocks(html));
  assert.equal(r.available, true, r.reason);
  assert.equal(r.heading, 'Item 1. Business');
  assert.match(r.paragraphs[0], /^The Company designs/);
  assert.equal(r.paragraphs.length, 4);   // whole paragraphs until at least 350 words are quoted
  assert.ok(!r.paragraphs.some(p => /Form 10-K|risk/.test(p)));
  assert.ok(r.words_in_item > 450); assert.equal(r.complete, false);
});

test('handles "Items 1 and 2" and says why when there is no Item 1', () => {
  const r = extractItem1(htmlToBlocks(`<p>Items 1 and 2. Business and Properties</p>${para(120)}<p>Item 3. Legal Proceedings</p>`));
  assert.equal(r.available, true, r.reason);
  assert.match(extractItem1(htmlToBlocks('<p>Annual report</p>')).reason, /No "Item 1. Business"/);
  assert.match(extractItem1(htmlToBlocks('<p>Item 1. Business</p><p>See the Annual Report to Shareholders, incorporated by reference.</p><p>Item 1A. Risk Factors</p>')).reason, /points to other pages/);
});

test('description block: SEC industry, address and the labeled quote with its filing', () => {
  const profile = {sic: 3571, sic_description: 'Electronic Computers', addresses: {business: {street1: 'One Example Way', city: 'Cupertino', stateOrCountry: 'CA', zipCode: '95014'}}, phone: '(408) 996-1010', website: '', source: {publisher: 'SEC'}};
  const d = describe(profile, {available: true, html, source: {form: '10-K', filed: '2026-10-30', url: 'u'}});
  assert.equal(d.address, 'One Example Way · Cupertino, CA · 95014');
  assert.equal(d.website, undefined);
  assert.match(d.item1.label, /own words/); assert.equal(d.item1.source.form, '10-K');
  assert.equal(describe(profile, {available: false, reason: 'No 10-K'}).item1.reason, 'No 10-K');
});
