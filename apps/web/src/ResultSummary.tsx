import { useId } from "react";
import type { ScenarioName } from "@urs/engine";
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
  confidence: string | null;
}

const pct = (part: number, whole: number): number => (whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0);

export function ResultSummary({ out, routeName, startLocal, timeZone, promoted, scenarioPowerPct, scenarioStopPct, confidence }: Props) {
  const ids = useId();
  const tz = zoneOf(timeZone);
  const base = out.scenarios.base;
  const opt = out.scenarios.optimistic;
  const cons = out.scenarios.conservative;
  const finish = startLocal ? makeWhen(startLocal, timeZone)(base.totalTimeS) : null;
  // Range bar: optimistic … conservative, base marker in between.
  const span = cons.totalTimeS - opt.totalTimeS;
  const basePos = span > 0 ? pct(base.totalTimeS - opt.totalTimeS, span) : 50;
  // Stacked bars share one scale so the three scenarios compare visually.
  const longest = Math.max(...SCENARIOS.map((k) => out.scenarios[k].totalTimeS));
  const hasStop = SCENARIOS.some((k) => out.scenarios[k].stopTimeS > 0);
  const hasSleep = SCENARIOS.some((k) => out.scenarios[k].sleepCount > 0);

  return (
    <section className="result" data-testid="result" aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`}>{out.name ?? routeName ?? "Rute"}</h2>
      <p className="result-meta">
        {(out.distanceM / 1000).toFixed(1)} km · tanjakan {Math.round(out.ascentM)} m · rata-rata {base.avgMovingSpeedKmh.toFixed(1)} km/j saat gowes
      </p>

      <div className="hero">
        <p className="hero-label">Perkiraan waktu tempuh</p>
        <p className="hero-time" data-testid="hero-total">
          {fmtDuration(base.totalTimeS)}
        </p>
        {finish ? (
          <p className="hero-finish" data-testid="finish-eta">
            Finish sekitar <b>{finish}</b> <span className="muted">({tz})</span>
          </p>
        ) : (
          <p className="muted" data-testid="finish-eta-missing">
            Isi waktu start untuk melihat perkiraan jam finish.
          </p>
        )}
        {confidence && (
          <p>
            <span className={confidence === "dikalibrasi" ? "badge ok" : "badge rough"} data-testid="result-confidence">
              {confidence}
            </span>
          </p>
        )}
      </div>

      <figure className="range" data-testid="range">
        <figcaption className="muted">Rentang perkiraan</figcaption>
        <div
          className="range-track"
          role="img"
          aria-label={`Paling cepat ${fmtDuration(opt.totalTimeS)}, perkiraan utama ${fmtDuration(base.totalTimeS)}, paling lambat ${fmtDuration(cons.totalTimeS)}`}
        >
          <span className="range-marker" style={{ left: `${basePos}%` }} />
        </div>
        <div className="range-ends" aria-hidden="true">
          <span>
            {fmtDuration(opt.totalTimeS)} <small className="muted">{SCENARIO_LABELS.optimistic.toLowerCase()}</small>
          </span>
          <span>
            {fmtDuration(cons.totalTimeS)} <small className="muted">{SCENARIO_LABELS.conservative.toLowerCase()}</small>
          </span>
        </div>
      </figure>

      {out.sunAtStart && (
        <ul className="chips" data-testid="sun-at-start" aria-label={`Matahari di lokasi start, jam ${tz}`}>
          <li className="chip">Terbit {fmtClock(out.sunAtStart.sunriseMs, timeZone)}</li>
          <li className="chip">Terbenam {fmtClock(out.sunAtStart.sunsetMs, timeZone)}</li>
          {out.sunAtStart.polar && <li className="chip">Polar: {out.sunAtStart.polar}</li>}
        </ul>
      )}

      {promoted.length > 0 && (
        <div className="warn" role="status" data-testid="model-warnings">
          <ul>
            {promoted.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <h3 className="sub-title">Rincian per skenario</h3>
      <ul className="scenario-list" data-testid="scenarios">
        {SCENARIOS.map((k) => (
          <ScenarioCard key={k} name={k} s={out.scenarios[k]} longest={longest} />
        ))}
      </ul>
      <p className="legend muted" aria-hidden="true">
        <span className="dot ride" /> gowes
        {hasStop && (
          <>
            {" "}
            <span className="dot stop" /> berhenti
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
            <b>{SCENARIO_LABELS.base}</b> memakai pengaturan kamu apa adanya. Inilah angka besar di atas.
          </li>
          <li>
            <b>{SCENARIO_LABELS.optimistic}</b>: tenaga {scenarioPowerPct}% lebih kuat, dan waktu berhenti serta tidur {scenarioStopPct}% lebih singkat.
          </li>
          <li>
            <b>{SCENARIO_LABELS.conservative}</b>: tenaga {scenarioPowerPct}% lebih lemah, dan waktu berhenti serta tidur {scenarioStopPct}% lebih lama.
          </li>
          <li>Total = gowes + berhenti + tidur. Gowes malam sudah termasuk di waktu gowes, bukan tambahan.</li>
          <li>Rentang ini gambaran "kalau lancar" sampai "kalau berat", bukan jaminan. Cuaca, jalan, dan kondisi badan tetap bisa bikin beda.</li>
        </ul>
      </details>
    </section>
  );
}

function ScenarioCard({ name, s, longest }: { name: ScenarioName; s: RunOutput["scenarios"][ScenarioName]; longest: number }) {
  return (
    <li className={name === "base" ? "scenario main" : "scenario"} data-testid={`scenario-${name}`}>
      <div className="scenario-head">
        <span>{SCENARIO_LABELS[name]}</span>
        <b data-testid={`total-${name}`}>{fmtDuration(s.totalTimeS)}</b>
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
            <dt>Berhenti</dt>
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
    </li>
  );
}
