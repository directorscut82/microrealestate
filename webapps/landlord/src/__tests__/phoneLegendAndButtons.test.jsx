/**
 * @jest-environment jsdom
 */
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import React from 'react';

// Order PHONE-23. Three places did not fit a phone. (A) The legend under the month's half-pie on
// «Επισκόπηση» kept «Οφειλές: …» and «Εισπράξεις: …» on one row that could not wrap: with the
// TEST organisation's own figures the page was 426 px wide on a 390 px phone. Now the row wraps
// at every width (no breakpoint): the second item goes under the first, left-aligned, with 16 px
// between them where they share a line, and an amount that still does not fit drops under its
// label's TEXT. (B) The buttons of settings/access and settings/contracts carried 16 px labels
// that ran out of their buttons and into each other; below 768 px they get the strip's 11 px
// labels (BAR390). (C) A tenant's six buttons piled onto each other; below 768 px, on a screen
// at least 34rem tall, they wrap onto rows of equal columns of at least 5.25rem, all six in
// sight; on a shorter screen they stay on one row that scrolls sideways (the review: two or
// three rows hid what was being read on a short screen). The bar is placed after the page
// (Page's opt-in `actionBarInFlow`) so that it never covers the page's end, and the page's
// scroll padding keeps a control the keyboard focuses above it. A
// computer (768 px and wider) is unchanged: every class added for B and C is `max-md:`.

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// The real Greek file, read by the real `t` of next-translate.
const transCore = require('next-translate/lib/cjs/transCore').default;
const mockT = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ query: { id: 't1' }, push: jest.fn(), back: jest.fn() })
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() }
}));
jest.mock('../components/Authentication', () => ({
  withAuthentication: (C) => C
}));
// the module the pages read the store from (src/store/index.js)
jest.mock('../store/index', () => ({
  StoreContext: require('react').createContext({})
}));

// The pages' Page is replaced by a probe that keeps the props it was given and renders the bar;
// Page itself is tested below through jest.requireActual.
const mockPageProps = [];
jest.mock('../components/Page', () => ({
  __esModule: true,
  default: (props) => {
    mockPageProps.push(props);
    return (
      <div>
        <div data-testid="bar">{props.ActionBar}</div>
        {props.children}
      </div>
    );
  }
}));

const mockQueries = {};
jest.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }) => ({
    data: mockQueries[queryKey[0]],
    isLoading: false,
    isError: false
  }),
  useMutation: () => ({ mutateAsync: jest.fn(), isError: false }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() })
}));
jest.mock('../utils/restcalls', () => ({
  QueryKeys: {
    ORGANIZATIONS: 'organizations',
    LEASES: 'leases',
    TENANTS: 'tenants',
    PROPERTIES: 'properties',
    RENTS: 'rents',
    DASHBOARD: 'dashboard',
    ACCOUNTING: 'accounting'
  },
  fetchOrganizations: jest.fn(),
  fetchLeases: jest.fn(),
  updateLease: jest.fn(),
  archiveTenant: jest.fn(),
  createTenant: jest.fn(),
  deleteTenant: jest.fn(),
  fetchProperties: jest.fn(),
  fetchTenant: jest.fn(),
  unarchiveTenant: jest.fn(),
  updateTenant: jest.fn()
}));
// what the pages show around the bar is not what is tested here
function mockNone() {
  return { __esModule: true, default: () => null };
}
jest.mock('../components/organization/members/ApplicationFormDialog', mockNone);
jest.mock('../components/organization/members/ApplicationShowDialog', mockNone);
jest.mock('../components/organization/members/MemberFormDialog', mockNone);
jest.mock('../components/organization/Members', mockNone);
jest.mock('../components/organization/lease/NewLeaseDialog', mockNone);
jest.mock('../components/ConfirmDialog', mockNone);
jest.mock('../components/NotFound', mockNone);
jest.mock('../components/tenants/ContractOverviewCard', mockNone);
jest.mock('../components/tenants/RentOverviewCard', mockNone);
jest.mock('../components/tenants/TenantStepper', mockNone);
jest.mock('../components/tenants/TenantTabs', mockNone);
jest.mock('../components/tenants/TerminateLeaseDialog', mockNone);
jest.mock('../components/rents/RentHistoryDialog', mockNone);
jest.mock('../components/PresenceBanner', mockNone);
jest.mock('../hooks/usePresence', () => ({
  __esModule: true,
  default: () => []
}));
jest.mock('../components/ui/dialog', () => {
  const Pass = ({ children }) => children ?? null;
  return {
    Dialog: () => null,
    DialogContent: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass
  };
});
// the month's card: the chart itself (recharts) is not what is tested, the legend under it is
jest.mock('recharts', () => ({
  Cell: () => null,
  Pie: () => null,
  PieChart: () => null,
  Tooltip: () => null
}));
jest.mock('../components/ui/chart', () => ({
  ChartContainer: ({ children }) => <div>{children}</div>
}));
jest.mock('../components/dashboard/DashboardCard', () => ({
  DashboardCard: ({ renderContent }) => <div>{renderContent()}</div>
}));
jest.mock('../components/Illustrations', () => ({
  CelebrationIllustration: () => null
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (n) => `${n} €`
}));

const MonthFigures = require('../components/dashboard/MonthFigures').default;
const AccessSettings =
  require('../pages/[organization]/settings/access').default;
const LeasesSettings =
  require('../pages/[organization]/settings/contracts/index').default;
const Tenant = require('../pages/[organization]/tenants/[id]').default;
const { StoreContext } = require('../store/index');

let container;
let root;
beforeEach(() => {
  mockPageProps.length = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const tokens = (el) => el.className.split(/\s+/).filter(Boolean);
const store = {
  user: { isAdministrator: true },
  organization: { selected: { _id: 'o1' } }
};
function render(ui) {
  act(() =>
    root.render(
      <StoreContext.Provider value={store}>{ui}</StoreContext.Provider>
    )
  );
}

// ─── A. the legend ──────────────────────────────────────────────────────────

function currentMonth() {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
}
function legendRow() {
  render(
    <MonthFigures
      dashboardData={{
        revenues: [
          {
            month: currentMonth(),
            baseRent: 100,
            charges: 0,
            buildingCharges: 0,
            buildingChargesByType: {},
            paid: 50,
            notPaid: 50,
            tenants: [{ paidByBucket: { rent: 50 } }]
          }
        ]
      }}
    />
  );
  const rows = [...container.querySelectorAll('div')].filter(
    (d) =>
      d.children.length === 2 &&
      d.children[0].textContent.startsWith('Οφειλές:') &&
      d.children[1].textContent.startsWith('Εισπράξεις:')
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe('A. the legend under the month’s chart wraps where its two items do not fit', () => {
  test('the legend row wraps, with 16 px between the items, by one rule at every width', () => {
    const row = legendRow();
    const cls = tokens(row);
    expect(cls).toEqual(
      expect.arrayContaining(['flex', 'flex-wrap', 'justify-between'])
    );
    // 16 px between the two items where they share a line (gap-x-4), 4 px between the lines
    expect(cls).toEqual(expect.arrayContaining(['gap-x-4', 'gap-y-1']));
    // no breakpoint: the same classes decide at every width
    expect(cls.filter((c) => c.includes(':'))).toEqual([]);
    expect(cls).not.toContain('flex-nowrap');
  });

  test.each([
    ['Οφειλές', 0, '100 €'],
    ['Εισπράξεις', 1, '50 €']
  ])(
    'the legend item «%s»: an amount that does not fit drops under its label’s text, not under the swatch',
    (word, index, amount) => {
      const item = legendRow().children[index];
      // the item may wrap its own content, and starts its lines 1rem in ...
      expect(tokens(item)).toEqual(
        expect.arrayContaining(['flex', 'flex-wrap', 'pl-4'])
      );
      // ... while the swatch and the label hang 1rem out, together: the swatch (size-2.5,
      // 0.625rem) and its gap (gap-1.5, 0.375rem) are that 1rem, so a wrapped amount starts
      // exactly under the label's first letter
      const [hang, value] = item.children;
      expect(item.children).toHaveLength(2);
      expect(tokens(hang)).toEqual(
        expect.arrayContaining(['flex', 'items-center', 'gap-1.5', '-ml-4'])
      );
      expect(tokens(item)).not.toContain('-ml-4');
      const [swatch, label] = hang.children;
      expect(swatch.getAttribute('aria-hidden')).toBe('true');
      expect(tokens(swatch)).toContain('size-2.5');
      expect(label.textContent.trim()).toBe(`${word}:`);
      // the amount is the item's own line-level child, not glued to the label
      expect(value.textContent).toBe(amount);
      expect(hang.contains(value)).toBe(false);
    }
  );
});

// ─── B. and C. the buttons of the three pages ───────────────────────────────

// The class a ShortcutButton has on `nas`, and its label's: on a computer nothing else applies.
const NAS_BUTTON = new Set(
  'group relative flex flex-col items-center justify-start gap-2 h-full min-h-[80px] w-full px-2 py-3 font-medium text-ink-soft text-center leading-tight rounded-md border border-stone-line bg-bone transition-colors duration-base ease-out-quart hover:bg-cream hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sea focus-visible:ring-offset-2 focus-visible:ring-offset-bone disabled:pointer-events-none disabled:opacity-50'.split(
    ' '
  )
);
const PHONE_BUTTON_TOKENS = [
  'max-md:px-0',
  'max-md:focus-visible:ring-inset',
  'max-md:focus-visible:ring-offset-0'
];
const PHONE_LABEL_TOKENS = [
  'max-md:px-0',
  'max-md:text-[0.6875rem]',
  'max-md:leading-[1.4]',
  'max-md:[-webkit-line-clamp:unset]'
];
const barButtons = () => [
  ...container.querySelectorAll('[data-testid=bar] button')
];
const barRow = () => container.querySelector('[data-testid=bar] > div');

function expectPhoneButtons(expectedLabels) {
  const bs = barButtons();
  expect(bs.map((b) => b.querySelector('span').textContent)).toEqual(
    expectedLabels
  );
  for (const b of bs) {
    const cls = tokens(b);
    expect(cls).toEqual(expect.arrayContaining(PHONE_BUTTON_TOKENS));
    // a computer is as on nas: whatever was added applies below 768 px only
    expect(
      cls
        .filter((c) => !NAS_BUTTON.has(c))
        .every((c) => c.startsWith('max-md:'))
    ).toBe(true);
    const span = tokens(b.querySelector('span'));
    expect(span).toEqual(
      expect.arrayContaining(['line-clamp-2', 'px-1', ...PHONE_LABEL_TOKENS])
    );
    expect(
      span
        .filter((c) => !['line-clamp-2', 'px-1'].includes(c))
        .every((c) => c.startsWith('max-md:'))
    ).toBe(true);
    // no class breaks a word
    expect(span.join(' ')).not.toMatch(
      /break-|overflow-wrap|word-break|hyphens/
    );
  }
}

describe('B. the settings’ buttons get the strip’s 11 px labels below 768 px', () => {
  test('settings/access: «Νέος συνεργάτης» and «Νέα εφαρμογή» carry the phone classes; the page’s bar is not moved', () => {
    mockQueries.organizations = [{ _id: 'o1', members: [] }];
    render(<AccessSettings />);
    expectPhoneButtons(['Νέος συνεργάτης', 'Νέα εφαρμογή']);
    const row = tokens(barRow());
    expect(row).toEqual(
      expect.arrayContaining([
        'grid',
        'grid-cols-[repeat(5,minmax(min-content,1fr))]',
        'md:grid-cols-5',
        'gap-1.5',
        'md:gap-4',
        'max-md:overflow-x-auto'
      ])
    );
    expect(row).not.toContain('grid-cols-5');
    expect(mockPageProps.every((p) => !p.actionBarInFlow)).toBe(true);
  });

  test('settings/contracts: «Νέο συμβόλαιο» carries the phone classes; the page’s bar is not moved', () => {
    mockQueries.leases = [];
    render(<LeasesSettings />);
    expectPhoneButtons(['Νέο συμβόλαιο']);
    const row = tokens(barRow());
    expect(row).toEqual(
      expect.arrayContaining([
        'grid',
        'grid-cols-[repeat(5,minmax(min-content,1fr))]',
        'md:grid-cols-5',
        'max-md:overflow-x-auto'
      ])
    );
    expect(row).not.toContain('grid-cols-5');
    expect(mockPageProps.every((p) => !p.actionBarInFlow)).toBe(true);
  });
});

describe('C. a tenant’s six buttons below 768 px: rows on a tall screen, one sideways-scrolling row on a short one, in a bar after the page', () => {
  function renderTenant() {
    mockQueries.tenants = {
      _id: 't1',
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      beginDate: '01/01/2026',
      endDate: '31/12/2028',
      properties: [{ propertyId: 'p1' }]
    };
    mockQueries.properties = [];
    mockQueries.leases = [];
    render(<Tenant />);
  }

  test('the six buttons carry the phone classes', () => {
    renderTenant();
    expectPhoneButtons(
      ['Back', 'Archive', 'Delete', 'Terminate', 'Edit', 'Schedule'].map((k) =>
        mockT(k)
      )
    );
  });

  // the rows state: a screen at least 34rem tall and 18.5rem wide (a media query: its rem is the
  // browser's default text size) AND a row whose own width holds three of the grid's columns (a
  // container query on the bar: its rem is the root's, as the grid's columns are, however the
  // text was enlarged), so six buttons make two rows, never more; everywhere else the one row
  const MEDIA = 'max-md:[@media(min-height:34rem)_and_(min-width:18.5rem)]:';
  const TALL = `${MEDIA}[@container(min-width:16.5rem)]:`;
  // the bar's height in each state, at its tallest (two-line labels), and the 4 px of a focus
  // ring under the focused control
  const ONE_ROW_PADDING =
    'max-md:[html:has(&)]:scroll-pb-[calc(max(80px,3.925rem_+_20px)_+_1.5rem_+_5px)]';
  // html:has() cannot sit inside the bar's container query: the two rows' padding follows the
  // media query alone
  const ROWS_PADDING = `${MEDIA}[html:has(&)]:scroll-pb-[calc(2_*_max(80px,3.925rem_+_20px)_+_0.375rem_+_1.5rem_+_5px)]`;
  // the app's top bar (Layout: py-2 around the 2.5rem avatar, 1 px rule under it), the ring, and
  // a textarea's inset above its first line (1 px border, py-2, the line's half-leading):
  // Chromium brings a focused textarea's caret, not its box, to the padded edge
  const TOP_PADDING = 'max-md:[html:has(&)]:scroll-pt-[calc(4.25rem_+_6px)]';

  test('on a short screen (below 34rem tall) the tenant row is one row of six that scrolls sideways', () => {
    renderTenant();
    const row = tokens(barRow());
    expect(row).toEqual(
      expect.arrayContaining([
        'grid',
        'grid-cols-[repeat(6,minmax(min-content,1fr))]',
        'max-md:overflow-x-auto',
        // the row is in the page's flow: its words' width must not widen the page
        'max-md:[contain:inline-size]',
        'gap-1.5'
      ])
    );
    // the only other column template below 768 px is behind the height query
    expect(
      row.filter((c) => /grid-cols-/.test(c) && !c.startsWith('md:'))
    ).toEqual([
      'grid-cols-[repeat(6,minmax(min-content,1fr))]',
      `${TALL}grid-cols-[repeat(auto-fit,minmax(5.25rem,1fr))]`
    ]);
  });

  test('in the one-row state the row’s scroll padding is half its width on each side, so a button the keyboard focuses is brought wholly into view along the row', () => {
    renderTenant();
    const row = tokens(barRow());
    // the browser scrolls a scroller to a focused element only when it lies wholly outside the
    // scroller's padded view (a partly visible one is left cut): a padded view of zero width at
    // the row's middle makes every button off the middle "outside", so it is centred (as far as
    // the row's ends allow). Not behind the rows' query: the one row is where the row scrolls.
    expect(row).toContain('max-md:scroll-px-[50%]');
    expect(row.filter((c) => /scroll-p[xlrse]/.test(c))).toEqual([
      'max-md:scroll-px-[50%]'
    ]);
  });

  test('the rows state needs a tall screen AND a row with room for three columns, so six buttons make at most two rows', () => {
    renderTenant();
    const row = tokens(barRow());
    // the widths in rem from the grid's own minimum column, its gap and the bar's padding
    const min = Number(
      row
        .find((c) => c.startsWith(TALL) && c.includes('grid-cols-'))
        .match(/minmax\(([\d.]+)rem,1fr\)/)[1]
    );
    const gap = Number(row.find((c) => /^gap-/.test(c)).slice(4)) * 0.25;
    const { bar } = renderPage({ actionBarInFlow: true });
    const barTokens = tokens(bar);
    // the in-flow bar spans the page's width (-mx-4 against the page's px-4) inside its px-4,
    // and is the container the row's query reads: its content box, the padding outside it
    expect(barTokens).toEqual(
      expect.arrayContaining([
        'px-4',
        'max-md:-mx-4',
        'max-md:[container-type:inline-size]'
      ])
    );
    const pad = 4 * 0.25;
    // the row's own width for three columns (root rem: the grid's unit), and the screen's
    const row3 = 3 * min + 2 * gap;
    expect(row3).toBe(16.5);
    expect(row3 + 2 * pad).toBe(18.5);
    expect(TALL).toBe(
      `max-md:[@media(min-height:34rem)_and_(min-width:${row3 + 2 * pad}rem)]:[@container(min-width:${row3}rem)]:`
    );
    renderTenant();
    const again = tokens(barRow());
    // the three classes that paint the rows carry both media conditions and the container's;
    // the fourth (the document's padding) the media query's alone
    const rowsState = again.filter((c) => c.includes('@media'));
    expect(rowsState.length).toBe(4);
    expect(rowsState.filter((c) => c.startsWith(TALL)).length).toBe(3);
    expect(rowsState.filter((c) => !c.startsWith(TALL))).toEqual([
      ROWS_PADDING
    ]);
    // the grid's auto-fit columns in a row W rem wide: three at 16.5rem (six buttons, two
    // rows), two just below it (three rows)
    const columns = (w) => Math.floor((w + gap) / (min + gap));
    expect([columns(16.5), Math.ceil(6 / columns(16.5))]).toEqual([3, 2]);
    expect([columns(16.4), Math.ceil(6 / columns(16.4))]).toEqual([2, 3]);
  });

  test('on a tall screen (34rem and taller, 18.5rem and wider, the row 16.5rem and wider) the tenant row wraps onto equal columns of at least 5.25rem; six columns on a computer', () => {
    renderTenant();
    const row = tokens(barRow());
    expect(row).toEqual(
      expect.arrayContaining([
        `${TALL}grid-cols-[repeat(auto-fit,minmax(5.25rem,1fr))]`,
        // painted as the owner approved it: not a scroll container (one redraws the
        // buttons' rounded corners), no containment
        `${TALL}overflow-x-visible`,
        `${TALL}[contain:none]`,
        'md:grid-cols-6',
        'md:gap-4'
      ])
    );
    // no class decides the wrap without the height query, and a computer has six fixed columns
    expect(row).not.toContain(
      'grid-cols-[repeat(auto-fit,minmax(5.25rem,1fr))]'
    );
    expect(row).not.toContain(
      'max-md:grid-cols-[repeat(auto-fit,minmax(5.25rem,1fr))]'
    );
    expect(row).not.toContain('grid-cols-6');
    // the phone's classes stay below 768 px
    expect(
      row
        .filter((c) => /overflow|scroll-p|34rem/.test(c))
        .every((c) => c.startsWith('max-md:'))
    ).toBe(true);
  });

  test('the page’s scroll padding at the bottom is the bar’s height in each state, so a control focused by Tab or Shift+Tab is not left under the bar', () => {
    renderTenant();
    const row = tokens(barRow());
    // on the document (html: what scrolls the page), only while this row is on the page
    expect(row).toContain(ONE_ROW_PADDING);
    expect(row).toContain(ROWS_PADDING);
    expect(row.filter((c) => c.includes('scroll-pb'))).toEqual([
      ONE_ROW_PADDING,
      ROWS_PADDING
    ]);
    // at 16 px: one row 111.8 px (the bar 105 px, with a two-line label 108 px, and the ring's
    // 4 px), two rows 200.6 px (the bar's two rows are 191 px)
  });

  test('in every combination of the media query and the row’s container query the bottom padding is at least the bar', () => {
    renderTenant();
    const row = tokens(barRow());
    // the conditions in a class's prefix: the media query's features and the container's
    const conditions = (c) => [
      ...[
        ...(c.match(/\[@media([^\]]*)\]/)?.[1] || '').matchAll(/\(([^()]+)\)/g)
      ].map((m) => `media ${m[1]}`),
      ...[
        ...(c.match(/\[@container([^\]]*)\]/)?.[1] || '').matchAll(
          /\(([^()]+)\)/g
        )
      ].map((m) => `row ${m[1]}`)
    ];
    // the rows are where the auto-fit columns apply
    const wrap = row.find((c) => c.includes('grid-cols-[repeat(auto-fit'));
    const paddings = row.filter((c) => c.includes('scroll-pb'));
    const atoms = [...new Set([wrap, ...paddings].flatMap(conditions))];
    expect(atoms.sort()).toEqual(
      [
        'media min-height:34rem',
        'media min-width:18.5rem',
        'row min-width:16.5rem'
      ].sort()
    );
    // the padding never waits for the container (html:has() cannot sit inside it)
    expect(paddings.some((c) => c.includes('@container'))).toBe(false);
    for (let n = 0; n < 2 ** atoms.length; n++) {
      const holds = new Set(atoms.filter((a, i) => n & (1 << i)));
      const applies = (c) => conditions(c).every((a) => holds.has(a));
      const barRows = applies(wrap) ? 2 : 1;
      // the last padding that applies wins (the rows' padding is the later rule)
      const padRows = paddings.filter(applies).pop() === ROWS_PADDING ? 2 : 1;
      expect([[...holds].sort(), padRows >= barRows]).toEqual([
        [...holds].sort(),
        true
      ]);
    }
  });

  test('the page’s scroll padding at the top is the top bar’s height, a focus ring and a textarea’s inset, in both states, so Shift+Tab leaves no control under the top bar', () => {
    renderTenant();
    const row = tokens(barRow());
    expect(row.filter((c) => c.includes('scroll-pt'))).toEqual([TOP_PADDING]);
    // the top bar it is measured from (57 px at 16 px: 0.5rem + 2.5rem + 0.5rem, and its rule)
    const layout = require('fs').readFileSync(
      require('path').join(__dirname, '../components/Layout.js'),
      'utf8'
    );
    expect(layout).toContain(
      'sticky top-0 z-50 bg-bone border-b border-stone-line'
    );
    expect(layout).toContain('w-full gap-2 px-4 py-2');
    // the textarea's inset above its first line (the form's «Σημειώσεις»)
    const textarea = require('fs').readFileSync(
      require('path').join(__dirname, '../components/ui/textarea.js'),
      'utf8'
    );
    expect(textarea).toMatch(/rounded-md border border-input .* py-2 text-sm /);
    // text-sm: 0.875rem on 1.25rem lines, a half-leading of 0.1875rem, taken as 0.25rem
    const halfLeading = Math.ceil(((1.25 - 0.875) / 2) * 4) / 4;
    // 3.5rem + 1 px (the top bar) + 4 px (the ring) + 1 px + 0.5rem + the half-leading (the
    // textarea's inset above its first line)
    expect(TOP_PADDING).toContain(
      `calc(${3.5 + 0.5 + halfLeading}rem_+_${1 + 4 + 1}px)`
    );
  });

  test('the tenant page asks Page for the bar in the flow', () => {
    renderTenant();
    expect(mockPageProps.length).toBeGreaterThan(0);
    expect(mockPageProps.every((p) => p.actionBarInFlow === true)).toBe(true);
  });
});

// ─── C. Page's opt-in prop ──────────────────────────────────────────────────

const RealPage = jest.requireActual('../components/Page').default;
// Page's two class strings on `nas`
const NAS_WRAPPER =
  'mx-auto w-full max-w-[1280px] px-4 md:px-8 pt-6 pb-28 md:pb-8';
const NAS_BAR =
  'fixed bottom-0 left-0 right-0 z-40 w-full bg-bone border-t border-stone-line px-4 py-3 md:relative md:z-auto md:bg-transparent md:border-0 md:px-0 md:pt-0 md:pb-6';

function renderPage(props) {
  render(
    <RealPage ActionBar={<span data-testid="actions" />} {...props}>
      <p data-testid="content">x</p>
    </RealPage>
  );
  const wrapper = container.firstElementChild;
  const bar = container.querySelector('[data-testid=actions]').parentElement;
  return { wrapper, bar };
}

describe('Page: the bar in the flow is opt-in', () => {
  test('Page without the prop renders exactly as on nas (the bar laid over the page, pb-28 under it)', () => {
    const { wrapper, bar } = renderPage({});
    expect(wrapper.className).toBe(NAS_WRAPPER);
    expect(bar.className).toBe(NAS_BAR);
    const off = renderPage({ actionBarInFlow: false });
    expect(off.wrapper.className).toBe(NAS_WRAPPER);
    expect(off.bar.className).toBe(NAS_BAR);
  });

  test('Page with actionBarInFlow: below 768 px the bar follows the page and sticks to the bottom, never over the page’s end', () => {
    const { wrapper, bar } = renderPage({ actionBarInFlow: true });
    const w = tokens(wrapper);
    const b = tokens(bar);
    // the page is a column whose last item is the bar; the padding kept for a bar laid over
    // the page goes (the bar takes its own room instead)
    expect(w.filter((c) => !NAS_WRAPPER.split(' ').includes(c)).sort()).toEqual(
      ['max-md:flex', 'max-md:flex-col', 'max-md:pb-0'].sort()
    );
    // sticky in the flow, not fixed over the page; as wide as the screen (the page's px-4 undone)
    expect(b.filter((c) => !NAS_BAR.split(' ').includes(c)).sort()).toEqual(
      [
        'max-md:sticky',
        'max-md:order-last',
        'max-md:-mx-4',
        'max-md:mt-4',
        'max-md:w-auto',
        // a size container: a row inside may ask for its own width, in the root's rem
        'max-md:[container-type:inline-size]'
      ].sort()
    );
    // a computer is unchanged: every class of nas is still there
    expect(NAS_WRAPPER.split(' ').every((c) => w.includes(c))).toBe(true);
    expect(NAS_BAR.split(' ').every((c) => b.includes(c))).toBe(true);
    expect(container.querySelector('[data-testid=content]')).not.toBeNull();
  });

  test('Page while loading shows no bar, with or without the prop', () => {
    render(
      <RealPage
        ActionBar={<span data-testid="actions" />}
        loading
        actionBarInFlow
      >
        <p>x</p>
      </RealPage>
    );
    expect(container.querySelector('[data-testid=actions]')).toBeNull();
  });
});
