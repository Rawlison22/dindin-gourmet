// Confirmar recebimento manual (2026-12-29): cliente pagou direto na chave
// Pix porque o código do InfinitePay não chegou. Botão do admin confirma
// igual ao webhook, sem duplicar nos dois sentidos. Payload real do front.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildCheckoutPayload } from '../src/services/checkoutPayload.ts';
import { accountingBucket, normalizeOrder } from '../src/normalize.ts';
import { confirmManualPayment, confirmPaidOrder, placeOrder } from '../api/_stock.js';

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function resolvePatch(existing, patch) {
  const out = { ...(existing || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    const kind = v?.constructor?.name;
    if (kind === 'DeleteTransform') delete out[k];
    else if (kind === 'NumericIncrementTransform') out[k] = Number(out[k] || 0) + v.operand;
    else out[k] = clone(v);
  }
  return out;
}

class FakeDocRef {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split('/').at(-1);
  }
  collection(name) {
    return new FakeCollection(this.db, `${this.path}/${name}`);
  }
  async get() {
    return this.db.snapshot(this);
  }
  async set(data, opts) {
    this.db.write(this.path, data, opts);
  }
  async update(patch) {
    this.db.write(this.path, patch, { merge: true });
  }
  async delete() {
    this.db.store.delete(this.path);
  }
}

class FakeQuery {
  constructor(db, path, { wheres = [], order = null, limitN = null } = {}) {
    this.db = db;
    this.path = path;
    this.wheres = wheres;
    this.order = order;
    this.limitN = limitN;
  }
  where(field, op, value) {
    return new FakeQuery(this.db, this.path, {
      wheres: [...this.wheres, { field, op, value }],
      order: this.order,
      limitN: this.limitN,
    });
  }
  orderBy(field, dir = 'asc') {
    return new FakeQuery(this.db, this.path, {
      wheres: this.wheres,
      order: { field, dir },
      limitN: this.limitN,
    });
  }
  limit(n) {
    return new FakeQuery(this.db, this.path, {
      wheres: this.wheres,
      order: this.order,
      limitN: n,
    });
  }
  async get() {
    const prefix = `${this.path}/`;
    let docs = [...this.db.store.entries()]
      .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
      .map(([path, data]) => ({ path, data }));
    for (const { field, op, value } of this.wheres) {
      docs = docs.filter(({ data }) => {
        if (op === '==') return data[field] === value;
        if (op === '<=') return data[field] <= value;
        if (op === '>=') return data[field] >= value;
        return true;
      });
    }
    if (this.order) {
      const { field, dir } = this.order;
      docs.sort((a, b) => (a.data[field] - b.data[field]) * (dir === 'desc' ? -1 : 1));
    }
    if (this.limitN != null) docs = docs.slice(0, this.limitN);
    const snaps = docs.map(({ path }) => this.db.snapshot(new FakeDocRef(this.db, path)));
    return { docs: snaps, size: snaps.length, empty: snaps.length === 0 };
  }
}

class FakeCollection extends FakeQuery {
  doc(id) {
    const docId = id || `auto-${++this.db.seq}`;
    return new FakeDocRef(this.db, `${this.path}/${docId}`);
  }
}

class FakeDb {
  constructor() {
    this.store = new Map();
    this.seq = 0;
    this.failTxGetPaths = new Set();
  }
  collection(name) {
    return new FakeCollection(this, name);
  }
  snapshot(ref) {
    const data = this.store.get(ref.path);
    return {
      exists: data !== undefined,
      id: ref.id,
      ref,
      data: () => clone(data),
    };
  }
  write(path, data, opts) {
    if (opts?.merge) this.store.set(path, resolvePatch(this.store.get(path), data));
    else this.store.set(path, resolvePatch({}, data));
  }
  seed(path, data) {
    this.store.set(path, clone(data));
    return this;
  }
  get(path) {
    return clone(this.store.get(path));
  }
  async runTransaction(fn) {
    const tx = {
      get: async (refOrQuery) => {
        if (refOrQuery instanceof FakeDocRef) {
          if (this.failTxGetPaths.has(refOrQuery.path)) throw new Error('poison');
          return this.snapshot(refOrQuery);
        }
        return refOrQuery.get();
      },
      create: (ref, data) => {
        if (this.store.has(ref.path)) throw new Error(`already exists: ${ref.path}`);
        this.write(ref.path, data);
      },
      set: (ref, data, opts) => this.write(ref.path, data, opts),
      update: (ref, patch) => this.write(ref.path, patch, { merge: true }),
      delete: (ref) => this.store.delete(ref.path),
    };
    return fn(tx);
  }
}


const NOW = Date.parse('2026-12-29T17:55:00Z');
function baseDb(){ const db=new FakeDb(); db.seed('products/manga',{name:'Manga',available:true,stock:7,price:3}); return db; }
let seq=0;
function payload(paymentMethod='pix'){
  seq+=1;
  const built=buildCheckoutPayload({
    profile:{guestId:'',name:'Teste QA',whatsapp:'83999991234',cep:'58066126',street:'Rua Rosa Mística',neighborhood:'Muçumago',city:'João Pessoa - PB',number:'33',complement:'',distanceKm:0.5},
    deliveryMode:'flash',items:[{productId:'manga',quantity:1}],deliveryFee:5,distanceKm:0.5,paymentMethod});
  return {...built,orderId:`PED-MANUAL${String(seq).padStart(4,'0')}`,idempotencyKey:`PED-MANUAL${seq}-chave`,customer:{...built.customer,guestId:'guest-123456'}};
}

test('manual confirma pix aguardando: libera, registra quem/quando/valor, contabilidade recebe', async () => {
  const db=baseDb(); const order=await placeOrder(db,payload('pix'),{now:NOW});
  assert.equal(db.get(`orders/${order.id}`).status,'Aguardando Pagamento');
  const r=await confirmManualPayment(db,order.id,{by:'admin',now:NOW+1000});
  assert.equal(r.outcome,'confirmed'); assert.equal(r.expectedCents,800);
  const saved=db.get(`orders/${order.id}`);
  assert.equal(saved.status,'Pedido Recebido'); assert.equal(saved.paidVerified,true);
  assert.equal(saved.manualPaymentConfirmed,true); assert.equal(saved.manualPaymentConfirmedBy,'admin');
  assert.equal(saved.manualPaymentConfirmedAt,NOW+1000); assert.equal(saved.manualPaymentExpectedCents,800);
  assert.equal(saved.paymentSource,'manual_pix'); assert.equal(saved.expiresAt,undefined);
  assert.equal(db.get('products/manga').stock,6);
  assert.equal(accountingBucket(normalizeOrder({...saved,id:order.id})),'received');
});

test('webhook depois do manual não duplica; manual depois do webhook também não', async () => {
  const db=baseDb(); const a=await placeOrder(db,payload('pix'),{now:NOW});
  await confirmManualPayment(db,a.id,{by:'admin',now:NOW+1000});
  const hook=await confirmPaidOrder(db,a.id,{amountCents:800,paidAmountCents:800,now:NOW+2000});
  assert.equal(hook.outcome,'already_paid');
  assert.equal(db.get(`orders/${a.id}`).manualPaymentConfirmedAt,NOW+1000);
  assert.equal(db.get('products/manga').stock,6);

  const b=await placeOrder(db,payload('credit_card'),{now:NOW});
  await confirmPaidOrder(db,b.id,{amountCents:800,paidAmountCents:800,now:NOW+1000});
  const man=await confirmManualPayment(db,b.id,{by:'admin',now:NOW+2000});
  assert.equal(man.outcome,'already_paid');
  assert.equal(db.get(`orders/${b.id}`).manualPaymentConfirmed,undefined);
});

test('manual recusa dinheiro, cancelado e expirado com erro claro', async () => {
  const db=baseDb(); const cash=await placeOrder(db,payload('cash'),{now:NOW});
  await assert.rejects(()=>confirmManualPayment(db,cash.id,{now:NOW}),/dinheiro/);
  const pix=await placeOrder(db,payload('pix'),{now:NOW});
  db.seed(`orders/${pix.id}`,{...db.get(`orders/${pix.id}`),status:'Cancelado'});
  await assert.rejects(()=>confirmManualPayment(db,pix.id,{now:NOW}),/cancelado/);
  db.seed(`orders/${pix.id}`,{...db.get(`orders/${pix.id}`),status:'Expirado'});
  await assert.rejects(()=>confirmManualPayment(db,pix.id,{now:NOW}),/expirado/);
});

test('encomenda: manual confirma sinal e depois o saldo, sem duplicar', async () => {
  const db=baseDb();
  db.seed('orders/PED-ENC0000001',{id:'PED-ENC0000001',kind:'encomenda',status:'Aguardando Pagamento',paymentMethod:'pix',total:100,items:[],customer:{name:'Festa',whatsapp:'83999991234'},encomenda:{dueNowCents:5000,balanceCents:5000,totalCents:10000,paidCents:0}});
  const r=await confirmManualPayment(db,'PED-ENC0000001',{by:'admin',now:NOW});
  assert.equal(r.outcome,'confirmed'); assert.equal(r.expectedCents,5000);
  let saved=db.get('orders/PED-ENC0000001');
  assert.equal(saved.encomenda.paidCents,5000); assert.equal(saved.encomenda.balanceCents,5000);
  const bal=await confirmManualPayment(db,'PED-ENC0000001',{by:'admin',now:NOW+1000});
  assert.equal(bal.outcome,'balance_confirmed'); assert.equal(bal.expectedCents,5000);
  saved=db.get('orders/PED-ENC0000001');
  assert.equal(saved.encomenda.paidCents,10000); assert.equal(saved.encomenda.balanceCents,0);
  assert.equal(saved.manualBalanceConfirmed,true);
  const again=await confirmManualPayment(db,'PED-ENC0000001',{by:'admin',now:NOW+2000});
  assert.equal(again.outcome,'already_paid');
});

test('fiação: botão no card, modal de confirmação e endpoint admin', () => {
  const admin=readFileSync(new URL('../src/components/AdminPanel.tsx',import.meta.url),'utf8');
  assert.match(admin,/Confirmar recebimento do pagamento/);
  assert.match(admin,/Confirmar recebimento do saldo/);
  assert.match(admin,/action: 'confirm-manual-payment'/);
  assert.match(admin,/askConfirm\(\{[\s\S]*?Confirmar recebimento/);
  const endpoint=readFileSync(new URL('../api/order-status.js',import.meta.url),'utf8');
  assert.match(endpoint,/confirm-manual-payment/);
  assert.match(endpoint,/verifyAdmin/);
  assert.match(endpoint,/sendOrderStatusPush\(body\.orderId, 'Pedido Recebido'\)/);
});
