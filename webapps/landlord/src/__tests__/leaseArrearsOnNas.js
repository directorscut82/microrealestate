import {
  recordedAfterTermination,
  unpaidByMonth,
  writeOffRequest
} from '../utils/leaseArrears';

// The write-off chain as it was on `nas` (63cf8d2a), copied WORD FOR WORD from
// webapps/landlord/src/utils/leaseArrears.js before «only the months that have come»
// changed it: leaseArrears.test.js runs the chain as it is now against this copy, and
// for a termination date that is not in the future the two must send the same requests.
// It is a record of the old behaviour: do not edit it, and do not use it for anything else.
// (`unpaidByMonth`, `recordedAfterTermination` and `writeOffRequest` were not touched by
// that change and are the ones in the module.)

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

// The rows that stay on the ledger when the lease ends in `cutYearMonth`.
const keptRows = (rents, cutYearMonth) =>
  (rents || []).filter((r) => r && yearMonth(r.term) <= cutYearMonth);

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

function nextWriteOff(rents, cutYearMonth, done) {
  const kept = unpaidByMonth(keptRows(rents, cutYearMonth));
  const next = kept.find((m) => !done.has(m.term) && m.unpaid > 0.005);
  if (!next) return null;
  const leftBehind = kept
    .filter((m) => done.has(m.term))
    .reduce((sum, m) => sum + m.unpaid, 0);
  const row = (rents || []).find((r) => Number(r?.term) === next.term);
  const stillShown = Math.max(
    0,
    (Number(row?.totalToPay) || 0) - (Number(row?.payment) || 0)
  );
  return {
    term: next.term,
    amount: round2(Math.min(stillShown, next.unpaid + leftBehind))
  };
}

async function writeOffUpToTermination({
  cutYearMonth,
  readLedger,
  record,
  tenantId,
  note
}) {
  const done = new Set();
  const written = [];
  for (;;) {
    const rows = (await readLedger()) || [];
    if (recordedAfterTermination(rows, cutYearMonth)) break;
    const next = nextWriteOff(rows, cutYearMonth, done);
    if (!next) break;
    done.add(next.term);
    if (next.amount <= 0.005) continue;
    const row = rows.find((r) => Number(r?.term) === next.term);
    await record(writeOffRequest(row, next.amount, { tenantId, note }));
    written.push(next.term);
  }
  return written;
}

async function terminateLease({
  tenant,
  writeOff,
  cutYearMonth,
  note,
  memory,
  io
}) {
  // The version of the copy the window holds; null when the copy names none.
  const held = figure(tenant.__v);
  const remembered =
    memory.wroteOffFor === tenant._id ? figure(memory.version) : null;
  // The version this window knows the tenant at: the newer of the copy it holds
  // and what its own write-offs left.
  let known = held;
  if (remembered !== null && (held === null || remembered > held)) {
    known = remembered;
  }
  try {
    if (writeOff) {
      await writeOffUpToTermination({
        cutYearMonth,
        tenantId: tenant._id,
        note,
        readLedger: async () => (await io.readLedger())?.rents || [],
        record: async ({ term, payment }) => {
          const saved = await io.record({
            term,
            payment: known === null ? payment : { ...payment, __v: known }
          });
          const left = figure(saved?._tenantVersion);
          if (left === null) {
            // Nothing more can be sent safely: not the next month, not the
            // termination. The ledger is as the server left it.
            memory.wroteOffFor = null;
            memory.version = null;
            throw new Error(
              'The write-off was sent, but its answer does not name the version it left the tenant at.'
            );
          }
          known = left;
          memory.wroteOffFor = tenant._id;
          memory.version = left;
          return saved;
        }
      });
    }
    return await io.terminate(
      known !== null && known !== held ? { ...tenant, __v: known } : tenant
    );
  } catch (error) {
    if (error?.response?.status === 409) {
      memory.wroteOffFor = null;
      memory.version = null;
    }
    throw error;
  }
}

export {
  nextWriteOff as nextWriteOffOnNas,
  terminateLease as terminateLeaseOnNas,
  unpaidAtTermination as unpaidAtTerminationOnNas,
  writeOffUpToTermination as writeOffUpToTerminationOnNas
};
