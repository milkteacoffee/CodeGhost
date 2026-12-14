import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { UsageLedger } from '../api/usageLedger';
import { buildProviderUsageTrend, PROVIDER_TREND_METRICS, type ProviderTrendMetric } from '../api/usageProviderTrend';
import { BoundedSelect } from './BoundedSelect';
import { ActionButton } from './ActionTooltip';
import { SegmentedControl } from './SegmentedControl';
import './usage-provider-trend.css';

const WIDTH = 680;
const HEIGHT = 224;
const LEFT = 66;
const RIGHT = 18;
const TOP = 16;
const BOTTOM = 34;
const DASHES = ['', '7 4', '2 3', '9 3 2 3', '11 4', '5 3 1 3'];
const xPosition = (index: number, count: number) => LEFT + (count === 1 ? 0.5 : index / (count - 1)) * (WIDTH - LEFT - RIGHT);
const yPosition = (value: number, maximum: number) => TOP + (1 - value / maximum) * (HEIGHT - TOP - BOTTOM);

export function usageTrendMaximum(maximum: number, metric: ProviderTrendMetric): number {
  if (maximum <= 0) return metric === 'cost' ? 1 : 4;
  const magnitude = 10 ** Math.floor(Math.log10(maximum / 4));
  const ratio = maximum / 4 / magnitude;
  const step = [1, 2, 5, 10].find(value => value >= ratio)! * magnitude;
  const rounded = (metric === 'cost' ? step : Math.max(1, Math.ceil(step))) * 4;
  return Number.isFinite(rounded) && rounded >= maximum ? rounded : maximum;
}

export function usageTrendPath(values: readonly (number | null)[], maximum: number): string {
  let connected = false;
  return values.map((value, index) => {
    if (value === null) { connected = false; return ''; }
    const point = (connected ? 'L' : 'M') + xPosition(index, values.length).toFixed(2) + ',' + yPosition(value, maximum).toFixed(2);
    connected = true;
    return point;
  }).filter(Boolean).join(' ');
}

export function usageTrendArea(values: readonly (number | null)[], maximum: number): string {
  const areas: string[] = [];
  let points: { index: number; value: number }[] = [];
  const closeSegment = () => {
    if (!points.length) return;
    const first = xPosition(points[0].index, values.length).toFixed(2);
    const last = xPosition(points.at(-1)!.index, values.length).toFixed(2);
    const baseline = yPosition(0, maximum).toFixed(2);
    const edge = points.map(point => 'L' + xPosition(point.index, values.length).toFixed(2)
      + ',' + yPosition(point.value, maximum).toFixed(2)).join(' ');
    areas.push('M' + first + ',' + baseline + ' ' + edge + ' L' + last + ',' + baseline + ' Z');
    points = [];
  };
  values.forEach((value, index) => {
    if (value === null) closeSegment();
    else points.push({ index, value });
  });
  closeSegment();
  return areas.join(' ');
}

export function formatProviderTrendValue(value: number | null, metric: ProviderTrendMetric, compact = false): string {
  if (value === null) return '未定价';
  if (compact) {
    const unit = value >= 100000000 ? '亿' : value >= 10000 ? '万' : '';
    const divisor = unit === '亿' ? 100000000 : unit === '万' ? 10000 : 1;
    const number = (value / divisor).toLocaleString('zh-CN', { maximumSignificantDigits: 3 });
    return (metric === 'cost' ? '¥' : '') + number + unit;
  }
  if (metric === 'cost') return value > 0 && value < 0.0001 ? '< ¥0.0001' : '¥' + value.toFixed(4);
  return value.toLocaleString('zh-CN') + (metric === 'tokens' ? ' Token' : ' 次');
}

export function UsageProviderTrend({ ledger, days, now, providerNames = {}, hideProviderFilter = false, embedded = false, controls }: {
  ledger: UsageLedger; days: number; now: number; providerNames?: Readonly<Record<string, string>>; hideProviderFilter?: boolean; embedded?: boolean;
  controls?: ReactNode;
}) {
  const [metric, setMetric] = useState<ProviderTrendMetric>('tokens');
  const [providerId, setProviderId] = useState('');
  const [selectedDay, setSelectedDay] = useState('');
  const id = useId();
  let trend;
  try { trend = buildProviderUsageTrend(ledger, metric, days, providerId || undefined, now); }
  catch { return <section className="usage-provider-trend" role="alert">{!embedded && <h3>供应商用量趋势</h3>}<p>趋势统计不可用，不能将此状态当作零消耗。请检查本地用量记录。</p></section>; }
  const configuredName = (key: string) => Object.hasOwn(providerNames, key) && providerNames[key] ? providerNames[key] : key;
  const labels = new Map(trend.providers.map(provider => [provider.providerId, configuredName(provider.providerId)]));
  const nameCounts = new Map<string, number>();
  for (const name of labels.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const providerLabel = (key: string) => {
    const name = labels.get(key) ?? configuredName(key);
    return (nameCounts.get(name) ?? 0) > 1 ? name + '（' + key + '）' : name;
  };
  const lines = trend.series.map(line => ({ ...line, label: line.providerId === undefined
    ? '其他 ' + line.providerCount + ' 家供应商' : providerLabel(line.providerId) }));
  const styleOrder = lines.filter(line => line.providerId !== undefined).map(line => line.key).sort();
  const styleIndex = (key: string) => key === 'other' ? 6 : styleOrder.indexOf(key);
  const values = lines.flatMap(line => line.points.map(point => point.value).filter(value => value !== null));
  const maximum = usageTrendMaximum(Math.max(0, ...values), metric);
  const activeIndex = Math.max(0, trend.dates.includes(selectedDay) ? trend.dates.indexOf(selectedDay) : trend.dates.length - 1);
  const activeDay = trend.dates[activeIndex];
  const labelIndices = [...new Set([0, Math.round((days - 1) / 3), Math.round((days - 1) * 2 / 3), days - 1])];
  const unpriced = lines.reduce((total, line) => total + line.total.unpricedRequests, 0);
  const estimated = lines.reduce((total, line) => total + line.total.estimatedRequests, 0);
  const hasSelectedProvider = trend.providers.some(provider => provider.providerId === providerId);
  const selectIndex = (index: number) => setSelectedDay(trend.dates[Math.max(0, Math.min(trend.dates.length - 1, index))]);
  const navigateDate = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? trend.dates.length - 1
      : event.key === 'ArrowLeft' ? activeIndex - 1 : event.key === 'ArrowRight' ? activeIndex + 1 : undefined;
    if (index === undefined) return;
    event.preventDefault();
    selectIndex(index);
  };
  const selectDate = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const relative = ((event.clientX - bounds.left) / bounds.width * WIDTH - LEFT) / (WIDTH - LEFT - RIGHT);
    const index = Math.max(0, Math.min(days - 1, Math.round(relative * (days - 1))));
    setSelectedDay(trend.dates[index]);
  };
  return <section className="usage-provider-trend" aria-labelledby={id + '-heading'}>
    <div className="usage-heading usage-trend-header"><h3 className={embedded ? 'sr-only' : undefined} id={id + '-heading'}>供应商用量趋势</h3>
      <SegmentedControl className="usage-trend-metrics" label="趋势指标" value={metric} onChange={setMetric}
        options={(Object.keys(PROVIDER_TREND_METRICS) as ProviderTrendMetric[]).map(value => ({ value, label: PROVIDER_TREND_METRICS[value] }))} />
      {controls && <div className="usage-trend-controls">{controls}</div>}
      {!hideProviderFilter && <BoundedSelect aria-label="趋势供应商" value={providerId} onChange={event => setProviderId(event.target.value)}>
        <option value="">全部供应商</option>
        {providerId && !hasSelectedProvider && <option value={providerId}>{providerLabel(providerId)}（该时段无记录）</option>}
        {trend.providers.map(provider => <option key={provider.providerId} value={provider.providerId}>{providerLabel(provider.providerId)}</option>)}
      </BoundedSelect>}
    </div>
    {!lines.length ? <p className="usage-trend-empty" role="status">{providerId ? '该供应商在所选时间段暂无已记录请求。' : '该时间段暂无已记录请求，产生用量后将在这里显示趋势。'}</p> : <>
      <p id={id + '-navigation'} className="sr-only">图表聚焦后，使用左右方向键查看日期，Home、End 跳到首日或末日；也可使用下方日期选择器。</p>
      <div className="usage-trend-plot" role="region" aria-label="供应商趋势图，可横向滚动" aria-describedby={id + '-navigation'} tabIndex={0} onKeyDown={navigateDate}>
        <svg viewBox={'0 0 ' + WIDTH + ' ' + HEIGHT} role="img" aria-labelledby={id + '-title ' + id + '-description'}
          onPointerMove={selectDate} onPointerDown={selectDate}>
          <title id={id + '-title'}>{'近 ' + days + ' 天供应商每日' + PROVIDER_TREND_METRICS[metric] + '折线图'}</title>
          <desc id={id + '-description'}>不同颜色和线型区分供应商。悬浮图表、使用方向键或下方日期选择器查看每日数值；未定价花费留空，不代表免费。</desc>
          <defs>{lines.map(line => <linearGradient key={line.key} id={id + '-area-' + styleIndex(line.key)}
            className={'usage-trend-color-' + styleIndex(line.key)} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--trend-line)" stopOpacity=".18" />
            <stop offset="100%" stopColor="var(--trend-line)" stopOpacity="0" />
          </linearGradient>)}</defs>
          {[0, 2, 4].map(index => {
            const value = maximum * (index / 4);
            const position = yPosition(value, maximum);
            return <g key={index} className={'usage-trend-axis' + (index === 0 ? ' usage-trend-baseline' : '')}><line x1={LEFT} x2={WIDTH - RIGHT} y1={position} y2={position} />
              <text x={LEFT - 9} y={position + 4} textAnchor="end">{formatProviderTrendValue(value, metric, true)}</text></g>;
          })}
          {labelIndices.map(index => <text key={index} className="usage-trend-date-label" x={xPosition(index, days)} y={HEIGHT - 9}
            textAnchor={index === 0 ? 'start' : index === days - 1 ? 'end' : 'middle'}>{trend.dates[index].slice(5).replace('-', '/')}</text>)}
          <line className="usage-trend-cursor" x1={xPosition(activeIndex, days)} x2={xPosition(activeIndex, days)} y1={TOP} y2={HEIGHT - BOTTOM} />
          {lines.map(line => <g key={line.key} className={'usage-trend-color-' + styleIndex(line.key)} data-provider-id={line.providerId} data-series-kind={line.providerId === undefined ? 'other' : 'provider'}>
            <path className="usage-trend-area" fill={'url(#' + id + '-area-' + styleIndex(line.key) + ')'}
              d={usageTrendArea(line.points.map(point => point.value), maximum)} />
            <path className="usage-trend-line" d={usageTrendPath(line.points.map(point => point.value), maximum)}
              strokeDasharray={line.providerId === undefined ? '3 4' : DASHES[styleIndex(line.key)]} />
            {line.points.map((point, index) => point.value !== null && (point.value > 0 || index === activeIndex) && <circle key={point.key}
              className={'usage-trend-point' + (index === activeIndex ? ' active' : '')} cx={xPosition(index, days)} cy={yPosition(point.value, maximum)} r={index === activeIndex ? 4 : 2}>
              <title>{line.label + ' · ' + point.key + '：' + formatProviderTrendValue(point.value, metric) + '；' + point.requests + ' 次请求，' + point.unpricedRequests + ' 次未定价'}</title>
            </circle>)}
          </g>)}
        </svg>
      </div>
      {metric === 'cost' && !values.some(value => value > 0) && unpriced > 0 && <p className="usage-trend-warning">尚无已计价花费，未定价日期不绘制金额；可切换 Token 或请求次数查看。</p>}
      <div className="usage-trend-footer"><div className="usage-trend-date-control" role="group" aria-label="选择趋势日期">
        <ActionButton className="icon-btn" aria-label="趋势前一天" disabled={activeIndex === 0} onClick={() => selectIndex(activeIndex - 1)}><ChevronLeft size={14} strokeWidth={1.5} /></ActionButton>
        <input id={id + '-date'} aria-label="趋势日期" aria-controls={id + '-values'} type="date" min={trend.dates[0]} max={trend.dates.at(-1)}
          value={activeDay} onChange={event => { if (trend.dates.includes(event.target.value)) setSelectedDay(event.target.value); }} />
        <ActionButton className="icon-btn" aria-label="趋势后一天" disabled={activeIndex === trend.dates.length - 1} onClick={() => selectIndex(activeIndex + 1)}><ChevronRight size={14} strokeWidth={1.5} /></ActionButton>
      </div>
      <div id={id + '-values'} className="usage-trend-legend" role="group" aria-label={activeDay + ' 各供应商' + PROVIDER_TREND_METRICS[metric]}>
        {lines.map(line => {
          const point = line.points[activeIndex];
          return <div key={line.key} className={'usage-trend-legend-item usage-trend-color-' + styleIndex(line.key)}>
            <svg viewBox="0 0 24 12" aria-hidden="true"><line x1={0} x2={24} y1={6} y2={6} strokeDasharray={line.providerId === undefined ? '3 4' : DASHES[styleIndex(line.key)]} /></svg>
            <span className="usage-trend-provider" title={line.label}>{line.label}</span>
            <strong>{formatProviderTrendValue(point.value, metric)}</strong>
            {metric === 'cost' && point.unpricedRequests > 0 && <small>{point.unpricedRequests} 次未定价{point.value !== null ? '，仅含已计价部分' : ''}</small>}
          </div>;
        })}
      </div></div>
    </>}
    <p className="hint">{metric === 'tokens' ? 'Token 为输入与输出之和。' : metric === 'requests' ? '请求次数含已记录的失败、取消与探活。' : '仅统计已录入单价的花费，未定价请求不代表免费；实际费用以供应商账单为准。'}
      {trend.otherCount > 0 && '展示当前指标最高的 5 家，其余 ' + trend.otherCount + ' 家合并；可在上方单独选择供应商。'}
      {unpriced > 0 && metric !== 'cost' && '所示记录中 ' + unpriced + ' 次请求未定价。'}
      {estimated > 0 && estimated + ' 次请求为估算用量。'}
      {(trend.omittedRequests > 0 || trend.expiredRequests > 0) && '历史容量淘汰 ' + trend.omittedRequests + ' 次、过期 ' + trend.expiredRequests + ' 次，趋势可能不完整。'}
    </p>
  </section>;
}
