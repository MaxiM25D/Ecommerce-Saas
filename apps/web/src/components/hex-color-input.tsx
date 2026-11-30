"use client";

import { useId, useState } from "react";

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
        <span
          aria-hidden="true"
          className="h-7 w-7 shrink-0 rounded-lg border border-black/10 shadow-inner"
          style={{ backgroundColor: normalized ?? value }}
        />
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
