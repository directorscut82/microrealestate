import {
  Bar,
  BarChart,
  Legend,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { useMemo } from 'react';
import { ChartContainer } from '../ui/chart';
import { DashboardCard } from './DashboardCard';
import { LuBanknote } from 'react-icons/lu';
import moment from 'moment';
import useFormatNumber from '../../hooks/useFormatNumber';
import { useMediaQuery } from 'usehooks-ts';
import { useRouter } from 'next/router';
import useTranslation from 'next-translate/useTranslation';

/*
 * YearFigures — annual rent bar chart.
 *
 * Stacked horizontal bars per month: paid (olive) on the right, unpaid
 * (oxide) on the left of zero. Labels in mono tabular numerals. Paid /
 * unpaid pair is the one place we use red/green semantics — but pair them
 * with explicit labels in the legend, never color alone.
 */

// Bar chart uses two greys to keep the donut's olive/terracotta/petrol
// trio reserved for the donut category breakdown. Dark grey = collected,
// light grey = owed. Same logic in light + dark mode.
const CHART_PAID_LIGHT = '#4a4d52';
const CHART_UNPAID_LIGHT = '#bdb8b1';
const CHART_PAID_DARK = '#c8c6c2';
const CHART_UNPAID_DARK = '#6a6864';
const CHART_PAID_BORDER = '#34373c';
const CHART_UNPAID_BORDER = '#9a958d';

function pickChart() {
  const dark =
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark');
  return {
    paid: dark ? CHART_PAID_DARK : CHART_PAID_LIGHT,
    unpaid: dark ? CHART_UNPAID_DARK : CHART_UNPAID_LIGHT
  };
}

// A bar's amount includes the rents paid in part (the remainder in «Οφειλές», the payment in
// the paid bar), so the list a click opens must include them.
export function statusesOfBar(dataKey) {
  const status = dataKey.toLowerCase();
  return status === 'notpaid' || status === 'paid'
    ? `${status},partiallypaid`
    : status;
}

export default function YearFigures({ className, dashboardData }) {
  const router = useRouter();
  const { t } = useTranslation('common');
  const formatNumber = useFormatNumber();
  const isDesktop = useMediaQuery('(min-width: 768px)', {
    initializeWithValue: false
  });

  const data = useMemo(() => {
    const now = moment();
    return (
      dashboardData?.revenues?.reduce((acc, revenues) => {
        const revenuesMoment = moment(revenues.month, 'MMYYYY');
        const graphData = {
          ...revenues,
          name: revenuesMoment.format('MMM'),
          yearMonth: moment(revenues.month, 'MMYYYY').format('YYYY.MM'),
          // the card is drawn whenever the month holds money, whatever part of it is rent
          // (or a credit line's excess handed back on it: a payment on the month's twin, which the
          // main branch shows; the server's `handedBack` is absent when there is none)
          hasMoney:
            revenues.notPaid !== 0 ||
            revenues.paid !== 0 ||
            (Number(revenues.handedBack) || 0) > 0,
          // a bar says how much of THAT month's own rent is paid by now (dark) and how much is not
          // (light), whenever the money came; an older answer has the money recorded on the month
          paid: revenues.incomeSettled ?? revenues.incomePaid ?? revenues.paid,
          notPaid:
            revenues.incomeLeft ?? revenues.incomeNotPaid ?? revenues.notPaid
        };
        if (revenuesMoment.isSameOrBefore(now)) {
          acc.push(graphData);
        } else {
          acc.push({ ...graphData, notPaid: 0, paid: 0, hasMoney: false });
        }
        return acc;
      }, []) || []
    );
  }, [dashboardData?.revenues]);

  const hasRevenues = useMemo(() => {
    return data.some((r) => r.hasMoney);
  }, [data]);

  const handleClick = (dataKey) => (data) => {
    const { yearMonth } = data;
    // The dark part opens the whole month: the month's row keeps its «Ανεξόφλητο» dot until the
    // tenant's whole account is settled, so a filter on paid rents would hide a month paid late.
    const statuses =
      dataKey === 'paid' ? '' : `?statuses=${statusesOfBar(dataKey)}`;
    router.push(`/${router.query.organization}/rents/${yearMonth}${statuses}`);
  };

  const CustomBarTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null;
    const data = payload[0]?.payload;
    if (!data) return null;
    const tenants = data.tenants || [];
    // H4: this is a HOVER tooltip — recharts positions it at the cursor and it
    // follows the mouse (no `position` prop pins it). A `max-h + overflow-y-auto`
    // scroll region is therefore unreachable: moving the mouse toward the
    // scrollbar moves the tooltip away. The old code also set pointerEvents:auto
    // and claimed it was "pinned", which it never was — dead UI. Let the tooltip
    // size to its content like a normal hover tooltip instead.
    return (
      <div className="bg-bone border border-stone-line rounded-lg shadow-floating px-2.5 py-1.5 text-label max-w-60 md:max-w-80">
        <div className="font-medium text-body text-ink mb-1 leading-tight">
          {moment(data.month, 'MMYYYY').format('MMMM YYYY')}
        </div>
        <div className="flex justify-between gap-3 mb-0.5 font-mono tabular-nums text-label">
          <span
            className="md:whitespace-nowrap"
            style={{ color: CHART_PAID_LIGHT }}
          >
            {t('Collected')}
          </span>
          <span className="text-ink">{formatNumber(data.paid)}</span>
        </div>
        {data.notPaid > 0 && (
          <div className="flex justify-between gap-3 mb-0.5 font-mono tabular-nums text-label">
            <span className="text-ink-muted md:whitespace-nowrap">
              {t('Rent owed to date')}
            </span>
            <span className="text-ink">{formatNumber(data.notPaid)}</span>
          </div>
        )}
        {tenants.length > 0 && (
          <div className="mt-1.5 border-t border-stone-line pt-1.5 space-y-0.5">
            {tenants.map((tenant, i) => {
              // as the bar and the header are: how much of the month's own rent is paid by now / the
              // month's own rent
              const paid =
                tenant.incomeSettled ?? tenant.incomePaid ?? tenant.paid;
              const due = tenant.incomeBilled ?? tenant.incomeDue ?? tenant.due;
              const balance = paid - due;
              return (
                <div
                  key={i}
                  className="flex justify-between gap-2 font-mono tabular-nums text-label"
                >
                  <span className="text-ink-muted truncate font-sans">
                    {tenant.name}
                  </span>
                  <span
                    className="whitespace-nowrap"
                    style={{
                      color:
                        balance < 0 ? CHART_UNPAID_LIGHT : CHART_PAID_LIGHT
                    }}
                  >
                    {formatNumber(paid)} / {formatNumber(due)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const { paid: CHART_PAID, unpaid: CHART_UNPAID } = pickChart();

  return hasRevenues ? (
    <DashboardCard
      Icon={LuBanknote}
      title={t('Rents of {{year}}', { year: moment().format('YYYY') })}
      renderContent={() => (
        <ChartContainer
          config={{
            paid: { color: CHART_PAID },
            notPaid: { color: CHART_UNPAID }
          }}
          className="h-[450px] w-full"
        >
          <BarChart data={data} layout="vertical" stackOffset="sign">
            <XAxis
              type="number"
              hide={true}
              domain={['dataMin', 'dataMax']}
              padding={
                isDesktop ? { left: 70, right: 70 } : { left: 35, right: 35 }
              }
            />
            <YAxis
              dataKey="name"
              hide={false}
              axisLine={false}
              tickLine={false}
              type="category"
              tick={(props) => {
                const { x, y, payload } = props;
                return (
                  <text
                    x={x - 30}
                    y={y}
                    className="text-label"
                    fill="oklch(50% 0.008 240)"
                  >
                    {payload.value}
                  </text>
                );
              }}
            />
            <Legend
              verticalAlign="top"
              content={() => (
                <div className="flex flex-wrap justify-center gap-x-6 gap-y-1.5 text-label text-ink-soft mb-6">
                  {/* Wave-26 round-3s: legend swatches use the exact
                      bar fill colors so legend ↔ bars match pixel-for-
                      pixel. Also re-used by the pie chart legend. */}
                  <div className="flex items-center gap-1.5">
                    <span
                      className="size-2.5 rounded-pill"
                      style={{ background: CHART_UNPAID }}
                      aria-hidden="true"
                    />
                    <span>{t('Rent owed to date')}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className="size-2.5 rounded-pill"
                      style={{ background: CHART_PAID }}
                      aria-hidden="true"
                    />
                    <span>{t('Collected')}</span>
                  </div>
                </div>
              )}
            />
            {/* HOVER tooltip (no trigger='click' — that broke hover). */}
            <Tooltip
              content={<CustomBarTooltip />}
              cursor={{ fill: 'oklch(96% 0.006 85)', opacity: 0.6 }}
              isAnimationActive={false}
            />
            {/* Wave-26 round-3t: paid (dark) renders first so it sits
                on the LEFT of the stacked bar, owed (light) on the
                right. Matches the pie's left=εισπράξεις / right=οφειλές
                spatial mental model. */}
            <Bar
              dataKey="paid"
              fill={CHART_PAID}
              stackId="stack"
              cursor="pointer"
              label={{
                position: 'left',
                fill: 'var(--color-ink)',
                formatter: (value) => (value > 0 ? formatNumber(value) : ''),
                className: 'tracking-tight text-[10px] md:text-[11px] font-mono'
              }}
              stroke={CHART_PAID_BORDER}
              radius={[4, 0, 0, 4]}
              barSize={20}
              onClick={handleClick('paid')}
            />
            <Bar
              dataKey="notPaid"
              fill={CHART_UNPAID}
              stackId="stack"
              cursor="pointer"
              label={{
                position: 'right',
                fill: 'var(--color-ink)',
                formatter: (value) => (value > 0 ? formatNumber(value) : ''),
                className: 'tracking-tight text-[10px] md:text-[11px] font-mono'
              }}
              stroke={CHART_UNPAID_BORDER}
              radius={[0, 4, 4, 0]}
              barSize={20}
              onClick={handleClick('notPaid')}
            />
            <ReferenceLine x={0} stroke="oklch(88% 0.008 85)" />
          </BarChart>
        </ChartContainer>
      )}
      className={className}
    />
  ) : null;
}
