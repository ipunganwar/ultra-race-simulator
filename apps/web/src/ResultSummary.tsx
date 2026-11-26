import { useId, useState } from "react";
import { DEFAULT_PLANNER_SETTINGS, type PresetMeta, type ScenarioName } from "@urs/engine";
import { ConfidenceBadge, ROUGH_HINT, isRough } from "./ConfidenceBadge";
import { PacingExport } from "./components/PacingExport";
import { StrategyCompare, type PinnedStrategy } from "./components/StrategyCompare";
import { SCENARIOS, SCENARIO_LABELS } from "./scenarios";
import type { RunOutput } from "./sim.worker";
import { fmtClock, fmtDuration, makeWhen, zoneOf } from "./time";

interface Props {
  out: RunOutput;
  routeName: string | undefined;
  startLocal: string;
  timeZone: string;
  /** Model warnings promoted out of the collapsed list. */
  promoted: string[];
  /** Scenario spread from the engine's StrategySchema defaults (never hard-coded here). */
  scenarioPowerPct: number;
  scenarioStopPct: number;
  /** Engine `meta.confidence` of the beginner preset, or null when not in Pemula / settings were edited. */
  confidence: PresetMeta["confidence"] | null;
  /** Pemula mode: add the plan line (conservative finish) under the total. Lengkap stays as it is. */
  pemula: boolean;
  /** Pemula live preview state: recomputing, or out of date because an input is invalid (null = current). */
  previewStatus?: "computing" | "stale" | null;
  /** The run shown was simulated without any sleep (sleepMode "none", e.g. Pemula "Tanpa tidur" / sleepHours 0). */
  noSleep?: boolean;
  /** Optional pinned strategy A for live A-vs-B comparison. */
  pinned?: PinnedStrategy | null;
  onPin?: () => void;
  onUnpin?: () => void;
}

/** The engine's 30 h awake safety rule (off without sleep): the threshold for the "awake too long" warning. */
const MAX_AWAKE_H = DEFAULT_PLANNER_SETTINGS.clockMaxAwakeH;

const pct = (part: number, whole: number): number => (whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0);

export function ResultSummary({
  out,
  routeName,
  startLocal,
  timeZone,
  promoted,
  scenarioPowerPct,
  scenarioStopPct,
  confidence,
  pemula,
  previewStatus = null,
  noSleep = false,
  pinned = null,
  onPin,
  onUnpin,
}: Props) {
  const ids = useId();
  const [focusedScenario, setFocusedScenario] = useState<ScenarioName | null>(null);
  const tz = zoneOf(timeZone);
  const base = out.scenarios.base;
  const opt = out.scenarios.optimistic;
  const cons = out.scenarios.conservative;
  // Finish clock per scenario in the event zone; null without a start time (nothing extra is shown then).
  const when = startLocal ? makeWhen(startLocal, timeZone) : null;
  const finishOf = (k: ScenarioName): string | null => (when ? when(out.scenarios[k].totalTimeS) : null);
  const finish = finishOf("base");
  // Range bar on a scale from 0 to the Konservatif total: the band (Optimistis → Konservatif) shows how wide the
  // uncertainty is relative to the whole ride; the marker sits at Perkiraan.
  const bandStart = pct(opt.totalTimeS, cons.totalTimeS);
  const basePos = pct(base.totalTimeS, cons.totalTimeS);
  // Pemula with a start time: the finish clock is the headline, the duration a smaller line.
  const clockHero = pemula && finish !== null;
  // No sleep and more than the safety rule's awake hours in the shown Perkiraan run (riding + stops, sleep excluded).
  const awakeTooLong = noSleep && base.totalTimeS - base.sleepTimeS > MAX_AWAKE_H * 3600;
  // Stacked bars share one scale so the three scenarios compare visually.
  const longest = Math.max(...SCENARIOS.map((k) => out.scenarios[k].totalTimeS));
  const hasStop = SCENARIOS.some((k) => out.scenarios[k].stopTimeS > 0);
  const hasSleep = SCENARIOS.some((k) => out.scenarios[k].sleepCount > 0);

  return (
    <section className="result" data-testid="result" aria-labelledby={`${ids}-title`}>
      <div className="result-header">
        <div className="result-title-row">
          <h2 id={`${ids}-title`}>{out.name ?? routeName ?? "Rute"}</h2>
          <div className="result-tools no-print">
            {onPin && (
              <button type="button" className="btn-subtle" onClick={onPin}>
                {pinned ? "Update pin A" : "Pin A"}
              </button>
            )}
            <PacingExport out={out} routeName={out.name ?? routeName ?? "Rute"} startLocal={startLocal} timeZone={timeZone} />
          </div>
        </div>
        <p className="result-meta">
          <span>
            {(out.distanceM / 1000).toFixed(1)} km · tanjakan {Math.round(out.ascentM)} m
          </span>
          <span className="meta-speed-highlight">
            rata-rata <b>{base.avgMovingSpeedKmh.toFixed(1)} km/j</b> saat gowes
          </span>
        </p>
      </div>

      {pinned && onUnpin && <StrategyCompare pinned={pinned} current={base} onUnpin={onUnpin} />}

      <div className={previewStatus === "stale" ? "hero stale" : "hero"}>
        <div role="status" className="preview-status">
          {previewStatus === "stale" && (
            <p className="preview-stale" data-testid="preview-stale">
              Perbaiki isian untuk memperbarui hasil. Angka di bawah dari pilihan terakhir yang valid.
            </p>
          )}
          {previewStatus === "computing" && (
            <p className="muted computing-row" data-testid="preview-computing">
              <span className="pulse-dot" aria-hidden="true" />
              Menghitung ulang…
            </p>
          )}
        </div>
        <p className="hero-label">
          <span>{clockHero ? "Finish sekitar" : "Perkiraan total waktu"}</span>
          {confidence && <ConfidenceBadge confidence={confidence} hintId={`${ids}-rough`} testId="result-confidence" />}
        </p>
        <div className="hero-summary" aria-live="polite" aria-atomic="true">
          {clockHero ? (
            <>
              <p className="hero-time hero-clock" data-testid="finish-eta">
                <b>{finish}</b> <span className="hero-zone">{tz}</span>
              </p>
              <p className="hero-sub">
                Total waktu <b data-testid="hero-total">{fmtDuration(base.totalTimeS)}</b> (skenario {SCENARIO_LABELS.base})
              </p>
            </>
          ) : (
            <p className="hero-time" data-testid="hero-total">
              {fmtDuration(base.totalTimeS)}
            </p>
          )}
          {clockHero ? null : finish ? (
            <p className="hero-finish" data-testid="finish-eta">
              Finish sekitar <b>{finish}</b> <span className="muted">({tz})</span>
            </p>
          ) : (
            <p className="muted" data-testid="finish-eta-missing">
              Isi waktu start untuk melihat perkiraan jam finish.
            </p>
          )}
          {pemula && (
            <div className="plan" data-testid="plan-line">
              <p className="plan-main">
                {finishOf("conservative") ? (
                  <>
                    Rencanakan finish sekitar <b>{finishOf("conservative")}</b> ({SCENARIO_LABELS.conservative})
                  </>
                ) : (
                  <>
                    Rencanakan waktu tempuh sekitar <b>{fmtDuration(cons.totalTimeS)}</b> ({SCENARIO_LABELS.conservative})
                  </>
                )}
              </p>
              <p className="plan-note">Waktu stop dan tidur bisa beda jauh antar ride, siapin cadangan.</p>
            </div>
          )}
        </div>
        {awakeTooLong && (
          <p className="awake-warn" role="status" data-testid="awake-warning">
            Kamu bakal melek lebih dari {MAX_AWAKE_H} jam. Makin panjang ride, makin kasar perkiraannya.
          </p>
        )}
        {out.sunAtStart && (
          <ul className="chips" data-testid="sun-at-start" aria-label={`Matahari di lokasi start, jam ${tz}`}>
            <li className="chip">Terbit {fmtClock(out.sunAtStart.sunriseMs, timeZone)}</li>
            <li className="chip">Terbenam {fmtClock(out.sunAtStart.sunsetMs, timeZone)}</li>
            {out.sunAtStart.polar && <li className="chip">Polar: {out.sunAtStart.polar}</li>}
          </ul>
        )}
        {confidence && isRough(confidence) && (
          <p id={`${ids}-rough`} className="confidence-hint" data-testid="result-rough-hint">
            {ROUGH_HINT}
          </p>
        )}
      </div>

      <figure className="range" data-testid="range">
        <figcaption className="muted">Rentang perkiraan (skala dari 0 sampai {SCENARIO_LABELS.conservative.toLowerCase()})</figcaption>
        <div
          className="range-track"
          role="img"
          aria-label={
            `Skala dari 0 sampai ${fmtDuration(cons.totalTimeS)}. ` +
            `Paling cepat ${fmtDuration(opt.totalTimeS)}, perkiraan utama ${fmtDuration(base.totalTimeS)}, paling lambat ${fmtDuration(cons.totalTimeS)}` +
            (when ? `. Finish antara ${finishOf("optimistic") ?? ""} dan ${finishOf("conservative") ?? ""}` : "")
          }
        >
          <span className="range-band" style={{ left: `${bandStart}%` }} />
          <span className="range-marker" style={{ left: `${basePos}%` }} />
        </div>
        <div className="range-ends" aria-hidden="true">
          <RangeEnd label={SCENARIO_LABELS.optimistic} total={opt.totalTimeS} finish={finishOf("optimistic")} />
          <RangeEnd label={SCENARIO_LABELS.conservative} total={cons.totalTimeS} finish={finishOf("conservative")} end />
        </div>
      </figure>

      {promoted.length > 0 && (
        <div className="warn" role="status" data-testid="model-warnings">
          <ul>
            {promoted.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="section-head">
        <h3 className="sub-title">Rincian per skenario</h3>
        <span className="hint">Klik kartu untuk lihat porsi waktu</span>
      </div>
      <ul className="scenario-list" data-testid="scenarios">
        {SCENARIOS.map((k) => (
          <ScenarioCard
            key={k}
            name={k}
            s={out.scenarios[k]}
            longest={longest}
            finish={finishOf(k)}
            expanded={focusedScenario === k}
            onToggle={() => setFocusedScenario((cur) => (cur === k ? null : k))}
          />
        ))}
      </ul>
      <p className="legend muted" aria-hidden="true">
        <span className="dot ride" /> gowes
        {hasStop && (
          <>
            {" "}
            <span className="dot stop" /> stop pendek
          </>
        )}
        {hasSleep && (
          <>
            {" "}
            <span className="dot sleep" /> tidur
          </>
        )}
      </p>

      <details className="method" data-testid="method">
        <summary>Cara hitung</summary>
        <ul>
          <li>
            Skenario <b>{SCENARIO_LABELS.base}</b> memakai pengaturan kamu apa adanya. Inilah angka besar di atas.
          </li>
          <li>
            <b>{SCENARIO_LABELS.optimistic}</b>: tenaga {scenarioPowerPct}% lebih kuat, dan waktu stop pendek serta tidur {scenarioStopPct}% lebih singkat.
          </li>
          <li>
            <b>{SCENARIO_LABELS.conservative}</b>: tenaga {scenarioPowerPct}% lebih lemah, dan waktu stop pendek serta tidur {scenarioStopPct}% lebih lama.
          </li>
          <li>Total = gowes + stop pendek + tidur. Gowes malam sudah termasuk di waktu gowes, bukan tambahan.</li>
          <li>Rentang ini gambaran "kalau lancar" sampai "kalau berat", bukan jaminan. Cuaca, jalan, dan kondisi badan tetap bisa bikin beda.</li>
        </ul>
      </details>
    </section>
  );
}

function RangeEnd({ label, total, finish, end = false }: { label: string; total: number; finish: string | null; end?: boolean }) {
  return (
    <span className={end ? "range-end end" : "range-end"}>
      <span>
        <b className="num">{fmtDuration(total)}</b> <small className="muted">{label.toLowerCase()}</small>
      </span>
      {finish && <small className="muted range-finish">Finish {finish}</small>}
    </span>
  );
}

function ScenarioCard({
  name,
  s,
  longest,
  finish,
  expanded,
  onToggle,
}: {
  name: ScenarioName;
  s: RunOutput["scenarios"][ScenarioName];
  longest: number;
  finish: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const ridePct = Math.round(pct(s.movingTimeS, s.totalTimeS));
  const stopPct = Math.round(pct(s.stopTimeS, s.totalTimeS));
  const sleepPct = Math.round(pct(s.sleepTimeS, s.totalTimeS));

  return (
    <li
      className={["scenario", name === "base" ? "main" : "", expanded ? "expanded" : ""].filter(Boolean).join(" ")}
      data-testid={`scenario-${name}`}
      onClick={onToggle}
    >
      <div className="scenario-head">
        <span>{SCENARIO_LABELS[name]}</span>
        <span className="scenario-total">
          <b className="num" data-testid={`total-${name}`}>
            {fmtDuration(s.totalTimeS)}
          </b>
          {finish && (
            <small className="muted" data-testid={`finish-${name}`}>
              Finish {finish}
            </small>
          )}
        </span>
      </div>
      <div className="stack" aria-hidden="true" style={{ width: `${pct(s.totalTimeS, longest)}%` }}>
        <span className="seg ride" style={{ flexGrow: s.movingTimeS }} />
        {s.stopTimeS > 0 && <span className="seg stop" style={{ flexGrow: s.stopTimeS }} />}
        {s.sleepTimeS > 0 && <span className="seg sleep" style={{ flexGrow: s.sleepTimeS }} />}
      </div>
      <dl className="parts">
        <div>
          <dt>Gowes</dt>
          <dd>
            {fmtDuration(s.movingTimeS)}
            {s.nightMovingS > 0 && <small className="muted"> (termasuk {fmtDuration(s.nightMovingS)} malam)</small>}
          </dd>
        </div>
        {s.stopTimeS > 0 && (
          <div>
            <dt>
              Stop pendek <small className="muted">(di luar tidur)</small>
            </dt>
            <dd>{fmtDuration(s.stopTimeS)}</dd>
          </div>
        )}
        {s.sleepCount > 0 && (
          <div data-testid={`sleep-${name}`}>
            <dt>Tidur</dt>
            <dd>
              {fmtDuration(s.sleepTimeS)} ({s.sleepCount}×)
            </dd>
          </div>
        )}
      </dl>
      {expanded && (
        <div className="scenario-extra">
          <span className="share-pill ride">Gowes {ridePct}%</span>
          {s.stopTimeS > 0 && <span className="share-pill stop">Stop {stopPct}%</span>}
          {s.sleepTimeS > 0 && <span className="share-pill sleep">Tidur {sleepPct}%</span>}
          <span className="share-pill neutral">Avg {s.avgMovingSpeedKmh.toFixed(1)} km/j</span>
        </div>
      )}
    </li>
  );
}
