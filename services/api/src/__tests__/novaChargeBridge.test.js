/* eslint-env node, jest */
/**
 * A NOVA bill's PREVIOUS BALANCE is never divided between the tenants and the owner.
 *
 * A NOVA bill prints «Ποσό πληρωμής γι' αυτόν τον μήνα» (what this bill charges) and, when
 * an earlier bill was left unpaid, «Προηγούμενο υπόλοιπο»; «Συνολικό ποσό πληρωμής» is the
 * two together. Only this month's figure is the connection's cost for the month: the
 * balance is an earlier month's cost the landlord has not paid yet, and it was already
 * charged with its own bill. The same rule as ΕΥΔΑΠ's ΜΕΡΙΚΟ ΣΥΝΟΛΟ / ΠΛΗΡΩΤΕΟ
 * (arrearsNotSplitToTenants.test.js), reached through the NOVA parser.
 *
 * INVENTED amounts and thousandths: a building of three flats, Δ1 400‰ and Δ2 350‰ let,
 * Δ3 250‰ vacant (its share is the owner's); this month 40,00 €, a previous balance of
 * 10,00 €, 50,00 € to pay.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseNovaBill } from '../managers/billparser/nova.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.resolve(HERE, rel), 'utf8');

/** The selection `confirmBills` performs before charging (billmanager.ts, the bridge call). */
const amountToCharge = (chargeableAmount, totalAmount) =>
  chargeableAmount === undefined || chargeableAmount === null
    ? Number(totalAmount)
    : Number(chargeableAmount);

/** A general-thousandths split, to the cent. */
const split = (amount, thousandths) =>
  Object.fromEntries(
    Object.entries(thousandths).map(([unit, t]) => [
      unit,
      Math.round(((amount * t) / 1000) * 100) / 100
    ])
  );
const FLATS = {
  'Δ1 (tenant)': 400,
  'Δ2 (tenant)': 350,
  'Δ3 (owner, vacant)': 250
};

const BILL = [
  'NOVA TELECOMMUNICATIONS',
  '& MEDIA ΜΟΝΟΠΡΟΣΩΠΗ Α.Ε.',
  'Ημερομηνία Έκδοσης:',
  '11/03/2026',
  'Αριθμός Σύμβασης:',
  '99900017',
  'Προηγούμενο',
  'υπόλοιπο',
  '10,00 €',
  'Ο μηνιαίος λογαριασμός μου',
  'Από 01.02.2026 έως 28.02.2026',
  'Χρέωση Παγίου',
  '30,00 €',
  'Σύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ)',
  '30,00 €',
  'Τέλη συνδρομητών',
  '2,00 €',
  'ΦΠΑ',
  '8,00 €',
  'Σύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ)',
  '40,00 €',
  'γι αυτόν τον μήνα',
  '40,00 €',
  'Συνολικό ποσό',
  'πληρωμής',
  '50,00 €',
  'εξοφλήσω έως',
  '10.04.2026'
].join('\n');

describe('a NOVA bill with a previous balance, from the parser to the shares', () => {
  const { bill } = parseNovaBill(BILL);

  it('the bill is to be PAID in full, balance included', () => {
    expect(bill.totalAmount).toBe(50);
    expect(bill.priorBalance).toBe(10);
  });

  it('only this month’s figure reaches the split', () => {
    expect(amountToCharge(bill.chargeableAmount, bill.totalAmount)).toBe(40);
  });

  it('the shares: 16,00 + 14,00 for the tenants and 10,00 for the owner — not 20 / 17,50 / 12,50', () => {
    const shares = split(
      amountToCharge(bill.chargeableAmount, bill.totalAmount),
      FLATS
    );
    expect(shares).toEqual({
      'Δ1 (tenant)': 16,
      'Δ2 (tenant)': 14,
      'Δ3 (owner, vacant)': 10
    });
    // Nothing of the 10,00 balance is in anyone's share.
    expect(Object.values(shares).reduce((s, v) => s + v, 0)).toBe(40);
  });

  it('a bill with no balance charges exactly what it costs', () => {
    const plain = parseNovaBill(
      BILL.replace('Προηγούμενο\nυπόλοιπο\n10,00 €\n', '').replace(
        'πληρωμής\n50,00 €',
        'πληρωμής\n40,00 €'
      )
    ).bill;
    expect(plain.totalAmount).toBe(40);
    expect(amountToCharge(plain.chargeableAmount, plain.totalAmount)).toBe(40);
    expect(plain.priorBalance).toBeUndefined();
  });
});

describe('the consumers carry the NOVA figure as they carry ΕΥΔΑΠ’s', () => {
  it('the parse response and the bot lane both keep chargeableAmount and the warnings', () => {
    const billmanager = read('../managers/billmanager.ts');
    const at = billmanager.indexOf('textSource: parseResult.textSource');
    const block = billmanager.slice(at, at + 900);
    expect(block).toContain('chargeableAmount: bill.chargeableAmount');
    expect(block).toContain('priorBalance: bill.priorBalance');
    expect(read('../jobs/telegramInboxScanner.ts')).toContain(
      'chargeableAmount: bill.chargeableAmount'
    );
  });

  it('the bridge splits the chargeable figure', () => {
    const billmanager = read('../managers/billmanager.ts');
    const at = billmanager.indexOf('await bridgeChargeToStatement(');
    const call = billmanager.slice(at, billmanager.indexOf(');', at));
    expect(call).toContain('amountToCharge');
  });
});
