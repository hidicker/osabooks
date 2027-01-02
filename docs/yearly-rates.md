# Rates to update each year

Tax and payroll figures roll over on three annual dates across the countries
OsaBooks supports, plus quarterly and Budget updates:

| Country | Rollover date | Year naming | Rollover guard |
| --- | --- | --- | --- |
| United States | **1 January** | Calendar year (`2027`) | `packages/core/test/yearly-rates.test.js` |
| New Zealand | **1 April** | Year ending 31 March (`2028` = 2027–28) | `packages/core/test/yearly-rates.test.js` (+ `yearly-rates-pro.test.js` in Pro) |
| Australia | **1 July** | Year ending 30 June (`2027` = 2026–27) | `packages/core/test/yearly-rates.test.js` |

OsaBooks holds statutory figures in year-keyed tables so a missing period fails
loudly instead of silently reusing last year's rates. When a rollover test fails
(or ahead of each rollover date), work through the country checklist below.

---

## New Zealand (1 April)

### Income tax and the IR3 — `packages/core/src/rental-schedules.ts`

- `INCOME_TAX`: the bands. Legislated with no end date, so usually a copy of
  last year's row; check no Budget changed them.
- `EARNER_LEVY`: rate (including GST) and maximum liable earnings, from IRD's
  "ACC earners' levy rates" page. IRD publishes the next year's in advance.
- `IETC`: from IRD's independent earner tax credit page.
- `residentialInterestDeductible`: only if the interest limitation rules change.

### Payroll — `packages/core/src/payroll.ts`

- `RATES`: levy, levy ceiling, maximum levy and the KiwiSaver default rate
  (3.5% for FY2027 and FY2028; 4% for paydays from 1 April 2028).
- Download IRD's *Payroll Calculations & Business Rules Specification* and
  *Payday software developers' casebook* for the year (IRD's digital service
  providers pages). Re-run the casebook figures in `test/payroll.test.js`
  against the new year's scenario 3.1 and 3.6 tables.
- Check the *Payday Filing File Upload Specification*: if the HEI2 or DEI
  layout changes, `generatePaydayFilingCsv` changes with it.
- Student loan threshold ($24,128, frozen indefinitely), ESCT bands and the
  secondary rates: change only if the specification does.

### Vehicles & donations — `packages/core/src/year-end-adjustments.ts`, `donation-receipts.ts`

- `KILOMETRE_RATES`: IRD publishes each year's kilometre rates after the year
  ends (the 2025-26 rates came out on 2 June 2026). Add the row then. Both the
  vehicle private-use adjustment and the trips to the rentals
  (`packages/core/src/vehicle-trips.ts`) read them; until a year's row is added,
  its trips are recorded but claim nothing.
- `donation-receipts.ts`: check receipt guidance notes (from 1 April 2027,
  individual donation tax credits are capped at the lesser of $100,000 or
  taxable income under the *Taxation (Budget Measures) Act 2026*).

### Pro-only NZ modules (`osabooks-pro`)

Guarded by `packages/core/test/yearly-rates-pro.test.js`:

- **FBT prescribed interest rate (`packages/core/src/dividends-fbt.ts`)**:
  IRD reviews the prescribed interest rate for low-interest employment-related
  loans **quarterly** (1 Jan, 1 Apr, 1 Jul, 1 Oct). Append each new quarter to
  `PRESCRIBED_INTEREST_RATES` and update `DEFAULT_PRESCRIBED_INTEREST_RATE`
  (6.32% from 1 January 2027). `fbtPeriodDays()` handles leap years (366 days
  for FY2028) automatically.
- **Working for Families & Best Start (`packages/core/src/ir3-extras.ts`)**:
  - `wfftcRatesFor(taxYear)`: check IRD's annual 1 April payment-rates page for
    Family Tax Credit, In-Work Tax Credit (FY2027's temporary $7,670 IWTC
    reverts to $5,070 in FY2028), abatement threshold ($44,900), and abatement
    rate (27.5%).
  - `bestStartRateFor(taxYear)` & `bestStartCredit()`: check the annual per-child
    rate ($4,041 from 1 April 2026) and Year-1 income-testing rules ($79,000 /
    21% for children born on or after 1 April 2026).
  - `studentLoanThreshold(taxYear)`: keep aligned with `payroll.ts`.
- **UOMI comments (`packages/core/src/provisional-tax.ts`)**: check IRD's UOMI
  debit/credit rates (8.97% / 2.25% from 16 January 2026).

### Pending NZ legislation to monitor (do not implement until Royal Assent)

1. **FBT motor vehicle simplification** (*Taxation (Annual Rates for 2026–27,
   FBT Simplification, Foreign Investment Funds, and Remedial Measures) Bill*,
   introduced September 2026, proposed effective 1 April 2027): would replace
   the 20% cost / 36% tax-value day-counting model in `dividends-fbt.ts` and
   `apps/web/src/daily/dividends-fbt-page.ts` with a 6-category model (22.8%
   petrol/diesel, 19.6% hybrid, 17.0% EV).
2. **Not-for-profit income deduction (s DV 8)** (in the same omnibus tax bill,
   proposed for the 2027–28 income year): would raise the $1,000 deduction to a
   targeted $10,000 threshold in `ir9.ts`, `non-profit.ts`, `ir9-page.ts`, and
   `non-profit-panel.ts`.
3. *Employment Leave Act 2026* (Royal Assent 6 August 2026): does not commence
   until **6 August 2028**; Holidays Act 2003 remains in force in `leave.ts`
   until then.

---

## Australia (1 July)

### Payroll & super — `packages/core/src/au-payroll.ts`

- `SCHEDULE_1`: ATO weekly PAYG withholding coefficients (published mid-June).
  The current row is intentionally bounded at `to: "2027-06-30"` because the
  enacted 14% resident bracket starts on 1 July 2027; add the 2027–28 row and
  advance the `payDate > "2027-06-30"` guard in `auPaygEstimate` (and the guard
  date in `yearly-rates.test.js`) once the ATO publishes the 2027–28 statement
  of formulas.
- `SCHEDULE_8` and `STUDY_LOAN_BY_YEAR`: ATO HELP / study and training support
  loan marginal thresholds and weekly withholding coefficients, indexed each
  1 July (currently held through `2027-06-30`).
- `SUPER_BY_YEAR` & `superNotHeld`: SG rate is 12% by law; update the annual
  qualifying-earnings maximum contribution base ($270,830 in 2026–27) and the
  `to` / `superNotHeld` bound once the ATO publishes 2027–28 indexation.

### Individual tax, Medicare & thresholds — `packages/core/src/au-tax.ts`, `books-check.ts`

- `RESIDENT_RATES`: currently held through FY2028 (15% in 2026–27, 14% in
  2027–28); `auLowIncomeOffset` is held through 2028.
- `MEDICARE_LOW_INCOME`: **monitor the May 2027 Federal Budget** (Budget Paper
  No. 2) for the FY2026–27 (`2027`) single Medicare levy low-income threshold.
  Until enacted, `medicareThresholdFor(2027)` falls back to FY2025–26's $28,011.
- `books-check.ts`: confirm GST registration thresholds ($75,000 general;
  $150,000 nonprofit) and instant asset write-off ($20,000 for business
  entities from 1 July 2026; $300 personal/residential).

---

## United States (1 January)

### Payroll — `packages/core/src/us-payroll.ts`

- `US_PAYROLL_TABLE_YEAR` & `US_PAYROLL_TABLE_YEARS`: append the new calendar
  year once all federal and modelled state tables are added.
- **Federal**: add the new year's IRS Publication 15-T Worksheet 1A Standard
  and Step 2 tables (`FEDERAL_STANDARD_BY_YEAR`, `FEDERAL_STEP2_BY_YEAR`) and
  the SSA OASDI wage base (`SS_WAGE_BASE`, $192,300 in 2027).
- **California**: EDD DE 44 Method B tables, standard deduction, exemption
  allowance, low-income exemption, and SDI rate (1.4% in 2027).
- **New York**: `NYS-50-T-NYS` withholding tables, UI wage base ($18,600 in
  2027), and PFL rate/annual cap (0.452% / $451.81 in 2027).
- **FUTA credit reduction (`futaRateFor`)**: check the US Department of Labor's
  November determination for any credit-reduction states (e.g. California's
  2.1% net rate for 2026) and update the helper copy in `us-payroll-runs.ts`.

### Federal tax & forms — `packages/core/src/us-tax.ts`

- `SS_WAGE_BASE`: keep in sync with `us-payroll.ts` for Schedule SE.
- `SINGLE`: standard deduction and ordinary brackets from the annual IRS
  inflation-adjustment Revenue Procedure (Rev. Proc. 2026-35 for 2027).
- `QBI_THRESHOLD` & `QBI_MINIMUM`: § 199A single threshold ($208,300 in 2027)
  and § 199A(i) minimum active QBI deduction ($415 on QBI >= $1,030 in 2027).
- `nec1099Threshold`: inflation-indexed from 2027 ($2,100 in 2027).
- Review year-specific guidance copy in `apps/web/src/daily/country-reports.ts`
  and `apps/web/src/tutorials/lessons.ts`.

---

## After updating

Run the full build, web typecheck, and test suite before deploying:

```sh
npm run build
npx tsc -p apps/web/tsconfig.json --noEmit
npm test
```
