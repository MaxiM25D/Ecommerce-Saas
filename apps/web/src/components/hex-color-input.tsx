"use client";

import { useId, useState } from "react";
import { Pipette } from "lucide-react";

type HexColorInputProps = {
  ariaLabel: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  value: string;
};

function normalizeHexColor(value: string) {
  const compact = value.trim().toUpperCase();
  const withPrefix = compact.startsWith("#") ? compact : `#${compact}`;
  return /^#[0-9A-F]{6}$/.test(withPrefix) ? withPrefix : null;
}

export function HexColorInput({ ariaLabel, disabled = false, onChange, value }: HexColorInputProps) {
  const errorId = useId();
  const [touched, setTouched] = useState(false);
  const normalized = normalizeHexColor(value);
  const invalid = touched && normalized === null;

  function update(nextValue: string) {
    const nextText = nextValue.replace(/\s/g, "").toUpperCase().slice(0, 7);
    setTouched(true);
    onChange(nextText);
  }

  function finishEditing() {
    setTouched(true);
    if (normalized && normalized !== value) onChange(normalized);
  }

  return (
    <div>
      <div className={`flex h-12 items-center gap-3 rounded-xl border bg-white px-3 transition ${invalid ? "border-red-400 ring-4 ring-red-100" : "border-[#ded6e1] focus-within:border-[#A56ABD] focus-within:ring-4 focus-within:ring-[#A56ABD]/10"} ${disabled ? "bg-[#f4f1f5] opacity-60" : ""}`}>
        <label
          className="relative grid h-8 w-10 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-lg border border-black/10 shadow-inner transition hover:scale-105 focus-within:ring-2 focus-within:ring-[#A56ABD] focus-within:ring-offset-2"
          style={{ backgroundColor: normalized ?? "#6E3482" }}
          title="Abrir paleta visual y cuentagotas"
        >
          <span className="sr-only">Abrir paleta visual para {ariaLabel.toLowerCase()}</span>
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center bg-black/10 text-white drop-shadow-md"><Pipette className="h-4 w-4" /></span>
          <input
            aria-label={`Abrir paleta visual para ${ariaLabel.toLowerCase()}`}
            className="absolute inset-0 z-10 h-full! w-full! cursor-pointer rounded-none! border-0! p-0! opacity-0"
            disabled={disabled}
            onChange={(event) => {
              setTouched(false);
              onChange(event.target.value.toUpperCase());
            }}
            type="color"
            value={normalized ?? "#6E3482"}
          />
        </label>
        <input
          aria-describedby={invalid ? errorId : undefined}
          aria-invalid={invalid}
          aria-label={ariaLabel}
          autoCapitalize="characters"
          autoComplete="off"
          className="min-w-0 flex-1 rounded-none! border-0! bg-transparent! p-0! font-mono text-sm font-semibold tracking-[0.08em] text-[#3c303f] outline-none disabled:cursor-not-allowed disabled:bg-transparent!"
          disabled={disabled}
          inputMode="text"
          maxLength={7}
          onBlur={finishEditing}
          onChange={(event) => update(event.target.value)}
          placeholder="#6E3482"
          spellCheck={false}
          value={value.toUpperCase()}
        />
        <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#918495]">HEX</span>
      </div>
      {invalid && <p className="mt-2 text-xs text-red-600" id={errorId}>Usá el formato #RRGGBB, por ejemplo #6E3482.</p>}
    </div>
  );
}
