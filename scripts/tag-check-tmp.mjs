// Temporary: print the filed values behind the flagged tag suggestions.
import fs from 'node:fs';
const want = {
  ORCL: ['LongTermDebtCurrent','DebtCurrent','NotesPayableCurrent','LongTermDebt','LongTermDebtNoncurrent','NotesPayable','NotesPayableNoncurrent','DebtAndCapitalLeaseObligations','DebtInstrumentCarryingAmount','FinanceLeaseLiability','CommercialPaper','ShortTermBorrowings'],
  LEN: ['Assets','Liabilities','LiabilitiesAndStockholdersEquity','StockholdersEquity','OperatingLeaseRightOfUseAsset','InterestExpense','InterestExpenseDebt','AmortizationOfDebtDiscountPremium','InterestCostsIncurred','InterestPaidNet'],
  COST: ['CommercialPaper','ShortTermBorrowings','BankOverdrafts','OtherShortTermBorrowings','LongTermDebtCurrent','DebtCurrent'],
  DHI: ['InterestExpense','InterestCostsIncurred','InterestCostsCapitalized','InterestCostsCapitalizedAdjustment','InterestPaidNet','RealEstateInventoryCapitalizedInterestCostsCostOfSales'],
  J: ['CommercialPaper','ShortTermBorrowings','LineOfCredit','ShortTermBankLoansAndNotesPayable','LongTermDebtCurrent','DebtCurrent','LongTermDebtNoncurrent'],
  META: ['InterestIncomeExpenseNonoperatingNet','InterestRevenueExpenseNet','InterestIncomeExpenseNet','InvestmentIncomeInterest','InterestExpense','InterestExpenseNonoperating','NonoperatingIncomeExpense','OtherNonoperatingIncomeExpense'],
  NVDA: ['ShortTermInvestments','MarketableSecuritiesCurrent','AvailableForSaleSecuritiesDebtSecuritiesCurrent','DebtSecuritiesCurrent','EquitySecuritiesFvNi','CashCashEquivalentsAndShortTermInvestments'],
};
for (const [t, cs] of Object.entries(want)) {
  const f = JSON.parse(fs.readFileSync(`out/${t}.json`)).facts['us-gaap'] ?? {};
  console.log(`\n===== ${t}`);
  for (const c of cs) {
    const rows = f[c]?.units?.USD;
    if (!rows) { console.log(`${c}: not filed`); continue; }
    const seen = new Map();
    for (const r of rows) { const k = `${r.start ?? ''}|${r.end}`; if (!seen.has(k) || r.filed > seen.get(k).filed) seen.set(k, r); }
    const list = [...seen.values()].filter(r => !r.start || (Date.parse(r.end) - Date.parse(r.start)) / 864e5 < 120 || (Date.parse(r.end) - Date.parse(r.start)) / 864e5 > 330)
      .sort((a, b) => a.end.localeCompare(b.end) || (a.start ?? '').localeCompare(b.start ?? '')).slice(-14);
    console.log(`${c}: ` + list.map(r => `${r.start ? r.start + '..' : ''}${r.end}=${(r.val / 1e6).toFixed(0)}M[${r.form} ${r.accn.slice(-6)}]`).join('  '));
  }
}
// LEN: every tag with a value at 2026-08-31 above $10B (where did total assets go?)
const len = JSON.parse(fs.readFileSync('out/LEN.json')).facts;
console.log('\n===== LEN big instants at 2026-08-31');
for (const [ns, cs] of Object.entries(len)) for (const [c, v] of Object.entries(cs)) for (const r of v.units?.USD ?? [])
  if (!r.start && r.end === '2026-08-31' && Math.abs(r.val) > 1e10) console.log(`${ns}:${c}=${(r.val/1e6).toFixed(0)}M ${r.form} filed ${r.filed}`);
console.log('LEN Assets ends:', [...new Set((len['us-gaap'].Assets.units.USD).map(r => r.end))].sort().slice(-6).join(' '));
// ORCL / J / COST: debt-like tags with values after 2026-01-01
for (const t of ['ORCL', 'J', 'COST']) {
  const f = JSON.parse(fs.readFileSync(`out/${t}.json`)).facts['us-gaap'];
  console.log(`\n===== ${t} debt-like tags filed for 2026`);
  for (const [c, v] of Object.entries(f)) if (/Debt|Borrow|Notes|Paper|Credit|Overdraft/.test(c))
    { const r = (v.units?.USD ?? []).filter(r => !r.start && r.end >= '2026-01-01'); if (r.length) console.log(c, [...new Set(r.map(x => `${x.end}=${(x.val/1e6).toFixed(0)}M`))].join(' ')); }
}
