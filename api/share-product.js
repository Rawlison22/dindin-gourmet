import { getDb, clean } from './_lib.js';

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatListPt(parts) {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} e ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
}

export default async function handler(req, res) {
  const id = clean(req.query?.produto || req.query?.id, 100);
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim() || 'https';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'dindin-gourmets.vercel.app')
    .split(',')[0]
    .trim();
  const origin = `${proto}://${host}`;
  const targetUrl = ID_RE.test(id) ? `${origin}/?produto=${encodeURIComponent(id)}` : origin;

  let title = 'Dindins Gourmet | Sonho Realizado';
  let description = 'Conheça os dindins gourmet artesanais da Sonho Realizado! Peça pelo site.';
  let imageUrl = `${origin}/icon-512.png`;

  if (ID_RE.test(id)) {
    try {
      const db = getDb();
      const snap = await db.collection('products').doc(id).get();
      if (snap.exists) {
        const product = snap.data() || {};
        const name = clean(product.name, 100) || 'Dindin Gourmet';
        const priceNum = Number(product.price);
        const priceText = Number.isFinite(priceNum) ? `R$ ${priceNum.toFixed(2).replace('.', ',')}` : '';

        let contents = `1x ${name}`;
        if (Array.isArray(product.components) && product.components.length > 0) {
          const componentIds = [...new Set(
            product.components
              .map((c) => clean(c?.productId, 100))
              .filter((cid) => ID_RE.test(cid))
          )];
          const nameMap = new Map();
          if (componentIds.length > 0) {
            const refs = componentIds.map((cid) => db.collection('products').doc(cid));
            const docs = await db.getAll(...refs);
            for (const docSnap of docs) {
              if (docSnap.exists) {
                nameMap.set(docSnap.id, clean(docSnap.data()?.name, 100) || 'item');
              }
            }
          }
          const parts = product.components.map((c) => {
            const qty = Math.max(1, Number(c?.quantity) || 1);
            const itemName = nameMap.get(clean(c?.productId, 100)) || 'item';
            return `${qty}x ${itemName}`;
          });
          if (parts.length > 0) {
            contents = formatListPt(parts);
          }
        }

        const normalizedDesc = clean(String(product.description || '').replace(/\s+/g, ' '), 120);
        const extraDesc =
          normalizedDesc.length >= 120
            ? `${normalizedDesc.slice(0, 117).replace(/\s+\S*$/, '')}…`
            : normalizedDesc;
        title = priceText
          ? `${name} — ${priceText}`
          : `${name} — Dindins Gourmet | Sonho Realizado`;
        description = [
          `Inclui: ${contents}`,
          ...(extraDesc ? [extraDesc] : []),
        ].join(' • ');

        const rawImage = clean(product.image, 1_500_000);
        const mediaImage = Array.isArray(product.media)
          ? clean(product.media.find((m) => m && m.type === 'image' && m.url)?.url, 1_500_000)
          : '';
        if (/^https?:\/\//i.test(rawImage)) {
          imageUrl = rawImage;
        } else if (rawImage || mediaImage) {
          imageUrl = `${origin}/api/product-image?id=${encodeURIComponent(id)}`;
        }
      }
    } catch (err) {
      console.error('[share-product]', err);
    }
  }

  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);
  const safeImage = escapeHtml(imageUrl);
  const safeUrl = escapeHtml(targetUrl);

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}" />
  <meta property="og:type" content="product" />
  <meta property="og:site_name" content="Dindins Gourmet | Sonho Realizado" />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:description" content="${safeDesc}" />
  <meta property="og:image" content="${safeImage}" />
  <meta property="og:url" content="${safeUrl}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${safeTitle}" />
  <meta name="twitter:description" content="${safeDesc}" />
  <meta name="twitter:image" content="${safeImage}" />
  <meta http-equiv="refresh" content="0;url=${safeUrl}" />
</head>
<body>
  <p>Redirecionando para <a href="${safeUrl}">${safeTitle}</a>...</p>
</body>
</html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=120');
  return res.status(200).send(html);
}
