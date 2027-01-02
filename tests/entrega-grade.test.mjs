// Entrega em grade (pedidos do Luan, 2027-01-02): só Entrega Flash e
// Retirada, em 2 caixas lado a lado também no celular (em lista o pessoal
// se confundia); entrega agendada removida de tudo, inclusive mensagens.
// Título "Você vai Retirar ou Receber ?" maior/destacado. Retirada com
// nome Condomínio Bosque Tropical + botão Local de Retirada (Maps dele).
// Regras: flash sempre cobra a partir de R$ 5,00; retirada sem taxa.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const app = read('src/App.tsx');
const encomenda = read('src/components/EncomendaPage.tsx');
const normalize = read('src/normalize.ts');
const panel = read('src/components/AdminPanel.tsx');
const indexHtml = read('index.html');

const checkoutBlock = app.slice(
  app.indexOf('Você vai Retirar ou Receber ?'),
  app.indexOf('{pickupMode ? (', app.indexOf('Você vai Retirar ou Receber ?')),
);

test('checkout: título maior/destacado e 2 caixas em uma linha no celular', () => {
  assert.match(app, /text-base sm:text-lg font-extrabold[^>]*>\s*Você vai Retirar ou Receber \?/);
  assert.doesNotMatch(app, /Como deseja receber\?/);
  assert.match(checkoutBlock, /grid grid-cols-2/);
  assert.doesNotMatch(checkoutBlock, /grid-cols-1|grid-cols-3/);
  for (const mode of ['flash', 'pickup']) {
    assert.match(checkoutBlock, new RegExp(`handleSelectDeliveryMode\\('${mode}'\\)`));
    assert.match(checkoutBlock, new RegExp(`aria-pressed=\\{deliveryMode === '${mode}'\\}`));
  }
});

test('checkout: sem agendada; regras e local de retirada nas caixas', () => {
  assert.doesNotMatch(checkoutBlock, /[Aa]gendada|scheduled/);
  assert.match(checkoutBlock, /a partir de R\$ 5,00/);
  assert.match(checkoutBlock, /Condomínio Bosque Tropical · sem taxa de entrega/);
  // Botão Local de Retirada com o link que o Luan mandou.
  assert.match(app, /https:\/\/maps\.app\.goo\.gl\/L7UogDXRbxsNtcvz6/);
  assert.match(app, /Local de Retirada/);
});

test('vitrine/painel/meta: nenhuma menção à agendada para o cliente', () => {
  assert.doesNotMatch(normalize, /Entrega agendada|frete GRÁTIS até 1 km/i);
  assert.doesNotMatch(indexHtml, /agendada/i);
  assert.doesNotMatch(panel, /Entrega agendada (DISPONÍVEL|INDISPONÍVEL)|Desligar entrega agendada|Ligar entrega agendada/);
  // Banner grande de frete removido (2027-01-02): só a faixinha curtinha.
  assert.match(normalize, /Receba seu dindin geladinho na hora/);
  assert.doesNotMatch(app, /animate-moto-ride|animate-road-dash/);
});

test('encomenda: título igual, 2 caixas e Local de Retirada', () => {
  const block = encomenda.slice(
    encomenda.indexOf('Você vai Retirar ou Receber ?'),
    encomenda.indexOf("fulfillment === 'flash' ? ("),
  );
  assert.match(encomenda, /text-base sm:text-lg font-extrabold[^>]*>Você vai Retirar ou Receber \?<\/h3>/);
  assert.match(block, /grid grid-cols-2/);
  assert.match(block, /a partir de R\$ 5,00/);
  assert.match(block, /Condomínio Bosque Tropical · sem taxa de entrega/);
  assert.match(encomenda, /https:\/\/maps\.app\.goo\.gl\/L7UogDXRbxsNtcvz6/);
  assert.match(encomenda, /Local de Retirada/);
});

test('PC: checkout em coluna única centralizada, resumo no final da lista', () => {
  // Pedido do Luan (2027-01-02): pagamento/resumo NÃO na direita;
  // fluxo em uma coluna só também no desktop, largura confortável.
  assert.match(app, /checkout-form space-y-4 lg:space-y-6 w-full lg:max-w-3xl lg:mx-auto/);
  assert.doesNotMatch(app, /lg:grid-cols-\[minmax\(0,1fr\)_24rem\]|lg:col-start-2|lg:sticky/);
  // Ordem no DOM: carrinho → entrega → pagamento → resumo/finalizar.
  const order = ['Seu Carrinho', 'Você vai Retirar ou Receber ?', '> Pagamento', '{/* Resumo Final */}'].map(
    (marker) => app.indexOf(marker),
  );
  assert.ok(order.every((pos) => pos >= 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('ícone à esquerda do texto, centralizado verticalmente (checkout e encomenda)', () => {
  // Checkout: botões em linha (flex-row items-center), ícone antes do bloco de texto.
  assert.equal((checkoutBlock.match(/flex flex-row items-center gap-2\.5/g) || []).length, 2);
  assert.doesNotMatch(checkoutBlock, /flex flex-col items-start/);
  assert.match(checkoutBlock, /<Zap[^>]*\/>\s*<span className="flex flex-col gap-1 min-w-0">/);
  assert.match(checkoutBlock, /<Store[^>]*\/>\s*<span className="flex flex-col gap-1 min-w-0">/);
  // Encomenda: mesmo padrão.
  const block = encomenda.slice(
    encomenda.indexOf('Você vai Retirar ou Receber ?'),
    encomenda.indexOf("fulfillment === 'flash' ? ("),
  );
  assert.equal((block.match(/flex flex-row items-center gap-2\.5/g) || []).length, 2);
  assert.doesNotMatch(block, /flex flex-col items-start/);
});

test('cabeçalho fixo: sticky no topo e overflow-x clip não quebra o sticky', () => {
  const css = read('src/index.css');
  assert.match(app, /<header className="sticky top-0 z-30 safe-header/);
  // overflow-x: hidden em html/body quebra position: sticky; clip não.
  assert.match(css, /overflow-x: clip;/);
  assert.ok(css.indexOf('overflow-x: clip;') > css.indexOf('overflow-x: hidden;'));
  // Âncoras/busca não ficam escondidas atrás do cabeçalho fixo.
  assert.match(css, /scroll-padding-top:/);
});

test('cabeçalho e rodapé vidro: transparência moderada com desfoque de fundo', () => {
  assert.match(app, /from-rose-500\/85 via-pink-500\/85 to-orange-500\/85 backdrop-blur-xl/);
  assert.match(app, /safe-bottom-bar bg-white\/75 backdrop-blur-xl/);
});
