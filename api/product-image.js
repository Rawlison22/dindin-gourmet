import { getDb, clean } from './_lib.js';

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const id = clean(req.query?.id, 100);
  if (!ID_RE.test(id)) {
    return res.redirect(302, '/icon-512.png');
  }

  try {
    const db = getDb();
    const snap = await db.collection('products').doc(id).get();
    if (!snap.exists) {
      return res.redirect(302, '/icon-512.png');
    }

    const data = snap.data() || {};
    const mediaImage = Array.isArray(data.media)
      ? data.media.find((m) => m && m.type === 'image' && typeof m.url === 'string' && m.url.trim())?.url
      : '';
    const imageUrl = clean(data.image, 1_500_000) || clean(mediaImage, 1_500_000);

    const dataMatch = DATA_URL_RE.exec(imageUrl);
    if (dataMatch) {
      const contentType = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase();
      const buffer = Buffer.from(dataMatch[2], 'base64');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600');
      return res.status(200).send(buffer);
    }

    if (/^https?:\/\//i.test(imageUrl)) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.redirect(302, imageUrl);
    }

    return res.redirect(302, '/icon-512.png');
  } catch (err) {
    console.error('[product-image]', err);
    return res.redirect(302, '/icon-512.png');
  }
}
