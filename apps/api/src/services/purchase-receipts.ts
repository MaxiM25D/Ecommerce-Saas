import type { Response } from "express";
import { PDFDocument, StandardFonts, breakTextIntoLines, rgb } from "pdf-lib";
import type { OrderGetPayload, OrderWhereInput, PaymentMethod } from "@infinityshop/database";

import { formatNotificationTotal } from "./notification-format.js";

export const paidSale = {
  paymentStatus: "APPROVED",
  status: { not: "CANCELLED" },
  stockStatus: { not: "RELEASED" },
} satisfies OrderWhereInput;

export const purchaseReceiptSelection = {
  number: true,
  channel: true,
  customerName: true,
  currency: true,
  paymentMethod: true,
  paidAt: true,
  createdAt: true,
  subtotalInCents: true,
  paymentDiscountInCents: true,
  discountInCents: true,
  shippingInCents: true,
  totalInCents: true,
  tenant: { select: { name: true } },
  items: {
    orderBy: { id: "asc" as const },
    select: { productName: true, variantName: true, quantity: true, unitPriceInCents: true, subtotalInCents: true },
  },
} as const;

type PurchaseReceipt = OrderGetPayload<{ select: typeof purchaseReceiptSelection }>;

const paymentLabels: Record<PaymentMethod, string> = {
  BANK_TRANSFER: "Transferencia", MERCADO_PAGO: "Mercado Pago", CASH: "Efectivo",
  CARD_EXTERNAL: "Tarjeta / posnet", MERCADO_PAGO_EXTERNAL: "Mercado Pago", OTHER: "Otro",
};
const dateTime = new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" });

export function purchaseReceiptFilename(number: number) {
  return `comprobante-compra-${number}.pdf`;
}

export function whatsappRecipient(phone: string | null) {
  const input = phone?.trim().replace(/[().\s-]/g, "") ?? "";
  const international = input.match(/^(?:\+|00)([1-9]\d{7,14})$/)?.[1];
  if (international) return international;
  if (/^54(?:9)?[1-3]\d{9}$/.test(input)) return input;
  const national = input.replace(/^0/, "");
  const mobileWithPrefix = national.match(/^([1-3]\d{1,3})15(\d{6,8})$/);
  if (mobileWithPrefix && national.length === 12) return `549${mobileWithPrefix[1]}${mobileWithPrefix[2]}`;
  return /^[1-3]\d{9}$/.test(national) ? `549${national}` : null;
}

export async function purchaseReceiptPdf(order: PurchaseReceipt) {
  const document = await PDFDocument.create();
  const number = `#${order.number}`;
  const issuedAt = order.paidAt ?? order.createdAt;
  document.setTitle(`Comprobante de compra ${number}`);
  document.setAuthor("InfinityShop");
  document.setCreationDate(issuedAt);
  document.setModificationDate(issuedAt);
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(regular.getCharacterSet());
  const safeText = (value: string) => Array.from(value.normalize("NFC"), (char) =>
    /\s/u.test(char) ? " " : supported.has(char.codePointAt(0)!) ? char : "?").join("").trim();
  const ink = rgb(0.17, 0.12, 0.20);
  const muted = rgb(0.38, 0.33, 0.41);
  const accent = rgb(0.29, 0.13, 0.36);
  const rule = rgb(0.89, 0.86, 0.91);
  const left = 44;
  const right = 551;
  const money = (amount: number) => formatNotificationTotal(amount, order.currency);
  const channel = order.channel === "ONLINE" ? "Tienda online" : "Local";
  let page = document.addPage([595, 842]);
  let y = 0;

  function line(text: string, x: number, at: number, size = 11, font = regular, color = ink) {
    page.drawText(safeText(text), { x, y: at, size, font, color });
  }

  function rightAligned(text: string, at: number, font = regular, size = 11) {
    const printable = safeText(text);
    line(printable, right - font.widthOfTextAtSize(printable, size), at, size, font);
  }

  function wrapped(text: string, maxWidth: number, size: number, font = regular) {
    const printable = safeText(text);
    const width = (value: string) => font.widthOfTextAtSize(value, size);
    return breakTextIntoLines(printable, printable.split(" ").some((word) => width(word) > maxWidth) ? [""] : [" "], maxWidth, width);
  }

  function pageHeader() {
    page.drawRectangle({ x: 0, y: 829, width: 595, height: 13, color: accent });
    line(`Comprobante de compra ${number}`, left, 770, 23, bold, accent);
    page.drawLine({ start: { x: left, y: 50 }, end: { x: right, y: 50 }, thickness: 1, color: rule });
    line("Comprobante de compra · No válido como factura", left, 33, 9, regular, muted);
    y = 738;
  }

  function ensureSpace(height: number) {
    if (y - height >= 66) return;
    page = document.addPage([595, 842]);
    pageHeader();
  }

  pageHeader();
  for (const nameLine of wrapped(order.tenant.name, right - left, 14, bold)) {
    line(nameLine, left, y, 14, bold);
    y -= 18;
  }
  line(`${dateTime.format(issuedAt)} · ${channel} · ${paymentLabels[order.paymentMethod]}`, left, y - 4, 10, regular, muted);
  y -= 28;
  for (const nameLine of wrapped(`Cliente: ${order.customerName}`, right - left, 11)) {
    line(nameLine, left, y);
    y -= 15;
  }
  y -= 18;
  line("Productos", left, y, 12, bold, accent);
  rightAligned("Importe", y, bold, 12);
  y -= 23;

  for (const item of order.items) {
    const name = item.variantName ? `${item.productName} · ${item.variantName}` : item.productName;
    const nameLines = wrapped(`${item.quantity} × ${name}`, 350, 11);
    ensureSpace(nameLines.length * 15 + 27);
    rightAligned(money(item.subtotalInCents), y, bold);
    for (const nameLine of nameLines) {
      line(nameLine, left, y);
      y -= 15;
    }
    line(`${money(item.unitPriceInCents)} por unidad`, left, y, 9, regular, muted);
    y -= 23;
  }

  const adjustments = [
    { label: "Beneficio por medio de pago", amount: -order.paymentDiscountInCents },
    { label: "Descuento", amount: -order.discountInCents },
    { label: "Envío", amount: order.shippingInCents },
  ].filter(({ amount }) => amount !== 0);
  ensureSpace(73 + adjustments.length * 18);
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 1, color: rule });
  y -= 21;
  for (const { label, amount } of [{ label: "Precio de lista", amount: order.subtotalInCents }, ...adjustments]) {
    line(label, left, y);
    rightAligned(money(amount), y);
    y -= 18;
  }
  line("Total cobrado", left, y - 9, 15, bold, accent);
  rightAligned(money(order.totalInCents), y - 9, bold, 15);
  return Buffer.from(await document.save());
}

export async function sendPurchaseReceipt(response: Response, receipt: PurchaseReceipt) {
  const pdf = await purchaseReceiptPdf(receipt);
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Content-Type", "application/pdf");
  response.attachment(purchaseReceiptFilename(receipt.number));
  response.send(pdf);
}
