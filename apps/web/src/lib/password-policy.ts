export const passwordWhitespaceError = "La contraseña no puede contener espacios en blanco.";
export const staffPasswordHint = "Usá al menos 8 caracteres, con mayúscula, minúscula, número y símbolo. Sin espacios.";

export function hasPasswordWhitespace(password: string) {
  return /[\s\u0085]/u.test(password);
}

export const staffPasswordRules = [
  { label: "8 caracteres como mínimo", test: (value: string) => value.length >= 8, message: "Usá al menos 8 caracteres." },
  { label: "Una letra mayúscula", test: (value: string) => /[A-Z]/.test(value), message: "Agregá una letra mayúscula." },
  { label: "Una letra minúscula", test: (value: string) => /[a-z]/.test(value), message: "Agregá una letra minúscula." },
  { label: "Un número", test: (value: string) => /\d/.test(value), message: "Agregá un número." },
  { label: "Un símbolo, por ejemplo ! @ #", test: (value: string) => /[^A-Za-z0-9\s\u0085]/u.test(value), message: "Agregá un símbolo, como ! o #." },
  { label: "Sin espacios en blanco", test: (value: string) => value.length > 0 && !hasPasswordWhitespace(value), message: passwordWhitespaceError },
];

export function getNewPasswordError(password: string, account: "staff" | "customer" = "staff") {
  if (hasPasswordWhitespace(password)) return passwordWhitespaceError;
  if (new TextEncoder().encode(password).length > 72)
    return "La contraseña es demasiado larga. Acortala si usás tildes o emojis.";
  if (account === "customer")
    return password.length < 10 ? "Usá al menos 10 caracteres." : undefined;
  return staffPasswordRules.find((rule) => !rule.test(password))?.message;
}
