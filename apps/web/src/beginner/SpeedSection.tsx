import { CLIMB_REF_GRADE_PCT, PRESET_LEVELS, type PlannerSettings, type PresetLevel } from "@urs/engine";
import { FlatSpeedSchema, LEVEL_LABELS, describedBy, fmtNum, inputNum } from "./beginnerLogic";

interface SpeedSectionProps {
  ids: string;
  level: PresetLevel;
  speedManual: boolean;
  onSpeed: (c: PresetLevel | "manual") => void;
  flatRaw: string;
  flatValue: number | undefined;
  baseSettings: PlannerSettings | null;
  onFlatChange: (raw: string) => void;
  onFlatBlur: () => void;
  flatErr: string | null;
  climbShown: string;
  climbDirty: boolean;
  climbDisabledReason: string | null;
  climbBounds: { minKmh: number; maxKmh: number } | null;
  onClimbChange: (raw: string) => void;
  onClimbBlur: () => void;
  climbErr: string | null;
}

export function SpeedSection({
  ids,
  level,
  speedManual,
  onSpeed,
  flatRaw,
  flatValue,
  baseSettings,
  onFlatChange,
  onFlatBlur,
  flatErr,
  climbShown,
  climbDirty,
  climbDisabledReason,
  climbBounds,
  onClimbChange,
  onClimbBlur,
  climbErr,
}: SpeedSectionProps) {
  return (
    <fieldset className="q" data-testid="beginner-level">
      <legend className="q-title">3. Seberapa kencang kamu biasanya gowes?</legend>
      <div className="choices">
        {PRESET_LEVELS.map((l) => (
          <label key={l} className="choice">
            <input type="radio" name={`${ids}-level`} value={l} checked={!speedManual && level === l} onChange={() => onSpeed(l)} />
            <span className="choice-text">
              <span className="choice-title">{LEVEL_LABELS[l].title}</span>
              <small className="hint choice-hint">{LEVEL_LABELS[l].hint}</small>
            </span>
          </label>
        ))}
        {/* Fourth option of the same radio group (arrow keys move through all four), same row style as the levels. */}
        <label className="choice">
          <input type="radio" name={`${ids}-level`} value="manual" checked={speedManual} onChange={() => onSpeed("manual")} />
          <span className="choice-text">
            <span className="choice-title">Atur sendiri</span>
            <small className="hint choice-hint">isi speed datar dan tanjakan sendiri</small>
          </span>
        </label>
      </div>
      {speedManual && (
        <div className="sub-item speed-manual" data-testid="beginner-speed">
          <p className="hint" data-testid="beginner-speed-level-hint">
            Lama stop ikut skala Sedang, kecuali Istirahat total diisi.
          </p>
          <div className="manual-field">
            <label htmlFor={`${ids}-flat`}>Speed datar saat masih segar (km/j)</label>
            <input
              id={`${ids}-flat`}
              name="beginnerFlatSpeedKmh"
              type="number"
              inputMode="decimal"
              min={FlatSpeedSchema.minValue ?? undefined}
              max={FlatSpeedSchema.maxValue ?? undefined}
              step="any"
              placeholder={baseSettings && flatValue === undefined ? inputNum(baseSettings.flatSpeedKmh) : undefined}
              value={flatRaw}
              onChange={(e) => onFlatChange(e.target.value)}
              onBlur={onFlatBlur}
              aria-invalid={Boolean(flatErr)}
              aria-describedby={describedBy(`${ids}-flat-hint`, flatErr && `${ids}-flat-err`)}
            />
            <small id={`${ids}-flat-hint`} className="hint">
              Isi speed kamu di jalan datar waktu badan masih segar, misalnya di jam pertama. Jangan pakai rata-rata satu ride dari Strava, karena capeknya udah dihitung otomatis.
            </small>
            {flatErr && (
              <small id={`${ids}-flat-err`} className="err" data-testid="beginner-flat-error">
                {flatErr}
              </small>
            )}
          </div>
          <div className="manual-field">
            <label htmlFor={`${ids}-climb`}>Speed di tanjakan (km/j)</label>
            <input
              id={`${ids}-climb`}
              name="beginnerClimbSpeedKmh"
              type="number"
              inputMode="decimal"
              min={climbBounds ? climbBounds.minKmh : undefined}
              max={climbBounds ? climbBounds.maxKmh : undefined}
              step={0.1}
              value={climbDisabledReason ? "" : climbShown}
              disabled={Boolean(climbDisabledReason)}
              onChange={(e) => onClimbChange(e.target.value)}
              onBlur={onClimbBlur}
              aria-invalid={Boolean(climbErr)}
              aria-describedby={describedBy(`${ids}-climb-hint`, climbErr && `${ids}-climb-err`)}
              data-dirty={climbDirty ? "true" : "false"}
            />
            <small id={`${ids}-climb-hint`} className={climbDisabledReason ? "err" : "hint"} data-testid="beginner-climb-hint">
              {climbDisabledReason ?? (
                <>
                  Speed di tanjakan sekitar {fmtNum(CLIMB_REF_GRADE_PCT)}%. Angka awalnya estimasi, ganti kalau kamu tau angka sendiri.
                  {climbBounds && " "}
                  {climbBounds && (
                    <span data-testid="beginner-climb-bounds">
                      Masuk akal: {fmtNum(climbBounds.minKmh)}–{fmtNum(climbBounds.maxKmh)} km/j untuk setting kamu.
                    </span>
                  )}
                </>
              )}
            </small>
            {climbErr && (
              <small id={`${ids}-climb-err`} className="err" data-testid="beginner-climb-error">
                {climbErr}
              </small>
            )}
          </div>
        </div>
      )}
    </fieldset>
  );
}
