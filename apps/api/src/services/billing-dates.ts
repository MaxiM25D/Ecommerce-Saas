const dayMs = 24 * 60 * 60 * 1000;
const calendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit",
});

export function daysUntilBillingDate(date: Date, now = new Date()): number {
  const localDay = (value: Date) => {
    const parts = Object.fromEntries(calendar.formatToParts(value).map((part) => [part.type, part.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  };
  return (localDay(date) - localDay(now)) / dayMs;
}

export function addBillingMonth(date: Date): Date {
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export function subscriptionExpiry(subscription: {
  status: string;
  trialEndsAt: Date | null;
  currentPeriodTo: Date | null;
}) {
  return subscription.status === "TRIALING" ? subscription.trialEndsAt : subscription.currentPeriodTo;
}

export function transferReviewDeadline(expiry: Date | null, now: Date) {
  return expiry && now < expiry ? new Date(expiry.getTime() + 2 * dayMs) : null;
}
