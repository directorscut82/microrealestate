// The window's figure «what is still unpaid when a lease is terminated», as it was on `nas`
// (63cf8d2a), copied WORD FOR WORD from webapps/landlord/src/utils/leaseArrears.js before
// «only the months that have come» changed it: leaseArrears.test.js compares the figure as it
// is now with this copy, and once every month has come the two must agree. It is a record of
// the old behaviour: do not edit it, and do not use it for anything else. (The write-off
// chain that stood beside it, nextWriteOff / writeOffUpToTermination / terminateLease, is
// gone with the browser's write-off: the server writes the debt off now.)

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const yearMonth = (term) => Math.floor(Number(term || 0) / 10000);

const figure = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

function monthsOf(rents) {
  return [...(rents || [])]
    .filter((r) => r && Number.isFinite(Number(r.term)))
    .sort((a, b) => Number(a.term) - Number(b.term))
    .map((r) => {
      // The month's own bill: its total without what it carried in. A row
      // whose total holds no figure says nothing about its bill; counted as
      // «total 0» it would read as a credit of everything it carried in.
      const total = figure(r.totalToPay);
      return {
        term: Number(r.term),
        own: total === null ? 0 : round2(total - (Number(r.balance) || 0)),
        paid: round2(Number(r.payment) || 0)
      };
    });
}

function settle(months, money = 0) {
  let available = round2(
    money + months.reduce((sum, m) => sum + m.paid + Math.max(0, -m.own), 0)
  );
  const unpaid = months.map((m) => {
    const bill = Math.max(0, m.own);
    const settled = Math.min(bill, available);
    available = round2(available - settled);
    return { term: m.term, own: m.own, unpaid: round2(bill - settled) };
  });
  return { unpaid, left: Math.max(0, available) };
}

const tally = (months) =>
  months.reduce(
    (side, m) =>
      m.unpaid > 0.005
        ? { months: side.months + 1, amount: round2(side.amount + m.unpaid) }
        : side,
    { months: 0, amount: 0 }
  );

function unpaidAtTermination(rents, cutYearMonth) {
  const months = monthsOf(rents);
  const stays = (m) =>
    cutYearMonth === null ||
    cutYearMonth === undefined ||
    yearMonth(m.term) <= cutYearMonth;
  const kept = settle(months.filter(stays));
  const dropped = settle(
    months.filter((m) => !stays(m)),
    kept.left
  );
  return { kept: tally(kept.unpaid), dropped: tally(dropped.unpaid) };
}

export { unpaidAtTermination as unpaidAtTerminationOnNas };
