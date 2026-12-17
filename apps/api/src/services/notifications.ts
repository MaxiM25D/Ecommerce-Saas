import type { NotificationEvent, PaymentMethod } from "@infinityshop/database";

import { environment } from "../config.js";
import { database } from "../database.js";
import { sendStoreNotification } from "./mail.js";
import { formatNotificationTotal } from "./notification-format.js";
import { paidSale, purchaseReceiptFilename, purchaseReceiptPdf, purchaseReceiptSelection } from "./purchase-receipts.js";

const defaults: Record<NotificationEvent, { subject: (store: string) => string; message: string }> = {
  ORDER_CREATED: { subject: (store) => `Recibimos tu pedido en ${store}`, message: "Tu pedido fue creado correctamente. Te avisaremos cuando cambie su estado." },
  MERCHANT_ORDER_CREATED: { subject: (store) => `Nuevo pedido en ${store}`, message: "Entró una compra en tu tienda." },
  ORDER_PAID: { subject: (store) => `Pago confirmado en ${store}`, message: "Confirmamos el pago de tu pedido. Ya estamos trabajando para prepararlo." },
  ORDER_SHIPPED: { subject: (store) => `Tu pedido de ${store} fue enviado`, message: "Tu compra ya está en camino." },
  ORDER_READY_FOR_PICKUP: { subject: (store) => `Tu pedido de ${store} está listo para retirar`, message: "Tu compra ya está preparada. Revisá el punto de retiro, los horarios y las indicaciones antes de acercarte." },
  PRODUCT_BACK_IN_STOCK: { subject: (store) => `Volvió el stock en ${store}`, message: "Te avisamos porque pediste una notificación de reposición." },
  CART_ABANDONED: { subject: (store) => `Tu carrito te espera en ${store}`, message: "Guardamos los productos que elegiste para que puedas completar tu compra." },
};

type NotificationDatabase = Pick<typeof database, "tenant" | "notificationLog">;

export async function dispatchTenantNotification(input: {
  tenantId: string;
  event: NotificationEvent;
  recipient: string;
  actionUrl: string;
  orderId?: string;
  defaultMessage?: string;
  details?: string[];
}, client: NotificationDatabase = database): Promise<{ id: string } | null> {
  const tenant = await client.tenant.findUnique({
    where: { id: input.tenantId },
    include: { notificationRules: { where: { event: input.event } } },
  });
  if (!tenant) return null;
  const rule = tenant.notificationRules[0];
  if (rule && !rule.active) return null;
  return client.notificationLog.create({
    data: {
      tenantId: input.tenantId,
      orderId: input.orderId,
      event: input.event,
      recipient: input.recipient,
      subject: rule?.subject ?? defaults[input.event].subject(tenant.name),
      message: [rule?.message ?? input.defaultMessage ?? defaults[input.event].message, ...(input.details ?? [])].join("\n"),
      actionUrl: input.actionUrl,
      status: "PENDING",
      nextAttemptAt: new Date(),
    },
    select: { id: true },
  });
}

export async function notifyMerchantOfOrder(input: {
  tenantId: string;
  id: string;
  number: number;
  totalInCents: number;
  currency: string;
  paymentMethod: Extract<PaymentMethod, "BANK_TRANSFER" | "CASH" | "MERCADO_PAGO">;
  lateApproval?: boolean;
}, client: NotificationDatabase) {
  const event = "MERCHANT_ORDER_CREATED";
  const prior = await client.notificationLog.findFirst({
    where: { tenantId: input.tenantId, orderId: input.id, event },
    select: { id: true },
  });
  if (prior) return;

  const tenant = await client.tenant.findUnique({
    where: { id: input.tenantId },
    select: {
      memberships: { where: { role: "OWNER", user: { emailVerifiedAt: { not: null } } }, select: { user: { select: { email: true } } } },
    },
  });
  const total = formatNotificationTotal(input.totalInCents, input.currency);
  const nextStep = input.lateApproval
    ? "Mercado Pago acreditó el pago después de que venció la reserva. Revisá el pedido y si corresponde una devolución."
    : {
        BANK_TRANSFER: "Transferencia pendiente de aprobación. Revisá el comprobante y la acreditación antes de aprobar el pago.",
        CASH: "Efectivo al retirar. Confirmá el pedido para prepararlo y registrá el cobro cuando lo entregues.",
        MERCADO_PAGO: "Mercado Pago confirmó el pago. Ya podés empezar a preparar el pedido.",
      }[input.paymentMethod];
  for (const { user } of tenant?.memberships ?? []) {
    await dispatchTenantNotification({
      tenantId: input.tenantId,
      orderId: input.id,
      event,
      recipient: user.email,
      actionUrl: "/admin?tab=orders",
      details: [`Pedido #${input.number} · Total ${total}`, nextStep],
    }, client);
  }
}

export async function processPendingNotifications(batchSize = 20): Promise<{ sent: number; failed: number }> {
  const now = new Date();
  await database.notificationLog.updateMany({
    where: {
      status: "SENDING",
      OR: [
        { lockedAt: null },
        { lockedAt: { lte: new Date(now.getTime() - 10 * 60_000) } },
      ],
      attempts: { lt: environment.EMAIL_QUEUE_MAX_ATTEMPTS },
    },
    data: { status: "FAILED", lockedAt: null, nextAttemptAt: now, error: "Envío interrumpido; se reintentará" },
  });
  const pending = await database.notificationLog.findMany({
    where: { status: { in: ["PENDING", "FAILED"] }, attempts: { lt: environment.EMAIL_QUEUE_MAX_ATTEMPTS }, nextAttemptAt: { lte: now }, subject: { not: "" } },
    include: { tenant: { include: { settings: true } } },
    orderBy: { nextAttemptAt: "asc" },
    take: batchSize,
  });
  let sent = 0;
  let failed = 0;
  for (const notification of pending) {
    const claimed = await database.notificationLog.updateMany({
      where: { id: notification.id, status: { in: ["PENDING", "FAILED"] }, attempts: notification.attempts },
      data: { status: "SENDING", lockedAt: new Date(), attempts: { increment: 1 }, error: null },
    });
    if (claimed.count !== 1) continue;
    const attempt = notification.attempts + 1;
    try {
      const receipt = notification.event === "ORDER_PAID" && notification.orderId
        ? await database.order.findFirst({
          where: { id: notification.orderId, tenantId: notification.tenantId, ...paidSale },
          select: purchaseReceiptSelection,
        }) : null;
      await sendStoreNotification({
        storeName: notification.tenant.name,
        fromName: notification.tenant.settings?.emailFromName,
        to: notification.recipient,
        subject: notification.subject,
        message: notification.message,
        actionUrl: notification.actionUrl,
        actionLabel: notification.event === "MERCHANT_ORDER_CREATED" ? "Ver pedidos en el panel"
          : notification.event === "PRODUCT_BACK_IN_STOCK" ? "Ver producto" : undefined,
        ...(receipt ? { attachments: [{ filename: purchaseReceiptFilename(receipt.number), content: await purchaseReceiptPdf(receipt) }] } : {}),
      });
      await database.notificationLog.update({ where: { id: notification.id }, data: { status: "SENT", sentAt: new Date(), lockedAt: null, error: null, actionUrl: "" } });
      sent += 1;
    } catch (error) {
      const delayMinutes = Math.min(60, 2 ** Math.max(0, attempt - 1));
      await database.notificationLog.update({
        where: { id: notification.id },
        data: { status: "FAILED", lockedAt: null, nextAttemptAt: new Date(Date.now() + delayMinutes * 60_000), error: error instanceof Error ? error.message.slice(0, 300) : "Error de envío" },
      });
      failed += 1;
    }
  }
  return { sent, failed };
}
