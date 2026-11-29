// What happens to each apartment's own occupancy window (and to its own expenses) when
// the lease's begin or end date is changed in the tenant's form.
//
// The engine bills a month only inside the apartment's window, not the lease's
// (services/api/src/businesslogic/tasks/1_base.ts, `isBetween(…, 'months', '[]')`), so a
// lease made longer whose apartments keep their old window bills nothing for the months
// it adds. A window that reached the lease's end follows it; one the landlord made
// narrower on purpose is never touched. The unit of «reached» is the MONTH, as in the
// engine, and as in the server's own rule for an imported renewal (extendLease).
//
// A date typed into the form changes in steps (the month, then the year), and every step
// is a complete date, so a window cannot be judged by what its value equals at a step: a
// narrower window can equal a date the field passes through. The form therefore keeps a
// small state, decided once when it is loaded:
//   · an apartment's side (entry, exit) has `{ follows, given }`: `follows` by the month
//     rule against the lease dates the form was loaded with, `given` the loaded value;
//   · an expense has ONE `{ follows, begins, ends, givenBegin, givenEnd }`: it follows only
//     if its own window is a real span (its begin month before its end month), `begins` /
//     `ends` say which of its sides reached its apartment's window by the month rule, and
//     the givens are its two loaded dates.
// When a lease date changes, an apartment side that follows is moved while its value is
// exactly what it was given (`given` becomes the new date); one whose value is something
// else was typed by hand and stops following for good. An expense moves only WITH its
// apartment — in the same step, on the same side — and only while BOTH its dates are what
// it was given: any other value on either side (typed, or set by the frequency select)
// ends its following on both sides. It is never written outside its apartment's window.
// The three actions that set an apartment's window to the lease's dates (the button
// «Εξίσωση με τις ημερομηνίες μίσθωσης», choosing an apartment, adding one) make the
// apartment follow again. A side with no state never moves.
//
// Dates are the form's: 'YYYY-MM-DD' strings, '' when empty. Anything else is not a date.

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;
// A date input that is being typed in passes through years 0002, 0020, 0202 on the way to
// 2027: each of them is a complete valid date, and none is a lease date.
const FIRST_YEAR = 1900;
const LAST_YEAR = 2999;

// The month number of a date, or null when `value` is not a complete, plausible date.
function monthOf(value) {
  const parts = typeof value === 'string' ? SHAPE.exec(value) : null;
  if (!parts) {
    return null;
  }
  const [year, month, day] = [
    Number(parts[1]),
    Number(parts[2]),
    Number(parts[3])
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < FIRST_YEAR ||
    year > LAST_YEAR ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return year * 12 + month - 1;
}

export function isCompleteDate(value) {
  return monthOf(value) !== null;
}

// The last complete date each lease field held: what the form keeps as «previous» after
// every change. A field that is empty, or half typed, keeps the date it had.
export function rememberLeaseDates(previous, next) {
  return {
    beginDate: isCompleteDate(next?.beginDate)
      ? next.beginDate
      : previous?.beginDate,
    endDate: isCompleteDate(next?.endDate) ? next.endDate : previous?.endDate
  };
}

// An expense's window is a real span when both its dates are dates and the begin's month
// is before the end's. One that begins and ends in the same month is a charge of that
// month; one with its dates the wrong way round, or not dates, bills nothing: none of
// them is ever moved, or it would start billing in the months a lease gains.
function isRealSpan(expense) {
  const beganIn = monthOf(expense?.beginDate);
  const endsIn = monthOf(expense?.endDate);
  return beganIn !== null && endsIn !== null && beganIn < endsIn;
}

const sideKey = {
  entry: (key) => `${key}.entry`,
  exit: (key) => `${key}.exit`,
  expense: (key) => `${key}.expense`
};

const isItem = (item) => !!item && typeof item === 'object' && !!item.key;

// The state of every window of a form that has just been loaded with `loaded`
// (`{ beginDate, endDate }`). An item with no `key` has none, and so never moves.
export function loadWindowState(properties, loaded) {
  const state = {};
  if (!Array.isArray(properties)) {
    return state;
  }
  const loadedEnd = monthOf(loaded?.endDate);
  const loadedBegin = monthOf(loaded?.beginDate);
  properties.filter(isItem).forEach((property) => {
    const exitMonth = monthOf(property.exitDate);
    const entryMonth = monthOf(property.entryDate);
    const exitFollows =
      loadedEnd !== null && exitMonth !== null && exitMonth >= loadedEnd;
    const entryFollows =
      loadedBegin !== null && entryMonth !== null && entryMonth <= loadedBegin;
    state[sideKey.exit(property.key)] = {
      follows: exitFollows,
      given: property.exitDate
    };
    state[sideKey.entry(property.key)] = {
      follows: entryFollows,
      given: property.entryDate
    };
    (Array.isArray(property.expenses) ? property.expenses : [])
      .filter(isItem)
      .forEach((expense) => {
        const endsIn = monthOf(expense.endDate);
        const beganIn = monthOf(expense.beginDate);
        state[sideKey.expense(expense.key)] = {
          follows: isRealSpan(expense),
          ends: exitFollows && endsIn !== null && endsIn >= exitMonth,
          begins: entryFollows && beganIn !== null && beganIn <= entryMonth,
          givenBegin: expense.beginDate,
          givenEnd: expense.endDate
        };
      });
  });
  return state;
}

// An apartment's window was set to the lease's dates (the button, choosing the apartment,
// adding one): both of its sides follow from now on, from the value they were given. A
// side that was given no date does not follow.
export function givenWindow(state, propertyKey, { entryDate, exitDate }) {
  if (!propertyKey) {
    return state;
  }
  return {
    ...state,
    [sideKey.entry(propertyKey)]: {
      follows: isCompleteDate(entryDate),
      given: entryDate
    },
    [sideKey.exit(propertyKey)]: {
      follows: isCompleteDate(exitDate),
      given: exitDate
    }
  };
}

// What the form does when the lease goes from `previous` to `next` (`{ beginDate,
// endDate }` each): `{ edits, state }`, `edits` being `[{ name, value }]` with `name` the
// field's path in the form. A lease date moves its windows only when both its old and its
// new value are complete, valid dates that differ. The inputs are not changed.
export function followLeaseDates(state, properties, previous, next) {
  const edits = [];
  let current = state || {};
  if (!Array.isArray(properties)) {
    return { edits, state: current };
  }
  const endMoves =
    isCompleteDate(previous?.endDate) &&
    isCompleteDate(next?.endDate) &&
    previous.endDate !== next.endDate;
  const beginMoves =
    isCompleteDate(previous?.beginDate) &&
    isCompleteDate(next?.beginDate) &&
    previous.beginDate !== next.beginDate;

  // Does this apartment side move in this step? A side that follows but holds something
  // other than what it was given was typed by hand: it stops following for good.
  const sideMoves = (key, value) => {
    const side = current[key];
    if (!side?.follows) {
      return false;
    }
    if (value !== side.given) {
      current = { ...current, [key]: { ...side, follows: false } };
      return false;
    }
    return true;
  };
  const give = (key, name, value, date) => {
    if (value !== date) {
      edits.push({ name, value: date });
    }
    current = { ...current, [key]: { follows: true, given: date } };
  };

  // Which sides of this expense move in this step, given the sides of its apartment that
  // do (`exitMoves`, `entryMoves`) and the apartment's window (`bounds`) once they have. The state
  // it came in with decides: an expense whose two dates are not both what it was given is
  // switched off, on both sides, and so is never moved outside its apartment's window.
  const expenseMoves = (expense, exitMoves, entryMoves, bounds) => {
    const key = sideKey.expense(expense.key);
    const side = state?.[key];
    if (!side?.follows || !current[key]?.follows) {
      return {};
    }
    const ends = endMoves && exitMoves && side.ends;
    const begins = beginMoves && entryMoves && side.begins;
    if (!ends && !begins) {
      return {};
    }
    if (
      expense.beginDate !== side.givenBegin ||
      expense.endDate !== side.givenEnd
    ) {
      current = { ...current, [key]: { ...current[key], follows: false } };
      return {};
    }
    const begin = begins ? next.beginDate : expense.beginDate;
    const end = ends ? next.endDate : expense.endDate;
    const beforeEntry = isCompleteDate(bounds.entry) && begin < bounds.entry;
    const afterExit = isCompleteDate(bounds.exit) && end > bounds.exit;
    return beforeEntry || afterExit ? {} : { ends, begins };
  };

  properties.forEach((property, index) => {
    if (!isItem(property)) {
      return;
    }
    const at = `properties.${index}`;
    const expenses = Array.isArray(property.expenses) ? property.expenses : [];
    const exitKey = sideKey.exit(property.key);
    const entryKey = sideKey.entry(property.key);
    const exitMoves = endMoves && sideMoves(exitKey, property.exitDate);
    const entryMoves = beginMoves && sideMoves(entryKey, property.entryDate);
    const bounds = {
      entry: entryMoves ? next.beginDate : property.entryDate,
      exit: exitMoves ? next.endDate : property.exitDate
    };
    const moves = expenses.map((expense) =>
      isItem(expense)
        ? expenseMoves(expense, exitMoves, entryMoves, bounds)
        : {}
    );
    const given = (j, change) => {
      const key = sideKey.expense(expenses[j].key);
      current = { ...current, [key]: { ...current[key], ...change } };
    };
    if (exitMoves) {
      give(exitKey, `${at}.exitDate`, property.exitDate, next.endDate);
    }
    moves.forEach(({ ends }, j) => {
      if (ends) {
        if (expenses[j].endDate !== next.endDate) {
          edits.push({
            name: `${at}.expenses.${j}.endDate`,
            value: next.endDate
          });
        }
        given(j, { givenEnd: next.endDate });
      }
    });
    if (entryMoves) {
      give(entryKey, `${at}.entryDate`, property.entryDate, next.beginDate);
    }
    moves.forEach(({ begins }, j) => {
      if (begins) {
        if (expenses[j].beginDate !== next.beginDate) {
          edits.push({
            name: `${at}.expenses.${j}.beginDate`,
            value: next.beginDate
          });
        }
        given(j, { givenBegin: next.beginDate });
      }
    });
  });
  return { edits, state: current };
}
