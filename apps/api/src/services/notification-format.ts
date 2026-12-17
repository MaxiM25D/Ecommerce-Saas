export function formatNotificationTotal(totalInCents: number, currency: string): string {
  const amount = totalInCents / 100;
  return /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat("es-AR", { style: "currency", currency }).format(amount)
    : `${amount.toLocaleString("es-AR")} ${currency}`;
}
