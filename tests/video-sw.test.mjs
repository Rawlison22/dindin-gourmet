// Vídeos da vitrine pararam de tocar (galeria e prévia do painel) depois
// que o service worker ganhou fetch handler para instalabilidade (PR #17):
// ele interceptava TODO GET, inclusive os pedidos parciais (Range/206) dos
// vídeos do Cloudinary, e o Safari/iOS quebra a reprodução nesse caminho
// ("Unable to play media"). A URL direta tocava porque lá não há SW.
// Correção: o SW só responde GET da própria origem, sem Range e que não
// seja vídeo/áudio; mídia vai direto do navegador para a rede.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const swSource = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

function loadFetchHandler() {
  const handlers = {};
  const self = {
    location: { origin: 'https://dindin-gourmets.vercel.app' },
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
    skipWaiting: () => {},
    clients: { claim: () => {}, matchAll: async () => [] },
    registration: { showNotification: () => {} },
  };
  vm.runInNewContext(swSource, { self, URL, fetch: async () => ({ ok: true }) });
  assert.equal(typeof handlers.fetch, 'function', 'sw.js precisa manter fetch handler (instalabilidade)');
  return handlers.fetch;
}

function dispatch(handler, { url, method = 'GET', destination = '', headers = {} }) {
  let responded = false;
  handler({
    request: {
      url,
      method,
      destination,
      headers: { has: (name) => name.toLowerCase() in headers },
    },
    respondWith: () => {
      responded = true;
    },
  });
  return responded;
}

const handler = loadFetchHandler();
const VIDEO_URL =
  'https://res.cloudinary.com/pl3rz0ib/video/upload/f_mp4,q_auto:best,ac_none/v1797658670/IMG_4244.mp4';

test('vídeo do Cloudinary (outra origem) NÃO é interceptado pelo SW', () => {
  assert.equal(dispatch(handler, { url: VIDEO_URL, destination: 'video' }), false);
});

test('pedido com Range NÃO é interceptado, mesmo da própria origem', () => {
  assert.equal(
    dispatch(handler, {
      url: 'https://dindin-gourmets.vercel.app/sounds/notificacao.mp3',
      destination: 'audio',
      headers: { range: 'bytes=0-' },
    }),
    false
  );
  assert.equal(
    dispatch(handler, {
      url: 'https://dindin-gourmets.vercel.app/assets/index.js',
      headers: { range: 'bytes=0-1023' },
    }),
    false
  );
});

test('vídeo/áudio da própria origem sem Range também vai direto', () => {
  assert.equal(
    dispatch(handler, { url: 'https://dindin-gourmets.vercel.app/video.mp4', destination: 'video' }),
    false
  );
});

test('GET comum da própria origem continua respondido (instalabilidade)', () => {
  assert.equal(dispatch(handler, { url: 'https://dindin-gourmets.vercel.app/' }), true);
  assert.equal(
    dispatch(handler, { url: 'https://dindin-gourmets.vercel.app/assets/index.js', destination: 'script' }),
    true
  );
});

test('POST e outra origem comum não são interceptados', () => {
  assert.equal(
    dispatch(handler, { url: 'https://dindin-gourmets.vercel.app/api/order', method: 'POST' }),
    false
  );
  assert.equal(dispatch(handler, { url: 'https://firestore.googleapis.com/v1/projects/x' }), false);
});
