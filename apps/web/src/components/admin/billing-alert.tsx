"use client";

import { useEffect, useState } from "react";
import { Bell } from "lucide-react";

import { apiRequest } from "@/lib/api";
import { billingDate } from "@/lib/billing-transfer";

type Alert = {
  state: "review" | "expired" | "automatic" | "trial" | "due" | "ending";
  expiresAt: string | null;
  days: number | null;
  reference: string | null;
};

export function BillingAlert({ revision, onOpenPlan }: { revision: number; onOpenPlan: () => void }) {
  const [alert, setAlert] = useState<Alert | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void apiRequest<{ alert: Alert | null }>("/billing/alert", { signal: controller.signal })
      .then(({ alert: value }) => setAlert(value)).catch(() => undefined);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [revision]);
  if (!alert) return null;

  const expiry = alert.expiresAt ? billingDate(alert.expiresAt) : "";
  const due = alert.days === 0 ? "hoy" : "el " + expiry;
  const message = {
    review: "Recibimos tu comprobante. La transferencia está en revisión.",
    expired: "Tu suscripción necesita regularizarse.",
    automatic: "El próximo cobro automático está previsto para " + due + ".",
    trial: "Tu período de prueba vence " + due + ".",
    due: "Tu suscripción vence " + due + ".",
    ending: "Tu suscripción tiene una cancelación programada para " + due + ".",
  }[alert.state];
  const tone = alert.state === "expired" ? "border-red-200 bg-red-50 text-red-900"
    : alert.state === "review" || alert.state === "automatic" ? "border-violet-200 bg-violet-50 text-violet-900"
      : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <div className={"flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3 text-sm sm:px-8 lg:px-10 " + tone} role="status">
      <p className="flex items-center gap-2"><Bell aria-hidden="true" className="shrink-0" size={16} /> {message}</p>
      <button className="font-semibold underline underline-offset-2" onClick={onOpenPlan} type="button">Ver Plan y uso</button>
    </div>
  );
}
