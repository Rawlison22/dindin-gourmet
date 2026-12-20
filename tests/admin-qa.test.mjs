// Testes do QA do painel admin (login do dono): exclusão com confirmação
// visível, log de estoque, ações sensíveis, mensagem de erro em vermelho e
// estoque "-3" sem virar "3" em silêncio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adminMessageKind, parseStockInput } from '../src/normalize.ts';

const adminSource = readFileSync(
  new URL('../src/components/AdminPanel.tsx', import.meta.url),
  'utf8'
);

test('erro de validação do admin não aparece em verde', () => {
  assert.equal(adminMessageKind('Informe um valor válido para o desconto.'), 'error');
  assert.equal(adminMessageKind('Digite o código do cupom (ex: DOCE10).'), 'error');
  assert.equal(adminMessageKind('Não foi possível excluir o cupom: x'), 'error');
  assert.equal(adminMessageKind('Estoque inválido: informe um número inteiro.'), 'error');
  assert.equal(adminMessageKind('Cupom DOCE10 salvo!'), 'success');
  assert.equal(adminMessageKind('Produto "Manga" removido do cardápio.'), 'success');
  assert.equal(adminMessageKind('Salvando produto...'), 'info');
  assert.equal(adminMessageKind(''), 'info');
});

test('estoque "-3" é inválido, não vira "3"', () => {
  assert.equal(parseStockInput('-3'), null);
  assert.equal(parseStockInput('3'), 3);
  assert.equal(parseStockInput('0'), 0);
  assert.equal(parseStockInput(''), null);
  assert.equal(parseStockInput('3.5'), null);
  assert.equal(parseStockInput('abc'), null);
  assert.match(adminSource, /stock: e\.target\.value\.replace\(\/\[\^\\d-\]\/g, ''\)/);
});

test('exclusão de produto/cupom usa modal do painel, sem window.confirm', () => {
  assert.doesNotMatch(adminSource, /window\.confirm\(/);
  assert.match(adminSource, /title: 'Excluir produto'/);
  assert.match(adminSource, /title: 'Excluir cupom'/);
  assert.match(adminSource, /role="dialog"/);
  assert.match(adminSource, /removido do cardápio/);
  assert.match(adminSource, /Não foi possível remover/);
  assert.match(adminSource, /Cupom \$\{c\.code\} excluído/);
  assert.match(adminSource, /Não foi possível excluir o cupom/);
});

test('ações sensíveis pedem confirmação', () => {
  for (const title of [
    'Salvar ajuste de estoque',
    'Pausar cupom',
    'Fechar a loja',
    'Sair do painel',
    'Cancelar pedido',
  ]) {
    assert.match(adminSource, new RegExp(`title: '${title}'`), title);
  }
});

test('ajuste manual de estoque registra log e avisa se não persistir', () => {
  assert.match(adminSource, /recordManualStockLogResult/);
  assert.match(adminSource, /logNotPersisted/);
  assert.match(adminSource, /log de estoque NÃO foi gravado no servidor/);
  const service = readFileSync(
    new URL('../src/services/stockLogService.ts', import.meta.url),
    'utf8'
  );
  assert.match(service, /persisted: false/);
  assert.match(service, /persisted: true/);
});

test('salvar limpa o toast antigo com estado neutro', () => {
  assert.match(adminSource, /setAdminMessage\('Salvando produto\.\.\.'\)/);
  assert.match(adminSource, /setAdminMessage\('Salvando cupom\.\.\.'\)/);
  assert.match(adminSource, /setAdminMessage\('Salvando estoque\.\.\.'\)/);
});
