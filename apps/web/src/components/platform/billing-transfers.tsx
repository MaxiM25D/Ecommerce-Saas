"use client";

import { Download, Landmark } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { Field, panelStyles as styles } from "@/components/admin/guided-panel";
import { apiAbsoluteUrl, apiRequest } from "@/lib/api";
import { billingAmount, billingDate, transferStatusLabels, type BillingTransfer, type TransferAccount } from "@/lib/billing-transfer";
import { confirmAction } from "@/lib/confirm-action";

type Account = TransferAccount & { enabled: boolean; updatedAt: string };
type State = "IN_REVIEW" | "PAID" | "REJECTED";
type TransferPage = { payments: BillingTransfer[]; total: number; page: number; pageSize: number };
const endpoint = "/platform/billing";

export function PlatformBillingTransfers() {
  const [account, setAccount] = useState<Account | null>();
  const [page, setPage] = useState(1);
  const [state, setState] = useState<State>("IN_REVIEW");
  const [transfers, setTransfers] = useState<TransferPage | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accountError, setAccountError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<{ account: Account | null }>(endpoint + "/transfer-account", { signal: controller.signal })
      .then(({ account: value }) => setAccount(value))
      .catch((caught: Error) => { if (!controller.signal.aborted) setAccountError(caught.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<TransferPage>(endpoint + "/transfers?status=" + state + "&page=" + page, { signal: controller.signal })
      .then(setTransfers)
      .catch((caught: Error) => { if (!controller.signal.aborted) setError(caught.message); });
    return () => controller.abort();
  }, [state, page, revision]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!(await confirmAction({
      title: "¿Guardar los datos bancarios de InfinityShop?",
      description: "Las nuevas solicitudes mostrarán esta cuenta a los comercios.",
      confirmLabel: "Guardar cuenta",
    }))) return;
    const value = (field: string) => String(form.get(field) ?? "").trim();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ account: Account }>(endpoint + "/transfer-account", {
        method: "PUT",
        body: JSON.stringify({
          enabled: form.has("enabled"), holder: value("holder"), bank: value("bank"), taxId: value("taxId"),
          accountCode: value("accountCode"), alias: value("alias") || null, instructions: value("instructions") || null,
        }),
      });
      setAccount(result.account);
      setNotice("Datos bancarios guardados.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo guardar la cuenta bancaria");
    } finally {
      setBusy(false);
    }
  }

  async function review(payment: BillingTransfer, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const action = form.get("action");
    const rawAmount = String(form.get("amount") ?? "").trim().replace(",", ".");
    const amountInCents = /^\d+(?:\.\d{1,2})?$/.test(rawAmount) ? Math.round(Number(rawAmount) * 100) : 0;
    setError("");
    setNotice("");
    if (action === "approve" && amountInCents !== payment.amountInCents) {
      setError("Ingresá el importe exacto que se acreditó en la cuenta.");
      return;
    }
    if (action === "approve" && !(await confirmAction({
      title: "¿Confirmás que la transferencia se acreditó?",
      description: "Se renovará el plan de " + payment.tenantName + " y se emitirá su constancia de pago.",
      confirmLabel: "Acreditar pago",
    }))) return;
    setBusy(true);
    try {
      await apiRequest(endpoint + "/transfers/" + payment.id + "/review", {
        method: "POST",
        body: JSON.stringify(action === "approve"
          ? { action, operation: form.get("operation"), amountInCents }
          : { action, reason: form.get("reason") }),
      });
      setNotice(action === "approve" ? "Pago acreditado y suscripción renovada." : "Se registró la corrección solicitada.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo revisar la transferencia");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div><h2 className="text-xl font-semibold">Facturación por transferencia</h2><p className="mt-1 text-sm text-stone-600">Configurá la cuenta receptora y verificá los depósitos de las suscripciones.</p></div>
      {error && <p className="rounded-xl bg-red-50 p-4 text-sm text-red-800" role="alert">{error}</p>}
      {notice && <p className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800" role="status">{notice}</p>}
      <section className={styles.card}>
        <h3 className="flex items-center gap-2 font-semibold"><Landmark aria-hidden="true" size={19} /> Cuenta bancaria de InfinityShop</h3>
        {accountError && <p className="mt-3 text-sm text-red-700" role="alert">{accountError}</p>}
        {account === undefined && !accountError && <p className="mt-3 text-sm text-stone-600" role="status">Cargando datos bancarios…</p>}
        {account !== undefined && (
          <form className="mt-5 grid gap-4 sm:grid-cols-2" key={account?.updatedAt ?? "new"} onSubmit={save}>
            <Field label="Titular" help="Como aparece en la cuenta bancaria."><input defaultValue={account?.holder} maxLength={120} minLength={2} name="holder" required /></Field>
            <Field label="Banco o billetera" help="Entidad donde recibirás los pagos."><input defaultValue={account?.bank} maxLength={100} minLength={2} name="bank" required /></Field>
            <Field label="CUIT" help="11 dígitos sin guiones."><input defaultValue={account?.taxId} inputMode="numeric" maxLength={11} name="taxId" pattern="[0-9]{11}" required /></Field>
            <Field label="CBU o CVU" help="22 dígitos sin espacios."><input defaultValue={account?.accountCode} inputMode="numeric" maxLength={22} name="accountCode" pattern="[0-9]{22}" required /></Field>
            <Field label="Alias" help="Opcional."><input defaultValue={account?.alias ?? ""} maxLength={20} name="alias" /></Field>
            <Field label="Instrucciones" help="Opcionales. Se muestran con los datos bancarios."><textarea defaultValue={account?.instructions ?? ""} maxLength={500} name="instructions" /></Field>
            <div className="flex flex-wrap items-center justify-between gap-4 sm:col-span-2">
              <label className="flex items-center gap-2 text-sm font-semibold"><input className="accent-[#6E3482]" defaultChecked={account?.enabled} name="enabled" type="checkbox" /> Habilitar transferencias</label>
              <button className={styles.button} disabled={busy} type="submit">Guardar datos bancarios</button>
            </div>
          </form>
        )}
      </section>
      <section className={styles.card}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h3 className="font-semibold">Transferencias de suscripción</h3><p className="mt-1 text-sm text-stone-600">Compará el comprobante con el movimiento acreditado en la cuenta receptora.</p></div>
          <div className="flex items-end gap-3">
            <label className="block text-xs font-semibold text-stone-600">
              Estado
              <select className="mt-1 block rounded-lg border border-[#e6dfe8] bg-white p-2 text-sm" onChange={(event) => { setTransfers(null); setError(""); setPage(1); setState(event.target.value as State); }} value={state}>
                <option value="IN_REVIEW">En revisión</option><option value="PAID">Acreditadas</option><option value="REJECTED">Requieren corrección</option>
              </select>
            </label>
            <button className="pb-2 text-sm font-semibold text-[#6E3482] underline" onClick={() => { setError(""); setRevision((value) => value + 1); }} type="button">Actualizar</button>
          </div>
        </div>
        {!transfers && !error && <p className="mt-4 text-sm text-stone-600" role="status">Cargando transferencias…</p>}
        {transfers?.payments.length === 0 && <p className="mt-5 rounded-xl bg-stone-50 p-4 text-sm text-stone-600">No hay transferencias en este estado.</p>}
        <ul className="mt-4 space-y-3">
          {transfers?.payments.map((payment) => (
            <li className="rounded-xl border border-[#eee9ef] p-4" key={payment.id}>
              <div className="flex flex-wrap justify-between gap-3">
                <div>
                  <p className="font-semibold">{payment.tenantName} · {billingAmount(payment.amountInCents, payment.currency)}</p>
                  <p className="mt-1 text-xs text-stone-600">{payment.reference} · {billingDate(payment.submittedAt ?? payment.createdAt)} · {transferStatusLabels[payment.status]}</p>
                  <p className="mt-2 text-sm text-stone-700">Cuenta receptora {payment.bankAccount.bank}, {payment.bankAccount.accountCode}</p>
                  <p className="text-sm text-stone-700">Operación informada {payment.reportedOperation}</p>
                  {payment.bankOperation && <p className="text-sm text-stone-700">Operación acreditada {payment.bankOperation}</p>}
                  {payment.rejectionReason && <p className="text-sm text-red-800">{payment.rejectionReason}</p>}
                </div>
                {payment.hasProof && <a className="inline-flex items-center gap-2 self-start font-semibold text-[#6E3482] underline" href={apiAbsoluteUrl(endpoint + "/transfers/" + payment.id + "/proof")} target="_blank" rel="noreferrer"><Download aria-hidden="true" size={15} /> Comprobante</a>}
              </div>
              {payment.status === "IN_REVIEW" && (
                <div className="mt-4 grid gap-4 border-t border-[#eee9ef] pt-4 lg:grid-cols-2">
                  <form className="space-y-3" onSubmit={(event) => void review(payment, event)}>
                    <input name="action" type="hidden" value="approve" />
                    <Field label="Operación acreditada" help="Referencia del extracto bancario."><input defaultValue={payment.reportedOperation ?? ""} maxLength={100} minLength={3} name="operation" required /></Field>
                    <Field label="Importe acreditado en ARS" help="Importe exacto, sin separador de miles."><input inputMode="decimal" name="amount" required /></Field>
                    <button className={styles.button} disabled={busy} type="submit">Acreditar y renovar</button>
                  </form>
                  <form className="space-y-3" onSubmit={(event) => void review(payment, event)}>
                    <input name="action" type="hidden" value="reject" />
                    <Field label="Motivo de la corrección" help="El comercio verá este mensaje al consultar el pago."><textarea maxLength={500} minLength={5} name="reason" required /></Field>
                    <button className="rounded-xl border border-[#e6dfe8] px-4 py-2 text-sm font-semibold text-[#6E3482] disabled:opacity-50" disabled={busy} type="submit">Pedir corrección</button>
                  </form>
                </div>
              )}
            </li>
          ))}
        </ul>
        {transfers && (page > 1 || transfers.total > transfers.pageSize) && (
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
            <button disabled={page <= 1} className="font-semibold underline disabled:no-underline disabled:opacity-40" onClick={() => { setTransfers(null); setPage(page - 1); }} type="button">Anterior</button>
            <span>Página {page} · {transfers.total} registros</span>
            <button disabled={page * transfers.pageSize >= transfers.total} className="font-semibold underline disabled:no-underline disabled:opacity-40" onClick={() => { setTransfers(null); setPage(page + 1); }} type="button">Siguiente</button>
          </div>
        )}
      </section>
    </div>
  );
}
