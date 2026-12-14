// Aviso de pedido novo para a LOJA (email e/ou Telegram). Nada é enviado ao cliente.
import nodemailer from 'nodemailer';

export function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  d = d.replace(/^0+/, '');
  if (d.length !== 10 && d.length !== 11) return null;
  return '55' + d;
}

export const money = (n) => `R$ ${Number(n || 0).toFixed(2).replace('.', ',')}`;
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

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
  const pay =
    order.paymentMethod === 'cash'
      ? `dinheiro na entrega${order.changeFor ? `, troco para ${order.changeFor}` : ''}`
      : 'PAGO online (Pix ou cartão)';
  const items = (order.items || [])
    .map((i) => `- ${i.quantity}x ${i.product?.name || 'Item'} (${money((i.product?.price || 0) * i.quantity)})`)
    .join('\n');
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');

  const text = [
    `NOVO PEDIDO ${order.id}`,
    late,
    `Cliente: ${c.name || '-'}`,
    `WhatsApp: ${c.whatsapp || '-'}${phone ? `  ->  https://wa.me/${phone}` : ''}`,
    '',
    'Itens:',
    items,
    '',
    `Endereço: ${c.street || ''}, ${c.number || ''}${c.complement ? ` (${c.complement})` : ''} - ${c.neighborhood || ''}, ${c.city || ''}`,
    `Distância: ${c.distanceKm ?? '-'} km | Taxa de entrega: ${money(order.deliveryFee)}`,
    `Total: ${money(order.total)}`,
    `Pagamento: ${pay}`,
    site ? `\nPainel: ${site}/#admin` : '',
  ]
    .filter((l) => l !== undefined)
    .join('\n');

  const subject = `Novo pedido ${order.id} - ${money(order.total)}${order.paidAfterExpiry ? ' (CONFERIR PAGAMENTO)' : ''}`;
  return { subject, text };
}

async function sendEmail({ subject, text }) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  const to = list(process.env.NOTIFY_EMAILS);
  if (!user || !pass || to.length === 0) return null; // canal não configurado
  try {
    const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
    await transport.sendMail({ from: `"Sonho Realizado - Pedidos" <${user}>`, to: to.join(', '), subject, text });
    return { ok: true };
  } catch (err) {
    console.error('email falhou', err instanceof Error ? err.message : err);
    return { ok: false };
  }
}

async function sendTelegram({ subject, text }) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chats = list(process.env.TELEGRAM_CHAT_IDS);
  if (!token || chats.length === 0) return null; // canal não configurado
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
      else console.error('telegram falhou', res.status);
    } catch (err) {
      console.error('telegram erro de rede', err instanceof Error ? err.message : err);
    }
  }
  return { ok };
}

// Sucesso se pelo menos um canal configurado entregou
export async function sendAlert(order) {
  const msg = buildAlert(order);
  const results = (await Promise.all([sendEmail(msg), sendTelegram(msg)])).filter(Boolean);
  if (results.length === 0) return { ok: false, error: 'nenhum_canal_configurado' };
  return { ok: results.some((r) => r.ok) };
}

export async function sendFeedbackEmail({ subject, text, attachments = [] }) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  const fallbackList = list(process.env.NOTIFY_EMAILS);
  const target = process.env.FEEDBACK_EMAIL || 'luanrawlison22@gmail.com';
  const recipients = Array.from(new Set([target, ...fallbackList])).filter(Boolean);
  if (!user || !pass || recipients.length === 0) {
    return { ok: false, error: 'email_nao_configurado' };
  }
  try {
    const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
    await transport.sendMail({
      from: `"Sonho Realizado - Feedbacks" <${user}>`,
      to: recipients.join(', '),
      subject,
      text,
      attachments,
    });
    return { ok: true };
  } catch (err) {
    console.error('email feedback falhou', err instanceof Error ? err.message : err);
    return { ok: false, error: 'falha_envio_email' };
  }
}
