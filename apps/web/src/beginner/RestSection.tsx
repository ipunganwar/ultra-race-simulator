import {
  DEFAULT_PLANNER_SETTINGS,
  REST_STYLES,
  SLEEP_HOURS_MAX,
  SLEEP_HOURS_MIN,
  SLEEP_HOURS_NONE,
  SLEEP_HOURS_STEP,
  SLEEP_HOUR_OPTIONS,
  type RestStyle,
} from "@urs/engine";
import { REST_LABELS, describedBy, fmtHours, fmtNum, type SleepChoice } from "./beginnerLogic";

interface RestSectionProps {
  ids: string;
  restStyle: RestStyle;
  onRestStyle: (r: RestStyle) => void;
  choice: SleepChoice;
  onChoice: (c: SleepChoice) => void;
  manual: boolean;
  sleepRaw: string;
  onSleepChange: (raw: string) => void;
  onSleepBlur: () => void;
  sleepErr: string | null;
  sleepCountHint: string | null;
  shortSleep: boolean;
  noSleep: boolean;
  restShown: string;
  restMax: number | undefined;
  restDisabledReason: string | null;
  onRestChange: (raw: string) => void;
  onRestBlur: () => void;
  restErr: string | null;
}

export function RestSection({
  ids,
  restStyle,
  onRestStyle,
  choice,
  onChoice,
  manual,
  sleepRaw,
  onSleepChange,
  onSleepBlur,
  sleepErr,
  sleepCountHint,
  shortSleep,
  noSleep,
  restShown,
  restMax,
  restDisabledReason,
  onRestChange,
  onRestBlur,
  restErr,
}: RestSectionProps) {
  return (
    <fieldset className="q">
      <legend className="q-title">4. Gaya istirahat</legend>
      <div className="choices">
        {REST_STYLES.map((r) => (
          <label key={r} className="choice">
            <input type="radio" name={`${ids}-rest`} value={r} checked={restStyle === r} onChange={() => onRestStyle(r)} />
            <span className="choice-text">
              <span className="choice-title">{REST_LABELS[r].title}</span>
              <small className="hint choice-hint">{REST_LABELS[r].hint}</small>
            </span>
          </label>
        ))}
      </div>
      <fieldset
        className="sub-choice"
        aria-describedby={describedBy(shortSleep && !manual && `${ids}-short-sleep`, noSleep && !manual && `${ids}-no-sleep`)}
        data-testid="beginner-sleep"
      >
        <legend>{restStyle === "gas-terus" ? "Sekali tidur berapa jam?" : "Tidur berapa jam tiap malam?"}</legend>
        <div className="chip-radios">
          {/* First in every rest style's row (also Gas terus: allowed, same line). */}
          <label className="chip-radio">
            <input type="radio" name={`${ids}-sleep-choice`} checked={choice === "none"} onChange={() => onChoice("none")} />
            Tanpa tidur
          </label>
          {restStyle !== "gas-terus" && (
            <label className="chip-radio">
              <input type="radio" name={`${ids}-sleep-choice`} checked={choice === "pagi"} onChange={() => onChoice("pagi")} />
              Sampai pagi
            </label>
          )}
          {SLEEP_HOUR_OPTIONS.map((h) => (
            <label key={h} className="chip-radio">
              <input type="radio" name={`${ids}-sleep-choice`} checked={choice === h} onChange={() => onChoice(h)} />
              {fmtHours(h)}
            </label>
          ))}
          <label className="chip-radio">
            <input type="radio" name={`${ids}-sleep-choice`} checked={manual} onChange={() => onChoice("manual")} />
            Atur sendiri
          </label>
        </div>
        {manual && (
          <div className="manual-field" data-testid="beginner-manual">
            <label htmlFor={`${ids}-sleep`}>Tidur per malam (jam)</label>
            <input
              id={`${ids}-sleep`}
              name="beginnerSleepHours"
              type="number"
              inputMode="decimal"
              min={SLEEP_HOURS_MIN}
              max={SLEEP_HOURS_MAX}
              step={SLEEP_HOURS_STEP}
              value={sleepRaw}
              onChange={(e) => onSleepChange(e.target.value)}
              onBlur={onSleepBlur}
              aria-invalid={Boolean(sleepErr)}
              aria-describedby={describedBy(
                `${ids}-sleep-hint`,
                sleepErr && `${ids}-sleep-err`,
                shortSleep && `${ids}-short-sleep`,
                noSleep && `${ids}-no-sleep`,
              )}
            />
            <small id={`${ids}-sleep-hint`} className="hint" data-testid="beginner-sleep-hint">
              Kosong = ikut preset. {fmtNum(SLEEP_HOURS_NONE)} = tanpa tidur sama sekali. Mau tidur kalau udah ngantuk berat aja? Pilih Gas terus.
              {sleepCountHint && (
                <>
                  {" "}
                  <span data-testid="beginner-sleep-count">{sleepCountHint}.</span>
                </>
              )}
            </small>
            {sleepErr && (
              <small id={`${ids}-sleep-err`} className="err" data-testid="beginner-sleep-error">
                {sleepErr}
              </small>
            )}
          </div>
        )}
        {noSleep && (
          <small id={`${ids}-no-sleep`} className="hint no-sleep" data-testid="beginner-no-sleep">
            Tanpa tidur, batas aman {fmtNum(DEFAULT_PLANNER_SETTINGS.clockMaxAwakeH)} jam melek nggak dipakai. Hasilnya perkiraan kasar.
          </small>
        )}
        {shortSleep && (
          <small id={`${ids}-short-sleep`} className="hint short-sleep" data-testid="beginner-short-sleep">
            Tidur pendek bikin perkiraan cenderung terlalu cepat, siapin cadangan waktu.
          </small>
        )}
      </fieldset>

      {/* Always visible, optional, separate from the sleep chips. */}
      <div className="sub-item manual-field" data-testid="beginner-rest-total">
        <label htmlFor={`${ids}-rest`}>Istirahat total (jam)</label>
        <input
          id={`${ids}-rest`}
          name="beginnerRestTotalHours"
          type="number"
          inputMode="decimal"
          min={0}
          max={restMax}
          step="any"
          value={restShown}
          disabled={restDisabledReason !== null}
          onChange={(e) => onRestChange(e.target.value)}
          onBlur={onRestBlur}
          aria-invalid={Boolean(restErr)}
          aria-describedby={describedBy(`${ids}-rest-hint`, restDisabledReason === null && `${ids}-rest-route`, restErr && `${ids}-rest-err`)}
        />
        <small id={`${ids}-rest-hint`} className="hint" data-testid="beginner-rest-hint">
          {restDisabledReason ?? "Opsional. Total semua stop pendek di rute ini, di luar tidur. Kosong = ikut preset."}
        </small>
        {restDisabledReason === null && (
          <small id={`${ids}-rest-route`} className="hint" data-testid="beginner-rest-route">
            Dihitung ulang dari jarak rute ini.
          </small>
        )}
        {restErr && (
          <small id={`${ids}-rest-err`} className="err" data-testid="beginner-rest-error">
            {restErr}
          </small>
        )}
      </div>
    </fieldset>
  );
}
