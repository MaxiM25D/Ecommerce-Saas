"use client";

import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import { useId, useState } from "react";

import { hasPasswordWhitespace, passwordWhitespaceError } from "@/lib/password-policy";

export function PasswordField({
  label,
  name,
  autoComplete,
  variant = "light",
  hint,
  error,
  describedBy,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  name: string;
  autoComplete: "current-password" | "new-password";
  variant?: "dark" | "light";
  hint?: string;
  error?: string;
  describedBy?: string;
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const [containsWhitespace, setContainsWhitespace] = useState(false);
  const message = containsWhitespace ? passwordWhitespaceError : error;
  const description = [describedBy, hint && id + "-hint", message && id + "-error"].filter(Boolean).join(" ");
  const dark = variant === "dark";
  const surface = dark ? "bg-white/[.045] text-white" : "bg-stone-50 text-stone-900";
  const border = message
    ? "border-red-500 focus-within:ring-red-500/20"
    : dark
      ? "border-white/15 focus-within:border-fuchsia-400/70 focus-within:ring-fuchsia-400/15"
      : "border-stone-200 focus-within:border-fuchsia-700/60 focus-within:ring-fuchsia-700/10";
  const ToggleIcon = visible ? EyeOff : Eye;

  return (
    <div className="space-y-1.5">
      <label className={dark ? "block text-sm font-medium text-white/80" : "block text-sm font-semibold text-stone-700"} htmlFor={id}>
        {label}
      </label>
      <div
        className={`flex min-h-12 items-center gap-3 rounded-xl border px-3 transition focus-within:ring-2 ${surface} ${border}`}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false);
        }}
      >
        <LockKeyhole aria-hidden="true" className={dark ? "shrink-0 text-white/40" : "shrink-0 text-stone-500"} size={16} />
        <input
          aria-describedby={description || undefined}
          aria-invalid={Boolean(message)}
          autoCapitalize="none"
          autoComplete={autoComplete}
          autoCorrect="off"
          className={`min-w-0 flex-1 bg-transparent py-3 text-base outline-none sm:text-sm [&::-ms-reveal]:hidden ${dark ? "placeholder:text-white/35" : "placeholder:text-stone-500"}`}
          id={id}
          name={name}
          onChange={(event) => {
            const nextValue = event.currentTarget.value;
            setContainsWhitespace(autoComplete === "new-password" && hasPasswordWhitespace(nextValue));
            onChange?.(nextValue);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter") setVisible(false);
          }}
          placeholder={placeholder}
          required
          spellCheck={false}
          type={visible ? "text" : "password"}
          value={value}
        />
        <button
          aria-controls={id}
          aria-label={`${visible ? "Ocultar" : "Mostrar"} ${label.toLowerCase()}`}
          className={`-mr-1 grid size-10 shrink-0 place-items-center rounded-lg transition focus-visible:outline-2 focus-visible:outline-offset-2 ${dark ? "text-white/70 hover:bg-white/10 hover:text-white" : "text-stone-600 hover:bg-stone-200 hover:text-stone-900"}`}
          onClick={() => setVisible((current) => !current)}
          type="button"
        >
          <ToggleIcon aria-hidden="true" size={18} />
        </button>
      </div>
      {hint && <p className={`text-xs leading-5 ${dark ? "text-white/65" : "text-stone-600"}`} id={id + "-hint"}>{hint}</p>}
      {message && <p className={`text-xs font-medium leading-5 ${dark ? "text-red-300" : "text-red-700"}`} id={id + "-error"} role="alert">{message}</p>}
    </div>
  );
}
