type ExceptionEmailParams = {
  type: string;
  customerName: string | null;
  orderNumber: string | null;
  trackingNumber?: string | null;
  carrier?: string | null;
  dayCount?: number | null;
};

const MESSAGES: Record<string, { subject: string; paragraph: string; reshipPrompt: string }> = {
  NO_MOVEMENT_AFTER_LABEL: {
    subject: "We found a shipping issue with your order #{orderNum}",
    paragraph:
      "We noticed that your package hasn't shown any tracking movement since the label was created. Our team is actively looking into this with the carrier to determine the cause of the delay.",
    reshipPrompt:
      "If the package cannot be located, we would be happy to reship your order at no additional cost. Please let us know if you would like us to proceed with a replacement shipment, or if you'd prefer to wait a bit longer for the original package to update.",
  },
  LONG_TRANSIT: {
    subject: "We found a shipping issue with your order #{orderNum}",
    paragraph:
      "Your package has been in transit longer than expected. We understand how frustrating this can be and want to assure you that we are monitoring the situation closely with the carrier.",
    reshipPrompt:
      "If the package does not arrive within the next few business days, we would like to offer a replacement shipment at no extra charge. Please reply to let us know if you would like us to reship your order, or if you'd prefer to continue waiting.",
  },
  DELIVERY_FAILURE: {
    subject: "Delivery issue with your order #{orderNum} — action needed",
    paragraph:
      "We were notified that there was an issue delivering your package. This may be due to an incorrect address, an access issue, or a carrier problem. We sincerely apologize for the inconvenience.",
    reshipPrompt:
      "We would like to reship your order as soon as possible. Could you please confirm your current shipping address so we can send out a replacement? If you have any updated delivery instructions, please include them in your reply.",
  },
  PRODUCTION_DELAY: {
    subject: "Status update on your order #{orderNum}",
    paragraph:
      "We wanted to let you know that your order is taking a little longer than usual to process. Our production team is working hard to get it completed and shipped out as quickly as possible.",
    reshipPrompt:
      "We expect your order to ship within the next 1–2 business days. If you would prefer a refund or have any special requests, please don't hesitate to let us know.",
  },
};

const DEFAULT_MSG = {
  subject: "Important update regarding your order #{orderNum}",
  paragraph:
    "We wanted to reach out regarding your order. Our team has identified an issue and is working to resolve it as quickly as possible.",
  reshipPrompt:
    "If you would like us to reship your order or if you have any other preferences, please reply to this email and we will take care of it right away.",
};

export function generateExceptionEmail(params: ExceptionEmailParams): {
  subject: string;
  body: string;
} {
  const name = params.customerName || "Valued Customer";
  const orderNum = params.orderNumber || "your recent order";
  const msg = MESSAGES[params.type] || DEFAULT_MSG;

  const subject = msg.subject.replace("{orderNum}", orderNum);

  const trackingSection =
    params.trackingNumber
      ? `<p style="margin:0 0 16px;color:#555;">
           <strong>Tracking:</strong> ${params.carrier ? params.carrier + " — " : ""}${params.trackingNumber}
         </p>`
      : "";

  const body = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#333;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <p style="margin:0 0 16px;">Hi ${name},</p>
    <p style="margin:0 0 16px;">Thank you for your order <strong>#${orderNum}</strong>.</p>
    <p style="margin:0 0 16px;">${msg.paragraph}</p>
    ${trackingSection}
    <p style="margin:0 0 16px;">${msg.reshipPrompt}</p>
    <p style="margin:0 0 16px;">If you have any other questions or concerns, feel free to reply directly to this email and we'll be happy to help.</p>
    <p style="margin:0 0 4px;">Best regards,</p>
    <p style="margin:0 0 2px;color:#555;">Idea Max Customer Support Team</p>
    <p style="margin:0;"><a href="https://www.ideamaxusa.com" style="color:#2563eb;text-decoration:none;">www.ideamaxusa.com</a></p>
  </div>
</body>
</html>`.trim();

  return { subject, body };
}

export function appendResponseButtons(htmlBody: string, responseUrl: string): string {
  const buttonsHtml = `
    <div style="margin:0 0 20px;text-align:center;">
      <p style="margin:0 0 10px;font-size:13px;color:#555;font-weight:600;">
        How would you like us to resolve this?
      </p>
      <div>
        <a href="${responseUrl}?option=reship"
           style="display:inline-block;padding:8px 16px;margin:2px 4px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:12px;">
          Reship My Order
        </a>
        <a href="${responseUrl}?option=refund"
           style="display:inline-block;padding:8px 16px;margin:2px 4px;background:#059669;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:12px;">
          Request Refund
        </a>
        <a href="${responseUrl}?option=contact"
           style="display:inline-block;padding:8px 16px;margin:2px 4px;background:#6b7280;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600;font-size:12px;">
          Contact Support
        </a>
      </div>
    </div>`;

  // Insert before "Best regards"
  const bestRegardsMatch = htmlBody.match(/<p[^>]*>\s*Best regards/i);
  if (bestRegardsMatch) {
    const idx = htmlBody.indexOf(bestRegardsMatch[0]);
    return htmlBody.slice(0, idx) + buttonsHtml + htmlBody.slice(idx);
  }
  // Fallback: insert before closing </div></body></html>
  return htmlBody.replace(
    /(<\/div>\s*<\/body>\s*<\/html>)\s*$/i,
    `${buttonsHtml}\n$1`
  );
}

type DesignerTicketEmailParams = {
  orderNumber: string;
  message: string;
  createdBy: string | null;
  designLabel: string | null;
  designImageUrl: string | null;
  workbenchOrderUrl: string;
};

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Email to the support inbox when a designer opens a ticket from the gangsheet app. */
export function generateDesignerTicketEmail(params: DesignerTicketEmailParams): {
  subject: string;
  body: string;
} {
  const subject = `[Designer ticket] Order #${params.orderNumber}${
    params.designLabel ? ` — ${params.designLabel}` : ""
  }`;

  const designSection = params.designImageUrl
    ? `<div style="margin:0 0 16px;">
         <p style="margin:0 0 8px;color:#555;"><strong>Design:</strong> ${escapeHtml(
           params.designLabel || "see image"
         )}</p>
         <img src="${params.designImageUrl}" alt="Design"
              style="max-width:240px;max-height:240px;border:1px solid #e5e7eb;border-radius:4px;" />
       </div>`
    : params.designLabel
      ? `<p style="margin:0 0 16px;color:#555;"><strong>Design:</strong> ${escapeHtml(params.designLabel)}</p>`
      : "";

  const links = [
    `<a href="${params.workbenchOrderUrl}" style="color:#2563eb;text-decoration:none;">Open in workbench</a>`,
    // The image's own link works for everyone — a gangsheet-app editor link
    // would ask for a Shopify staff login.
    ...(params.designImageUrl
      ? [`<a href="${params.designImageUrl}" style="color:#2563eb;text-decoration:none;">Open design image</a>`]
      : []),
  ].join(" &nbsp;·&nbsp; ");

  const body = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#333;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <p style="margin:0 0 16px;">A designer left a message for customer service on order <strong>#${params.orderNumber}</strong>${
      params.createdBy ? ` (from ${escapeHtml(params.createdBy)})` : ""
    }.</p>
    <div style="margin:0 0 16px;padding:12px 16px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;white-space:pre-wrap;">${escapeHtml(
      params.message
    )}</div>
    ${designSection}
    <p style="margin:0 0 16px;">${links}</p>
    <p style="margin:0;color:#888;font-size:12px;">Sent automatically by the order workbench.</p>
  </div>
</body>
</html>`.trim();

  return { subject, body };
}
