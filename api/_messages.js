// Aviso de pedido novo e feedbacks para a LOJA (email e/ou Telegram).
import nodemailer from 'nodemailer';

export function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  d = d.replace(/^0+/, '');
  if (d.length !== 10 && d.length !== 11) return null;
  return '55' + d;
}

export const money = (n) => `R$ ${Number(n || 0).toFixed(2).replace('.', ',')}`;
const stripQuotes = (v) => String(v || '').trim().replace(/^["']|["']$/g, '').trim();
const list = (v) =>
  stripQuotes(v)
    .split(/[,;]/)
    .map((s) => stripQuotes(s))
    .filter(Boolean);

function getMailConfig() {
  const user = stripQuotes(process.env.GMAIL_USER);
  const pass = stripQuotes(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, '');
  const notifyEmails = list(process.env.NOTIFY_EMAILS);
  const feedbackEmail = stripQuotes(process.env.FEEDBACK_EMAIL) || 'luanrawlison22@gmail.com';
  return { user, pass, notifyEmails, feedbackEmail };
}

function createMailTransport(user, pass) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

export function buildAlert(order) {
  const c = order.customer || {};
  const phone = normalizePhone(c.whatsapp);
  const late =
    (order.paidAfterExpiry
      ? '\n⚠ ATENÇÃO: o pagamento caiu DEPOIS do prazo do pedido. Confira antes de entregar.\n'
      : '') +
    (order.stockShortage
      ? '\n⚠ ESTOQUE INSUFICIENTE para este pedido pago. Reponha ou combine com o cliente.\n'
      : '');
  const isPaidOnline =
    order.paymentMethod !== 'cash' &&
    (Boolean(order.paidVerified) || order.status === 'Pedido Recebido');
  const pay =
    order.paymentMethod === 'cash'
      ? `dinheiro na entrega${order.changeFor ? `, troco para ${order.changeFor}` : ''}`
      : isPaidOnline
        ? 'PAGO pelo site (Pix ou cartão)'
        : `AGUARDANDO PAGAMENTO pelo site (${order.paymentMethod === 'pix' ? 'Pix' : 'Cartão'}) — não preparar antes da confirmação`;
  const items = (order.items || [])
    .map(
      (i) =>
        `- ${i.quantity}x ${i.product?.name || 'Item'} (${money((i.product?.price || 0) * i.quantity)})`
    )
    .join('\n');
  const site = (process.env.SITE_URL || '').trim().replace(/\/$/, '');

  const deliveryMode = order.deliveryMode || c.deliveryMode || (c.number === 'Retirada' ? 'pickup' : 'flash');
  const schedDate = (order.scheduledDate || c.scheduledDate || '').split('-').reverse().join('/');
  const schedTime = order.scheduledTime || c.scheduledTime || '';
  const flashEstimateNote =
    deliveryMode === 'flash' &&
    order.flashEstimateMin !== undefined &&
    order.flashEstimateMax !== undefined
      ? ` · Base estimada moto: ${money(order.flashEstimateMin)}–${money(order.flashEstimateMax)}${order.trafficRatio && order.trafficRatio > 1.12 ? ` (trânsito +${Math.round((order.trafficRatio - 1) * 100)}%)` : ''}`
      : '';
  const isEncomenda = order.kind === 'encomenda';
  const enc = order.encomenda || {};
  const encLines = isEncomenda
    ? [
        `🎉 ENCOMENDA PARA FESTA/EVENTO — ${enc.totalUnits || ''} mini dindins (~5 cm)`,
        `Data do evento: ${(enc.eventDate || '').split('-').reverse().join('/')}${enc.eventTime ? ` às ${enc.eventTime}` : ''}`,
        enc.boxOption === 'buy'
          ? `Caixas personalizadas compradas: ${(enc.boxes || [])
              .map((b) => `${b.quantity}x ${b.name}`)
              .join(', ')}${enc.boxesPricePending ? ' (valor das caixas a confirmar)' : ''}`
          : `Caixas: cliente não fica com elas — ${
              enc.boxReturnNotice ||
              'devolução obrigatória no mesmo estado em que foram entregues.'
            }`,
        enc.boxOption === 'buy'
          ? enc.tagText
            ? `Tag personalizada: ${enc.tagText}`
            : 'Tag personalizada: sem texto informado'
          : '',
        enc.boxOption === 'buy' && enc.referenceImage
          ? 'Foto de referência da personalização: enviada pelo cliente (ver no painel, na encomenda)'
          : '',
        enc.fulfillment === 'flash'
          ? `Entrega Flash: ${enc.address || ''}${enc.complement ? ` (${enc.complement})` : ''} · frete ${money((enc.deliveryFeeCents || 0) / 100)}`
          : 'Retirada no local',
        enc.notes ? `Observações: ${enc.notes}` : '',
        `Plano: ${enc.payPlan === 'half' ? `sinal de 50% (${money((enc.dueNowCents || 0) / 100)}) e restante de ${money((enc.balanceCents || 0) / 100)} na entrega` : 'pagamento integral'}`,
        'Manter congelado na caixa ao chegar.',
      ].filter(Boolean)
    : [];
  const modeLine = isEncomenda
    ? 'Modalidade: Encomenda para festa/evento (sem baixa de estoque)'
    : deliveryMode === 'pickup'
      ? 'Modalidade: Retirada no local'
      : deliveryMode === 'scheduled'
        ? `Modalidade: Entrega Agendada (Noite) — ${schedDate} às ${schedTime}`
        : `Modalidade: Entrega Flash (Moto terceiro · Uber/99 agora${flashEstimateNote})`;

  const text = [
    isEncomenda ? `🎉 NOVA ENCOMENDA ${order.id}` : `NOVO PEDIDO ${order.id}`,
    late,
    `Cliente: ${c.name || '-'}`,
    `WhatsApp: ${c.whatsapp || '-'}${phone ? `  ->  https://wa.me/${phone}` : ''}`,
    modeLine,
    ...encLines,
    '',
    'Itens:',
    items,
    '',
    `Endereço: ${c.street || ''}, ${c.number || ''}${c.complement ? ` (${c.complement})` : ''} - ${c.neighborhood || ''}, ${c.city || ''}`,
    `Distância: ${c.distanceKm ?? '-'} km | Taxa de entrega: ${money(order.deliveryFee)}`,
    ...(Number(order.discount) > 0
      ? [`Desconto (${order.couponCode || 'Cupom'}): -${money(order.discount)}`]
      : []),
    `Total: ${money(order.total)}`,
    `Pagamento: ${pay}`,
    site ? `\nPainel: ${site}/admin?adminOrder=${order.id}` : '',
  ]
    .filter((l) => l !== undefined)
    .join('\n');

  const prefix = isEncomenda
    ? `🎉 Encomenda festa ${order.id}`
    : order.paymentMethod !== 'cash' && !isPaidOnline
      ? `Pedido aguardando pagamento ${order.id}`
      : `Novo pedido ${order.id}`;
  const subject = `${prefix} - ${money(order.total)}${
    order.paidAfterExpiry ? ' (CONFERIR PAGAMENTO)' : ''
  }`;
  return { subject, text };
}

export async function sendOrderEmail(order) {
  const { user, pass, notifyEmails, feedbackEmail } = getMailConfig();
  const recipients = notifyEmails.length > 0 ? notifyEmails : feedbackEmail ? [feedbackEmail] : [];

  if (!user || !pass || recipients.length === 0) {
    console.error('[email] Variáveis ausentes:', {
      hasUser: Boolean(user),
      hasPass: Boolean(pass),
      recipientsCount: recipients.length,
    });
    return { ok: false, error: 'email_nao_configurado' };
  }

  const { subject, text } = buildAlert(order);
  try {
    const transport = createMailTransport(user, pass);
    await transport.sendMail({
      from: `"Dindins Gourmet | Sonho Realizado - Pedidos" <${user}>`,
      to: recipients.join(', '),
      subject,
      text,
    });
    return { ok: true };
  } catch (err) {
    console.error('[email] Falha ao enviar e-mail do pedido:', err);
    return { ok: false, error: err instanceof Error ? err.message : 'falha_smtp' };
  }
}

export async function sendTelegramAlert(order) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chats = list(process.env.TELEGRAM_CHAT_IDS);
  if (!token || chats.length === 0) return { ok: false, skipped: true, error: 'telegram_nao_configurado' };

  const { subject, text } = buildAlert(order);
  let ok = false;
  for (const chat_id of chats) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id, text: `${subject}\n\n${text}` }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) ok = true;
      else console.error('[telegram] Falhou:', res.status);
    } catch (err) {
      console.error('[telegram] Erro de rede:', err instanceof Error ? err.message : err);
    }
  }
  return { ok, error: ok ? undefined : 'telegram_falhou' };
}

export async function sendAlert(order) {
  const [emailRes, telegramRes] = await Promise.all([
    sendOrderEmail(order),
    sendTelegramAlert(order),
  ]);
  const ok = Boolean(emailRes?.ok || telegramRes?.ok);
  return {
    ok,
    emailOk: Boolean(emailRes?.ok),
    telegramOk: Boolean(telegramRes?.ok),
    error: ok ? undefined : emailRes?.error || telegramRes?.error || 'falha_envio',
  };
}

export async function sendFeedbackEmail({ subject, text, attachments = [] }) {
  const { user, pass, notifyEmails, feedbackEmail } = getMailConfig();
  const recipients = Array.from(new Set([feedbackEmail, ...notifyEmails])).filter(Boolean);

  if (!user || !pass || recipients.length === 0) {
    console.error('[feedback-email] Variáveis ausentes:', {
      hasUser: Boolean(user),
      hasPass: Boolean(pass),
      recipientsCount: recipients.length,
    });
    return { ok: false, error: 'email_nao_configurado' };
  }

  try {
    const transport = createMailTransport(user, pass);
    await transport.sendMail({
      from: `"Dindins Gourmet | Sonho Realizado - Feedbacks" <${user}>`,
      to: recipients.join(', '),
      subject,
      text,
      attachments,
    });
    return { ok: true };
  } catch (err) {
    console.error('[feedback-email] Falha ao enviar e-mail de feedback:', err);
    return { ok: false, error: err instanceof Error ? err.message : 'falha_envio_email' };
  }
}
