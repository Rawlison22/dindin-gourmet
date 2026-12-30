import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('confirmar a busca rola até o primeiro resultado e destaca', () => {
  assert.match(app, /onSubmit=\{handleSearchSubmit\}/);
  assert.match(app, /enterKeyHint="search"/);
  assert.match(app, /aria-label="Pesquisar"/);
  assert.match(app, /produto-card-\$\{first\.id\}/);
  assert.match(app, /scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  assert.match(app, /searchHighlightId === product\.id/);
  assert.match(app, /blur\?\.\(\)/);
});

test('busca sem resultado rola até a mensagem clara', () => {
  assert.match(app, /id="busca-sem-resultado"/);
  assert.match(app, /Nenhum dindin encontrado para/);
});
