import React, { useEffect, useState } from 'react';
import AssetPriceChart from './AssetPriceChart.jsx';
import {
  CHART_INTERVALS,
  loadDexStylePriceChart,
} from '../utils/dexPrice.js';
import { createWarthogApi } from '../utils/warthogClient.js';

const AssetChartPanel = ({ selectedNode, hash, assetName }) => {
  const [interval, setInterval] = useState('1h');
  const [mode, setMode] = useState('candles');
  const [loading, setLoading] = useState(false);
  const [points, setPoints] = useState([]);
  const [error, setError] = useState(null);
  const [note, setNote] = useState(null);
  const [poolSpot, setPoolSpot] = useState(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!hash || !selectedNode) return undefined;
    let live = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const api = await createWarthogApi(selectedNode);
        const result = await loadDexStylePriceChart(api, hash, {
          mode,
          interval,
          n: 80,
          allowFallback: true,
        });
        if (!live) return;
        setPoints(result.points || []);
        setError(result.points?.length ? null : result.error || null);
        setNote(result.note || null);
        setPoolSpot(result.poolSpot ?? null);
        if (result.mode === 'trades') setMode('trades');
      } catch (e) {
        if (!live) return;
        setError(e instanceof Error ? e.message : 'Failed to load chart');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [selectedNode, hash, interval, mode, tick]);

  const intervalLabel =
    mode === 'trades'
      ? 'Trades'
      : CHART_INTERVALS.find((i) => i.id === interval)?.label || interval;

  return (
    <div className="w-full min-w-0 mt-2 border-t border-zinc-800 pt-2">
      <div className="flex flex-wrap items-center gap-1.5 px-0.5 mb-1">
        {CHART_INTERVALS.map((iv) => (
          <button
            key={iv.id}
            type="button"
            className={`compact-btn !mx-0 !my-0 !px-2 !py-0.5 ${
              interval === iv.id && mode === 'candles' ? 'compact-btn--active' : ''
            }`}
            disabled={loading}
            onClick={() => {
              setMode('candles');
              setInterval(iv.id);
            }}
          >
            {iv.id}
          </button>
        ))}
        <button
          type="button"
          className={`compact-btn !mx-0 !my-0 !px-2 !py-0.5 ${
            mode === 'trades' ? 'compact-btn--active' : ''
          }`}
          disabled={loading}
          onClick={() => setMode('trades')}
        >
          Trades
        </button>
        <button
          type="button"
          className="compact-btn !mx-0 !my-0 !px-2 !py-0.5"
          disabled={loading}
          onClick={() => setTick((n) => n + 1)}
        >
          {loading ? '…' : '↻'}
        </button>
      </div>
      {note ? (
        <p className="text-[10px] text-amber-400/90 px-0.5 mb-1">{note}</p>
      ) : null}
      <AssetPriceChart
        points={points}
        mode={mode}
        assetName={assetName}
        intervalLabel={intervalLabel}
        loading={loading}
        error={error}
        embedded
        poolSpot={poolSpot}
        candleInterval={interval}
      />
    </div>
  );
};

export default AssetChartPanel;
