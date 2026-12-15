import { PDFDocument, StandardFonts, breakTextIntoLines, rgb } from "pdf-lib";
import type { SaasTransferPaymentModel } from "@infinityshop/database";

import { transferAccountSnapshotSchema } from "../modules/billing/transfer-schemas.js";

const dates = new Intl.DateTimeFormat("es-AR", { dateStyle: "long", timeZone: "America/Argentina/Buenos_Aires" });

export async function transferReceiptPdf(payment: SaasTransferPaymentModel) {
  if (!payment.paidAt || !payment.periodFrom || !payment.periodTo || !payment.bankOperation) {
    throw new Error("La constancia requiere una transferencia acreditada");
  }
  const bank = transferAccountSnapshotSchema.parse(payment.bankAccount);
  const document = await PDFDocument.create();
  document.setTitle("Constancia de pago " + payment.reference);
  document.setAuthor("InfinityShop");
  document.setCreationDate(payment.paidAt);
  document.setModificationDate(payment.paidAt);
  const page = document.addPage([595, 842]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(font.getCharacterSet());
  const ink = rgb(0.15, 0.1, 0.18);
  const muted = rgb(0.38, 0.31, 0.41);
  const purple = rgb(0.29, 0.13, 0.36);
  const safe = (value: string) => Array.from(value.normalize("NFC"), (char) =>
    /\s/u.test(char) ? " " : supported.has(char.codePointAt(0)!) ? char : "?").join("");

  page.drawRectangle({ x: 0, y: 666, width: 595, height: 176, color: purple });
  page.drawText("InfinityShop", { x: 48, y: 785, size: 13, font: bold, color: rgb(1, 1, 1) });
  page.drawText("Constancia de pago", { x: 48, y: 734, size: 28, font: bold, color: rgb(1, 1, 1) });
  page.drawText(payment.reference, { x: 48, y: 703, size: 12, font, color: rgb(0.94, 0.88, 0.97) });

  const fields = [
    ["Comercio", payment.tenantName],
    ["Suscripción", payment.planName],
    ["Importe acreditado", new Intl.NumberFormat("es-AR", { style: "currency", currency: payment.currency }).format(payment.amountInCents / 100)],
    ["Medio de pago", "Transferencia bancaria"],
    ["Referencia bancaria", payment.bankOperation],
    ["Fecha de confirmación", dates.format(payment.paidAt)],
    ["Período cubierto", dates.format(payment.periodFrom) + " al " + dates.format(payment.periodTo)],
    ["Titular de la cuenta receptora", bank.holder + " (CUIT " + bank.taxId + ")"],
  ];
  let y = 622;
  for (const [label, value] of fields) {
    page.drawText(label!, { x: 48, y, size: 10, font: bold, color: muted });
    const width = (value: string) => font.widthOfTextAtSize(value, 13);
    const printable = safe(value!);
    const wordBreaks = printable.split(" ").some((word) => width(word) > 495) ? [""] : [" "];
    const lines = breakTextIntoLines(printable, wordBreaks, 495, width);
    page.drawText(lines.join("\n"), { x: 48, y: y - 18, size: 13, font, color: ink, lineHeight: 15 });
    y -= 49 + (lines.length - 1) * 15;
  }
  page.drawLine({ start: { x: 48, y: 116 }, end: { x: 547, y: 116 }, thickness: 1, color: rgb(0.89, 0.85, 0.91) });
  page.drawText("X   DOCUMENTO NO VÁLIDO COMO FACTURA", { x: 48, y: 91, size: 10, font: bold, color: muted });
  return Buffer.from(await document.save());
}
