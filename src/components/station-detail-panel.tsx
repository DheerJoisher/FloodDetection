'use client';

import { useEffect, useMemo, useState } from 'react';

import {
  api,
  type HydrographObservation,
  type StationHydrograph,
  type StationIntelligence,
} from '@/lib/api-client';

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('en', {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
      }).format(date);
}

function formatValue(value: number | null): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—';
}

function formatPercent(value: number | null): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${(value * 100).toFixed(1)}%`
    : '—';
}

function MetricCard(props: { label: string; value: number | null; tooltip: string }) {
  return (
    <div className="station-metric-card" title={props.tooltip}>
      <span>{props.label}</span>
      <strong>{typeof props.value === 'number' ? props.value.toFixed(3) : '—'}</strong>
    </div>
  );
}

function MiniChart(props: {
  title: string;
  observations: HydrographObservation[];
  field: 'water_level' | 'discharge';
  thresholds?: Array<{ label: string; value: number | null; color: string }>;
  forecast?: { date: string | null; value: number | null };
}) {
  const points = props.observations
    .filter((row) => row.date && typeof row[props.field] === 'number')
    .map((row) => ({
      date: row.date as string,
      value: row[props.field] as number,
    }));
  if (points.length === 0) {
    return (
      <div className="hydrograph-empty">
        <strong>{props.title}</strong>
        <p>Insufficient persisted observations for this chart.</p>
      </div>
    );
  }

  const width = 760;
  const height = 230;
  const left = 52;
  const right = 18;
  const top = 18;
  const bottom = 38;
  const values = points.map((point) => point.value);
  const thresholdValues = (props.thresholds ?? [])
    .map((threshold) => threshold.value)
    .filter((value): value is number => typeof value === 'number');
  if (props.forecast?.value !== null && typeof props.forecast?.value === 'number') {
    values.push(props.forecast.value);
  }
  const allValues = [...values, ...thresholdValues];
  let minimum = Math.min(...allValues);
  let maximum = Math.max(...allValues);
  if (minimum === maximum) {
    minimum -= 1;
    maximum += 1;
  } else {
    const padding = (maximum - minimum) * 0.08;
    minimum -= padding;
    maximum += padding;
  }

  const x = (index: number) =>
    left + (points.length === 1 ? (width - left - right) / 2
      : (index / (points.length - 1)) * (width - left - right));
  const y = (value: number) =>
    top + ((maximum - value) / (maximum - minimum)) * (height - top - bottom);

  const line = points.map((point, index) =>
    `${index === 0 ? 'M' : 'L'} ${x(index).toFixed(2)} ${y(point.value).toFixed(2)}`
  ).join(' ');

  const labelIndexes = [...new Set([
    0,
    Math.floor((points.length - 1) / 2),
    points.length - 1,
  ])];

  return (
    <figure className="station-hydrograph">
      <div className="hydrograph-heading">
        <strong>{props.title}</strong>
        <span>Persisted observations</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${props.title} chart for the recent observed period`}
      >
        {[0, 1, 2, 3, 4].map((lineIndex) => {
          const lineY = top + (lineIndex / 4) * (height - top - bottom);
          const value = maximum - (lineIndex / 4) * (maximum - minimum);
          return (
            <g key={lineIndex}>
              <line x1={left} x2={width - right} y1={lineY} y2={lineY} className="chart-grid" />
              <text x={left - 8} y={lineY + 4} textAnchor="end" className="chart-label">
                {value.toFixed(1)}
              </text>
            </g>
          );
        })}
        {(props.thresholds ?? []).map((threshold) =>
          threshold.value === null
            ? null
            : (
                <g key={threshold.label}>
                  <line
                    x1={left}
                    x2={width - right}
                    y1={y(threshold.value)}
                    y2={y(threshold.value)}
                    stroke={threshold.color}
                    strokeDasharray="6 5"
                  />
                  <text
                    x={width - right}
                    y={y(threshold.value) - 5}
                    textAnchor="end"
                    fill={threshold.color}
                    className="chart-label threshold-label"
                  >
                    {threshold.label}
                  </text>
                </g>
              ),
        )}
        <path d={line} fill="none" className="observed-line" />
        {points.map((point, index) => (
          <circle
            key={`${point.date}-${index}`}
            cx={x(index)}
            cy={y(point.value)}
            r="3"
            className="observed-point"
          >
            <title>{`${formatDate(point.date)}: ${point.value.toFixed(2)}`}</title>
          </circle>
        ))}
        {props.forecast?.value !== null
          && typeof props.forecast?.value === 'number'
          && (
            <circle
              cx={width - right}
              cy={y(props.forecast.value)}
              r="5"
              className="forecast-point"
            >
              <title>{`Next-day forecast ${formatDate(props.forecast.date)}: ${props.forecast.value.toFixed(2)} (not observed)`}</title>
            </circle>
          )}
        {labelIndexes.map((index) => (
          <text
            key={points[index].date}
            x={x(index)}
            y={height - 10}
            textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'}
            className="chart-label"
          >
            {formatDate(points[index].date)}
          </text>
        ))}
      </svg>
      <figcaption>
        {props.forecast?.value !== null && typeof props.forecast?.value === 'number'
          ? 'Dashed ring = next-day forecast; solid line = observed data.'
          : 'Solid line = observed data.'}
      </figcaption>
    </figure>
  );
}

export default function StationDetailPanel(props: {
  stationId: string;
  onClose: () => void;
}) {
  const [intelligence, setIntelligence] = useState<StationIntelligence | null>(null);
  const [hydrograph, setHydrograph] = useState<StationHydrograph | null>(null);
  const [intelligenceError, setIntelligenceError] = useState(false);
  const [hydrographError, setHydrographError] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      api.stationIntelligence(props.stationId),
      api.stationHydrograph(props.stationId, 60),
    ]).then(([intelligenceResult, hydrographResult]) => {
      if (cancelled) return;
      if (intelligenceResult.status === 'fulfilled') {
        setIntelligence(intelligenceResult.value);
      } else {
        setIntelligenceError(true);
      }
      if (hydrographResult.status === 'fulfilled') {
        setHydrograph(hydrographResult.value);
      } else {
        setHydrographError(true);
      }
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [props.stationId]);

  const performance = intelligence?.hydrological_performance;
  const dischargeForecast = intelligence?.discharge_forecast;
  const forecastPoint = useMemo(
    () => dischargeForecast?.availability_status === 'AVAILABLE'
      && typeof dischargeForecast.predicted_discharge === 'number'
      ? {
          date: dischargeForecast.target_date,
          value: dischargeForecast.predicted_discharge,
        }
      : undefined,
    [dischargeForecast],
  );

  if (loading) {
    return (
      <aside className="station-detail-panel" aria-live="polite" aria-busy="true">
        <button type="button" className="station-panel-close" aria-label="Close station details" onClick={props.onClose}>×</button>
        <p>Loading station intelligence…</p>
      </aside>
    );
  }

  if (!intelligence) {
    return (
      <aside className="station-detail-panel" role="alert">
        <button type="button" className="station-panel-close" aria-label="Close station details" onClick={props.onClose}>×</button>
        <h3>Station intelligence unavailable</h3>
        <p>{intelligenceError ? 'The station detail API could not be reached.' : 'The selected station was not found.'}</p>
      </aside>
    );
  }

  const station = intelligence.station;
  const hydrology = intelligence.hydrology;
  const risk = intelligence.flood_risk;

  return (
    <aside className="station-detail-panel" aria-label={`${station.display_name} station details`}>
      <button type="button" className="station-panel-close" aria-label="Close station details" onClick={props.onClose}>×</button>
      <header className="station-panel-header">
        <p className="eyebrow">STATION INFORMATION</p>
        <h2>{station.display_name}</h2>
        <p>{station.state ?? '—'} · {station.district ?? '—'} · {station.station_id}</p>
      </header>

      <div className="station-detail-grid">
        <section className="station-detail-section">
          <h3>Station metadata</h3>
          <dl className="station-data-grid">
            <div><dt>Basin</dt><dd>{station.basin ?? '—'}</dd></div>
            <div><dt>River</dt><dd>{station.river ?? '—'}</dd></div>
            <div><dt>Tributary / system</dt><dd>{station.tributary ?? station.sub_basin ?? '—'}</dd></div>
            <div><dt>Division</dt><dd>{station.division ?? '—'}</dd></div>
            <div><dt>Station type</dt><dd>{station.station_type ?? '—'}</dd></div>
            <div><dt>Site code</dt><dd>{station.cwc_site_code ?? '—'}</dd></div>
            <div><dt>Latitude</dt><dd>{formatValue(station.latitude)}</dd></div>
            <div><dt>Longitude</dt><dd>{formatValue(station.longitude)}</dd></div>
            <div><dt>Catchment area</dt><dd>{typeof station.catchment_area_km2 === 'number' ? `${formatValue(station.catchment_area_km2)} km²` : '—'}</dd></div>
            <div><dt>Observation start</dt><dd>{formatDate(station.observation_start_date)}</dd></div>
            <div><dt>RL zero gauge</dt><dd>{formatValue(station.rl_zero_gauge)}</dd></div>
          </dl>
          <div className="threshold-strip">
            <div><span>Warning</span><strong>{formatValue(station.warning_level)}</strong></div>
            <div><span>Danger</span><strong>{formatValue(station.danger_level)}</strong></div>
            <div><span>HFL</span><strong>{formatValue(station.hfl)}</strong></div>
            <div><span>HFL date</span><strong>{formatDate(station.hfl_date)}</strong></div>
          </div>
        </section>

        <section className="station-detail-section">
          <h3>Current hydrology</h3>
          <p className="section-caption">Latest persisted observation: {formatDate(hydrology.observation_date)}</p>
          <dl className="station-data-grid">
            <div><dt>Water level</dt><dd>{formatValue(hydrology.water_level.current)}</dd></div>
            <div><dt>Previous water level</dt><dd>{formatValue(hydrology.water_level.previous)}</dd></div>
            <div><dt>Water-level change</dt><dd>{formatValue(hydrology.water_level.change)}</dd></div>
            <div><dt>Water-level trend</dt><dd>{hydrology.water_level.trend}</dd></div>
            <div><dt>Discharge</dt><dd>{formatValue(hydrology.discharge.current)}</dd></div>
            <div><dt>Previous discharge</dt><dd>{formatValue(hydrology.discharge.previous)}</dd></div>
            <div><dt>Discharge change</dt><dd>{formatValue(hydrology.discharge.change)}</dd></div>
            <div><dt>Discharge trend</dt><dd>{hydrology.discharge.trend}</dd></div>
            <div><dt>Daily rainfall</dt><dd>{formatValue(hydrology.rainfall.daily)}</dd></div>
            <div><dt>3-day rainfall</dt><dd>{formatValue(hydrology.rainfall.three_day.value)}</dd></div>
            <div><dt>7-day rainfall</dt><dd>{formatValue(hydrology.rainfall.seven_day.value)}</dd></div>
          </dl>
          <div className="stage-status">
            <span>Flood stage</span>
            <strong>{hydrology.stage.status.replace(/_/g, ' ')}</strong>
            <p>
              Warning: {formatValue(hydrology.stage.distance_to_warning)}
              {' · '}Danger: {formatValue(hydrology.stage.distance_to_danger)}
              {' · '}HFL: {formatValue(hydrology.stage.distance_to_hfl)}
            </p>
            {typeof hydrology.stage.warning_to_danger_interval_percent === 'number' && (
              <p>Warning-to-danger threshold position: {hydrology.stage.warning_to_danger_interval_percent.toFixed(1)}%</p>
            )}
          </div>
        </section>

        <section className="station-detail-section">
          <h3>AI flood-risk forecast</h3>
          {risk.availability_status === 'AVAILABLE' ? (
            <>
              <div className="risk-summary-row">
                <span>{risk.predicted_risk ?? 'UNKNOWN'}</span>
                <small>Target {formatDate(risk.target_date)}</small>
              </div>
              <div className="probability-bars">
                {([
                  ['LOW', risk.probability_low],
                  ['MODERATE', risk.probability_moderate],
                  ['HIGH', risk.probability_high],
                ] as Array<[string, number | null]>).map(([label, value]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <div><i style={{ width: value === null ? '0%' : `${Math.max(0, Math.min(100, value * 100))}%` }} /></div>
                    <strong>{formatPercent(value)}</strong>
                  </div>
                ))}
              </div>
              <p className="section-caption">Model confidence: {formatPercent(risk.confidence)} · Model probabilities, not official warnings.</p>
            </>
          ) : (
            <p>{risk.reason ?? 'Persisted classifier prediction unavailable.'}</p>
          )}
        </section>

        <section className="station-detail-section">
          <h3>Next-day discharge forecast</h3>
          {dischargeForecast?.availability_status === 'AVAILABLE' ? (
            <>
              <strong className="large-value">{formatValue(dischargeForecast.predicted_discharge)}</strong>
              <p className="section-caption">
                Target {formatDate(dischargeForecast.target_date)}
                {' · '}{dischargeForecast.forecast_status}
              </p>
              <p className="section-caption">Units unknown; value uses the source numeric scale.</p>
            </>
          ) : (
            <p>Next-day discharge forecast unavailable</p>
          )}
        </section>

        <section className="station-detail-section station-performance">
          <h3>Hydrological performance</h3>
          {performance?.availability_status === 'AVAILABLE' ? (
            <>
              <p className="section-caption">
                Period {formatDate(performance.evaluation_start_date)}–{formatDate(performance.evaluation_end_date)}
                {' · '}Valid station samples {performance.station_valid_sample_count ?? '—'}
              </p>
              <div className="station-metric-grid">
                <MetricCard label="KGE′" value={performance.kge_prime} tooltip="Agreement across correlation, bias, and variability" />
                <MetricCard label="NSE" value={performance.nse} tooltip="Predictive efficiency relative to observed variability" />
                <MetricCard label="JDKGE" value={performance.jdkge} tooltip="KGE′ incorporating distribution divergence" />
                <MetricCard label="JSD" value={performance.jsd} tooltip="Discharge-distribution divergence" />
                <MetricCard label="Pearson r" value={performance.pearson_r} tooltip="Linear correlation" />
                <MetricCard label="Bias ratio" value={performance.bias_ratio} tooltip="Mean predicted / mean observed" />
                <MetricCard label="Variability ratio" value={performance.variability_ratio} tooltip="Predicted CV / observed CV" />
                <MetricCard label="MAE" value={performance.mae} tooltip="Mean absolute error" />
                <MetricCard label="RMSE" value={performance.rmse} tooltip="Root mean squared error" />
              </div>
            </>
          ) : (
            <p>{performance?.reason ?? 'Hydrological performance evaluation unavailable.'}</p>
          )}
        </section>

        <section className="station-detail-section station-hydrographs">
          <h3>Recent hydrograph</h3>
          {hydrographError ? (
            <p>Hydrograph API unavailable. The station intelligence summary remains available.</p>
          ) : hydrograph ? (
            <>
              <MiniChart
                title="Observed water level"
                observations={hydrograph.observations}
                field="water_level"
                thresholds={[
                  { label: 'Warning', value: hydrograph.thresholds.warning_level, color: '#a56a00' },
                  { label: 'Danger', value: hydrograph.thresholds.danger_level, color: '#b42318' },
                  { label: 'HFL', value: hydrograph.thresholds.hfl, color: '#7f1d1d' },
                ]}
              />
              <MiniChart
                title="Observed discharge"
                observations={hydrograph.observations}
                field="discharge"
                forecast={forecastPoint}
              />
            </>
          ) : (
            <p>Hydrograph data unavailable.</p>
          )}
        </section>
      </div>
    </aside>
  );
}
