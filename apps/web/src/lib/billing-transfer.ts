export type TransferAccount = {
  holder: string;
  bank: string;
  taxId: string;
  accountCode: string;
  alias: string | null;
  instructions: string | null;
};

export type BillingTransfer = {
  id: string;
  reference: string;
  tenantName: string;
  planName: string;
  amountInCents: number;
  currency: string;
  status: "AWAITING_PROOF" | "IN_REVIEW" | "REJECTED" | "PAID" | "CANCELED";
  bankAccount: TransferAccount;
  reportedOperation: string | null;
  bankOperation: string | null;
  rejectionReason: string | null;
  submittedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  periodTo: string | null;
  hasProof: boolean;
};

export const transferStatusLabels: Record<BillingTransfer["status"], string> = {
  AWAITING_PROOF: "Falta el comprobante",
  IN_REVIEW: "En revisión",
  REJECTED: "Requiere corrección",
  PAID: "Acreditada",
  CANCELED: "Solicitud cancelada",
};

export function billingAmount(cents: number, currency: string) {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency }).format(cents / 100);
}

const dates = new Intl.DateTimeFormat("es-AR", {
  dateStyle: "short", timeZone: "America/Argentina/Buenos_Aires",
});

export function billingDate(value: string) {
  return dates.format(new Date(value));
}
