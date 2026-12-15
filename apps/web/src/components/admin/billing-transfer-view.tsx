"use client";

import { Copy, Download, Landmark } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { apiAbsoluteUrl, apiRequest } from "@/lib/api";
import { billingAmount, billingDate, transferStatusLabels, type BillingTransfer } from "@/lib/billing-transfer";
import { Field, panelStyles as styles } from "./guided-panel";

const endpoint = "/billing/bank-transfers";
type TransferData = { enabled: boolean; blockedReason: string | null; open: BillingTransfer | null; history: BillingTransfer[] };

export function BillingTransferView({ emailVerified, onBillingChanged }: {
  emailVerified: boolean;
  onBillingChanged: () => void;
}) {
  const [data, setData] = useState<TransferData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => setData(await apiRequest<TransferData>(endpoint)), []);

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<TransferData>(endpoint, { signal: controller.signal }).then(setData).catch((caught: Error) => {
      if (!controller.signal.aborted) setError(caught.message);
    });
    return () => controller.abort();
  }, []);

  async function act(path: string, message: string, body?: FormData) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(path, { method: "POST", body });
      onBillingChanged();
      await load();
      setNotice(message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo completar la operación");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data?.open) return;
    void act(endpoint + "/" + data.open.id + "/proof", "Recibimos tu comprobante y lo estamos revisando.", new FormData(event.currentTarget));
  }

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + " copiado.");
    } catch {
      setError("No pudimos copiar el dato. Podés seleccionarlo y copiarlo desde la pantalla.");
    }
  }

  const open = data?.open;
  const history = data?.history.filter((payment) => payment.id !== open?.id) ?? [];

  async function refresh() {
    setError("");
    try {
      await load();
      onBillingChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo actualizar la transferencia");
    }
  }

  return (
    <section className="rounded-[1.5rem] border border-[#e6dfe8] bg-white p-6" aria-labelledby="bank-transfer-heading">
      <div className="flex flex-wrap items-start gap-3">
        <Landmark aria-hidden="true" className="mt-0.5 shrink-0 text-[#6E3482]" size={20} />
        <div>
          <h3 className="font-semibold" id="bank-transfer-heading">Pagar por transferencia</h3>
          <p className="mt-1 text-sm text-[#66586a]">Transferí desde tu banco y adjuntá el comprobante para renovar el plan.</p>
        </div>
        {data && (open || history.length > 0) && <button className="ml-auto text-sm font-semibold text-[#6E3482] underline" disabled={busy} onClick={() => void refresh()} type="button">Actualizar estado</button>}
      </div>
      {!data && !error && <p className="mt-4 text-sm text-stone-600" role="status">Cargando transferencias…</p>}
      {!data && error && <button className="mt-3 text-sm font-semibold underline" onClick={() => { setError(""); void load().catch((caught: Error) => setError(caught.message)); }} type="button">Volver a intentar</button>}
      {data && !open && (
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {data.enabled && !data.blockedReason
            ? <button className={styles.button} disabled={busy || !emailVerified} onClick={() => void act(endpoint, "Solicitud creada. Ya podés consultar los datos bancarios.")} type="button">Ver datos para transferir</button>
            : <p className="text-sm text-stone-600">{data.enabled ? data.blockedReason : "La transferencia bancaria todavía no está habilitada."}</p>}
          {data.enabled && !emailVerified && <p className="text-sm text-stone-600">Verificá tu email para iniciar la renovación.</p>}
        </div>
      )}
      {open && (
        <div className="mt-5 space-y-5">
          <div className="flex flex-wrap justify-between gap-2 rounded-xl bg-[#f7f1fa] px-4 py-3 text-sm">
            <span className="font-semibold text-[#49225B]">{transferStatusLabels[open.status]} · {open.reference}</span>
            <strong>{billingAmount(open.amountInCents, open.currency)}</strong>
          </div>
          {open.status === "AWAITING_PROOF" ? (
            <>
              <dl className="grid gap-4 sm:grid-cols-2">
                {[
                  { label: "Titular", value: open.bankAccount.holder },
                  { label: "Banco", value: open.bankAccount.bank },
                  { label: "CUIT", value: open.bankAccount.taxId },
                  { label: "CBU o CVU", value: open.bankAccount.accountCode, copyable: true },
                  { label: "Alias", value: open.bankAccount.alias, copyable: true },
                ].filter(({ value }) => value).map(({ label, value, copyable }) => (
                  <div className="rounded-xl border border-[#eee9ef] px-3 py-2" key={label}>
                    <dt className="text-xs font-semibold text-stone-600">{label}</dt>
                    <dd className="mt-1 flex flex-wrap items-center gap-2 break-all text-sm font-semibold">
                      {value}
                      {copyable && value && <button aria-label={"Copiar " + label} className="rounded-md p-1.5 text-[#6E3482] hover:bg-[#f7f1fa]" onClick={() => void copy(label, value)} type="button"><Copy aria-hidden="true" size={15} /></button>}
                    </dd>
                  </div>
                ))}
              </dl>
              {open.bankAccount.instructions && <p className="whitespace-pre-wrap text-sm text-stone-600">{open.bankAccount.instructions}</p>}
              <form className="space-y-4" key={open.id} onSubmit={submit}>
                <Field label="Número de operación" help="Figura en el comprobante del banco.">
                  <input autoComplete="off" maxLength={100} minLength={3} name="operation" required />
                </Field>
                <Field label="Comprobante" help="PDF, JPG, PNG o WEBP de hasta 8 MB.">
                  <input accept="application/pdf,image/jpeg,image/png,image/webp" name="receipt" required type="file" />
                </Field>
                <div className="flex flex-wrap items-center gap-4">
                  <button className={styles.button} disabled={busy || !emailVerified} type="submit">Enviar comprobante</button>
                  <button className="text-sm font-semibold text-stone-600 underline" disabled={busy} onClick={() => void act(endpoint + "/" + open.id + "/cancel", "Solicitud cancelada.")} type="button">Cancelar solicitud</button>
                </div>
              </form>
            </>
          ) : <p className="text-sm text-stone-700">InfinityShop va a confirmar la renovación una vez acreditada la transferencia.</p>}
        </div>
      )}
      {notice && <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{notice}</p>}
      {error && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
      {history.length > 0 && (
        <div className="mt-6 border-t border-[#eee9ef] pt-5">
          <h4 className="font-semibold">Historial de transferencias</h4>
          <ul className="mt-2 divide-y divide-[#eee9ef]">
            {history.map((payment) => (
              <li className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm" key={payment.id}>
                <div>
                  <p className="font-semibold">{payment.reference} · {billingAmount(payment.amountInCents, payment.currency)}</p>
                  <p className="text-xs text-stone-600">{billingDate(payment.createdAt)} · {transferStatusLabels[payment.status]}</p>
                  {payment.rejectionReason && <p className="mt-1 text-xs text-red-800">{payment.rejectionReason}</p>}
                </div>
                {payment.status === "PAID" && (
                  <a className="inline-flex items-center gap-2 font-semibold text-[#6E3482] underline" href={apiAbsoluteUrl(endpoint + "/" + payment.id + "/receipt")}><Download aria-hidden="true" size={15} /> Constancia PDF</a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
