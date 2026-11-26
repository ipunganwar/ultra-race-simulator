import type { ScenarioResult } from "@urs/engine";
import { fmtDuration } from "../time";

export interface PinnedStrategy {
  label: string;
  base: ScenarioResult;
}

interface Props {
  pinned: PinnedStrategy;
  current: ScenarioResult;
  onUnpin: () => void;
}

function fmtDelta(diffS: number): { text: string; tone: "faster" | "slower" | "same" } {
  const abs = Math.abs(diffS);
  if (abs < 60) return { text: "sama", tone: "same" };
  return diffS < 0
    ? { text: `−${fmtDuration(abs)} lebih cepat`, tone: "faster" }
    : { text: `+${fmtDuration(abs)} lebih lambat`, tone: "slower" };
}

function fmtShortDelta(diffS: number): string {
  const abs = Math.abs(diffS);
  if (abs < 60) return "0m";
  return `${diffS < 0 ? "−" : "+"}${fmtDuration(abs)}`;
}

export function StrategyCompare({ pinned, current, onUnpin }: Props) {
  const totalDiff = fmtDelta(current.totalTimeS - pinned.base.totalTimeS);
  const rideDiff = current.movingTimeS - pinned.base.movingTimeS;
  const stopDiff = current.stopTimeS - pinned.base.stopTimeS;
  const sleepDiff = current.sleepTimeS - pinned.base.sleepTimeS;
  const nightDiff = current.nightMovingS - pinned.base.nightMovingS;

  return (
    <div className="compare-card no-print" data-testid="strategy-compare">
      <div className="compare-head">
        <div className="compare-title">
          <strong>Perbandingan vs Pin A</strong>
          <span className="hint">({pinned.label} · {fmtDuration(pinned.base.totalTimeS)})</span>
        </div>
        <button type="button" className="btn-subtle" onClick={onUnpin}>
          Lepas pin
        </button>
      </div>
      <div className="compare-main">
        <span className={`delta-badge ${totalDiff.tone}`}>{totalDiff.text}</span>
        <span className="compare-pair">
          {fmtDuration(pinned.base.totalTimeS)} → <b>{fmtDuration(current.totalTimeS)}</b>
        </span>
      </div>
      <div className="compare-metrics">
        <span>Gowes <b>{fmtShortDelta(rideDiff)}</b></span>
        <span>Stop <b>{fmtShortDelta(stopDiff)}</b></span>
        <span>Tidur <b>{fmtShortDelta(sleepDiff)}</b></span>
        {(pinned.base.nightMovingS > 0 || current.nightMovingS > 0) && (
          <span>Malam <b>{fmtShortDelta(nightDiff)}</b></span>
        )}
      </div>
    </div>
  );
}
