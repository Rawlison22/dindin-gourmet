import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AlertTriangle,
  ClipboardCopy,
  Factory,
  History,
  PackagePlus,
  Pencil,
  Plus,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { auth, firebaseReady } from '../firebase';
import { fetchProductionState, productionAction } from '../services/productionService';
import {
  buildShoppingList,
  formatQuantity,
  formatShoppingListText,
  parseQuantityBR,
  previewProduction,
} from '../services/productionLogic';
import type {
  IngredientUnit,
  ProductionIngredient,
  ProductionState,
} from '../types';

const ADMIN_UID = import.meta.env.VITE_ADMIN_UID as string | undefined;

const inputCls =
  'w-full bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2.5 text-sm text-slate-800';
const labelCls = 'block text-xs font-bold text-slate-600 mb-1';
const cardCls = 'bg-white rounded-3xl p-5 shadow-sm border border-slate-100 space-y-4';
const primaryBtn =
  'bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2.5 rounded-full text-sm disabled:opacity-50';
const ghostBtn =
  'bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-3 py-1.5 rounded-full text-xs disabled:opacity-50';

function movementLabel(m: ProductionState['movements'][number]): string {
  const when = new Date(m.createdAt).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  if (m.type === 'production') {
    const debits = (m.debits || [])
      .map((d) => `${d.ingredientName} −${formatQuantity(d.quantity)} ${d.unit} (restou ${formatQuantity(d.balanceAfter)} ${d.unit})`)
      .join(' · ');
    return `${when} — Produção: +${m.quantity} ${m.productName} (estoque do sabor: ${m.stockAfter})${
      m.noRecipe ? ' — sem receita cadastrada, nenhum insumo debitado' : debits ? ` — debitou: ${debits}` : ''
    }`;
  }
  if (m.type === 'purchase') {
    return `${when} — Compra: ${m.ingredientName} +${formatQuantity(m.delta ?? 0)} ${m.unit} (ficou ${formatQuantity(m.balanceAfter ?? 0)} ${m.unit})${m.note ? ` — ${m.note}` : ''}`;
  }
  return `${when} — Ajuste: ${m.ingredientName} ${(m.delta ?? 0) >= 0 ? '+' : ''}${formatQuantity(m.delta ?? 0)} ${m.unit} (ficou ${formatQuantity(m.balanceAfter ?? 0)} ${m.unit})${m.note ? ` — ${m.note}` : ''}`;
}

export function ProductionPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(!firebaseReady);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const unlocked = !!user && (!ADMIN_UID || user.uid === ADMIN_UID);

  const [state, setState] = useState<ProductionState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Entrada de produção
  const [prodProductId, setProdProductId] = useState('');
  const [prodQty, setProdQty] = useState('');
  const [prodKey, setProdKey] = useState('');

  // Insumo (cadastro/edição)
  const [editingIngredient, setEditingIngredient] = useState<ProductionIngredient | null>(null);
  const [ingName, setIngName] = useState('');
  const [ingUnit, setIngUnit] = useState<IngredientUnit>('ml');
  const [ingQuantity, setIngQuantity] = useState('');
  const [ingMin, setIngMin] = useState('');
  const [confirmDeleteIngredient, setConfirmDeleteIngredient] = useState<string | null>(null);

  // Compra / ajuste
  const [moveIngredientId, setMoveIngredientId] = useState('');
  const [moveQuantity, setMoveQuantity] = useState('');
  const [moveNote, setMoveNote] = useState('');

  // Receita
  const [recipeProductId, setRecipeProductId] = useState('');
  const [recipeRows, setRecipeRows] = useState<Array<{ ingredientId: string; quantity: string }>>([]);
  const [confirmDeleteRecipe, setConfirmDeleteRecipe] = useState(false);

  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.title = 'Estoque de Produção | Dindins Gourmet';
    const theme = localStorage.getItem('dindin_theme');
    if (theme === 'dark') document.documentElement.classList.add('dark');
  }, []);

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setState(await fetchProductionState());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o estoque de produção.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (unlocked) void reload();
  }, [unlocked, reload]);

  const run = useCallback(
    async (fn: () => Promise<string>) => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const message = await fn();
        await reload();
        setNotice(message);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erro inesperado. Nada foi alterado.');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [reload]
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    if (!auth) {
      setLoginError('Firebase ainda não configurado (confira o arquivo .env).');
      return;
    }
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (ADMIN_UID && cred.user.uid !== ADMIN_UID) {
        await signOut(auth);
        setLoginError('Esta conta não é a do administrador.');
        return;
      }
      setPassword('');
    } catch {
      setLoginError('E-mail ou senha incorretos.');
    }
  };

  const flavors = useMemo(
    () => (state?.products || []).filter((p) => !p.isCombo),
    [state]
  );
  const prodProduct = flavors.find((p) => p.id === prodProductId) || null;
  const prodRecipe = state?.recipes.find((r) => r.productId === prodProductId) || null;
  const prodQtyNumber = parseQuantityBR(prodQty);
  const preview = useMemo(
    () =>
      state && prodRecipe && prodQtyNumber
        ? previewProduction(prodRecipe, state.ingredients, prodQtyNumber)
        : [],
    [state, prodRecipe, prodQtyNumber]
  );
  const shoppingList = useMemo(
    () => (state ? buildShoppingList(state.ingredients) : []),
    [state]
  );
  const shoppingText = useMemo(() => formatShoppingListText(shoppingList), [shoppingList]);

  const startEditIngredient = (ing: ProductionIngredient | null) => {
    setEditingIngredient(ing);
    setIngName(ing?.name || '');
    setIngUnit(ing?.unit || 'ml');
    setIngQuantity(ing ? String(ing.quantity).replace('.', ',') : '');
    setIngMin(ing?.minQuantity !== null && ing?.minQuantity !== undefined ? String(ing.minQuantity).replace('.', ',') : '');
  };

  const openRecipe = (productId: string) => {
    setRecipeProductId(productId);
    setConfirmDeleteRecipe(false);
    const recipe = state?.recipes.find((r) => r.productId === productId);
    setRecipeRows(
      recipe?.items.length
        ? recipe.items.map((item) => ({
            ingredientId: item.ingredientId,
            quantity: String(item.quantityPerUnit).replace('.', ','),
          }))
        : [{ ingredientId: state?.ingredients[0]?.id || '', quantity: '' }]
    );
  };

  if (!authReady) {
    return <p className="text-center text-sm text-slate-500 py-16">Carregando…</p>;
  }

  if (!unlocked) {
    return (
      <main className="max-w-sm mx-auto px-4 py-16">
        <form onSubmit={handleLogin} className={`${cardCls} space-y-3`}>
          <h1 className="font-extrabold text-lg text-slate-800 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-amber-500" /> Estoque de Produção
          </h1>
          <p className="text-xs text-slate-500">Área do administrador. Entre para ver os insumos.</p>
          {!firebaseReady && (
            <p className="text-xs text-rose-600">Firebase não configurado: confira o arquivo .env.</p>
          )}
          <input type="email" required autoComplete="username" value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="E-mail do administrador" className={inputCls} />
          <input type="password" required autoComplete="current-password" value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="Senha" className={inputCls} />
          {loginError && <p className="text-xs text-rose-600">{loginError}</p>}
          <button type="submit" className="w-full bg-slate-800 text-white font-bold py-3 rounded-full text-sm">
            Entrar
          </button>
          <a href="/" className="block text-center text-xs text-slate-400">Voltar para a loja</a>
        </form>
      </main>
    );
  }

  return (
    <main className="max-w-4xl mx-auto px-4 py-6 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-extrabold text-2xl text-slate-800 flex items-center gap-2">
          <Factory className="w-7 h-7 text-amber-500" /> Estoque de Produção
        </h1>
        {!embedded && (
          <div className="flex gap-2">
            <a href="/" className={ghostBtn}>Ver loja</a>
            <button type="button" className={ghostBtn} onClick={() => auth && void signOut(auth)}>
              Sair
            </button>
          </div>
        )}
      </header>
      <p className="text-sm text-slate-500 -mt-3">
        Insumos para produzir os dindins: cadastre o que tem, monte a receita de cada sabor e, ao dar
        entrada da produção, o sistema soma no estoque do sabor e debita os insumos sozinho.
      </p>

      {error && (
        <div role="alert" className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl px-4 py-3 text-sm flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl px-4 py-3 text-sm">
          {notice}
        </div>
      )}
      {loading && !state && <p className="text-sm text-slate-500">Carregando estoque de produção…</p>}

      {state && (
        <>
          {/* Entrada de produção */}
          <section className={cardCls}>
            <h2 className="font-extrabold text-slate-800 flex items-center gap-2">
              <PackagePlus className="w-5 h-5 text-emerald-600" /> Entrada de produção
            </h2>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls} htmlFor="prod-flavor">Sabor produzido</label>
                <select id="prod-flavor" className={inputCls} value={prodProductId}
                  onChange={(e) => { setProdProductId(e.target.value); setProdKey(''); }}>
                  <option value="">Escolha o sabor…</option>
                  {flavors.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} (estoque: {p.stock})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls} htmlFor="prod-qty">Quantidade produzida (dindins)</label>
                <input id="prod-qty" className={inputCls} inputMode="numeric" placeholder="Ex.: 10"
                  value={prodQty} onChange={(e) => { setProdQty(e.target.value); setProdKey(''); }} />
              </div>
            </div>

            {prodProduct && prodQtyNumber !== null && prodQtyNumber > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 text-sm space-y-1.5">
                <p className="font-bold text-slate-700">
                  Prévia: +{formatQuantity(prodQtyNumber)} {prodProduct.name} no estoque do sabor
                  ({prodProduct.stock} → {prodProduct.stock + prodQtyNumber})
                </p>
                {!prodRecipe && (
                  <p className="text-amber-700 flex gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    Este sabor ainda não tem receita cadastrada: a entrada soma no estoque, mas
                    nenhum insumo será debitado. Cadastre a receita abaixo para automatizar.
                  </p>
                )}
                {preview.map((line) => (
                  <p key={line.ingredientId} className={line.insufficient || line.missingIngredient ? 'text-rose-700' : 'text-slate-600'}>
                    • {line.ingredientName}: debita {formatQuantity(line.debit)} {line.unit}
                    {' '}({formatQuantity(line.balanceBefore)} → {formatQuantity(line.balanceAfter)} {line.unit})
                    {line.missingIngredient && ' — insumo removido! Corrija a receita antes.'}
                    {!line.missingIngredient && line.insufficient &&
                      ` — vai faltar ${formatQuantity(Math.abs(line.balanceAfter))} ${line.unit} (entra na lista de compras)`}
                  </p>
                ))}
              </div>
            )}

            <button
              type="button"
              className={primaryBtn}
              disabled={busy || !prodProduct || !prodQtyNumber || prodQtyNumber <= 0 || !Number.isInteger(prodQtyNumber)}
              onClick={() => {
                if (!prodProduct || !prodQtyNumber) return;
                const key = prodKey || `prod-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                setProdKey(key);
                void run(async () => {
                  const result = await productionAction<{
                    already?: boolean;
                    noRecipe?: boolean;
                    insufficient?: Array<{ ingredientName: string }>;
                    product?: { stock: number };
                  }>('production', {
                    productId: prodProduct.id,
                    quantity: prodQtyNumber,
                    idempotencyKey: key,
                  });
                  setProdQty('');
                  setProdKey('');
                  if (result.already) return 'Essa entrada já tinha sido registrada (nada foi debitado de novo).';
                  const warnings = [
                    result.noRecipe ? 'Sem receita cadastrada: nenhum insumo foi debitado.' : '',
                    result.insufficient?.length
                      ? `Ficou faltando: ${result.insufficient.map((i) => i.ingredientName).join(', ')} (veja a lista de compras).`
                      : '',
                  ].filter(Boolean).join(' ');
                  return `Entrada registrada: +${prodQtyNumber} ${prodProduct.name} (estoque do sabor: ${result.product?.stock}). ${warnings}`.trim();
                });
              }}
            >
              {busy ? 'Registrando…' : 'Confirmar entrada de produção'}
            </button>
          </section>

          {/* Lista de compras */}
          <section className={cardCls}>
            <h2 className="font-extrabold text-slate-800 flex items-center gap-2">
              <ShoppingCart className="w-5 h-5 text-amber-500" /> Lista de compras
            </h2>
            {shoppingList.length === 0 ? (
              <p className="text-sm text-slate-500">Nada faltando: nenhum insumo abaixo do mínimo ou negativo. ✅</p>
            ) : (
              <ul className="text-sm space-y-1">
                {shoppingList.map((item) => (
                  <li key={item.ingredientId} className="text-slate-700">
                    • <strong>{item.name}</strong>: comprar {formatQuantity(item.missing)} {item.unit}
                    {' '}(tem {formatQuantity(item.quantity)} {item.unit}
                    {item.minQuantity !== null ? `, mínimo ${formatQuantity(item.minQuantity)} ${item.unit}` : ''})
                  </li>
                ))}
              </ul>
            )}
            <div>
              <label className={labelCls} htmlFor="shopping-text">Texto pronto para encaminhar</label>
              <textarea id="shopping-text" readOnly rows={Math.min(10, shoppingText.split('\n').length)}
                className={`${inputCls} selectable-text`} value={shoppingText} />
            </div>
            <button
              type="button"
              className={ghostBtn}
              onClick={() => {
                void navigator.clipboard?.writeText(shoppingText).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                }).catch(() => setError('Não consegui copiar automaticamente. Selecione o texto acima e copie manualmente.'));
              }}
            >
              <span className="inline-flex items-center gap-1">
                <ClipboardCopy className="w-3.5 h-3.5" /> {copied ? 'Copiado!' : 'Copiar lista'}
              </span>
            </button>
          </section>

          {/* Insumos */}
          <section className={cardCls}>
            <h2 className="font-extrabold text-slate-800">Insumos</h2>
            {state.ingredients.length === 0 ? (
              <p className="text-sm text-slate-500">
                Nenhum insumo cadastrado ainda. Cadastre o primeiro abaixo (ex.: Leite em ml,
                Leite condensado em g, Saquinho em un).
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {state.ingredients.map((ing) => {
                  const low = ing.quantity < 0 || (ing.minQuantity !== null && ing.quantity < ing.minQuantity);
                  return (
                    <li key={ing.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm">
                        <strong className="text-slate-800">{ing.name}</strong>{' '}
                        <span className={low ? 'text-rose-700 font-bold' : 'text-slate-600'}>
                          {formatQuantity(ing.quantity)} {ing.unit}
                          {ing.quantity < 0 ? ' (faltando!)' : ''}
                        </span>
                        {ing.minQuantity !== null && (
                          <span className="text-slate-400"> · mínimo {formatQuantity(ing.minQuantity)} {ing.unit}</span>
                        )}
                      </div>
                      <div className="flex gap-1.5">
                        <button type="button" className={ghostBtn} onClick={() => startEditIngredient(ing)}>
                          <span className="inline-flex items-center gap-1"><Pencil className="w-3.5 h-3.5" /> Editar</span>
                        </button>
                        {confirmDeleteIngredient === ing.id ? (
                          <>
                            <button type="button" disabled={busy}
                              className="bg-rose-600 text-white font-semibold px-3 py-1.5 rounded-full text-xs disabled:opacity-50"
                              onClick={() => void run(async () => {
                                await productionAction('deleteIngredient', { ingredientId: ing.id });
                                setConfirmDeleteIngredient(null);
                                return `Insumo ${ing.name} excluído.`;
                              })}>
                              Confirmar exclusão
                            </button>
                            <button type="button" className={ghostBtn} onClick={() => setConfirmDeleteIngredient(null)}>
                              Cancelar
                            </button>
                          </>
                        ) : (
                          <button type="button" className={ghostBtn} onClick={() => setConfirmDeleteIngredient(ing.id)}>
                            <span className="inline-flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" /> Excluir</span>
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="border-t border-slate-100 pt-4 space-y-3">
              <h3 className="text-sm font-extrabold text-slate-700">
                {editingIngredient ? `Editar insumo: ${editingIngredient.name}` : 'Cadastrar insumo'}
              </h3>
              <div className="grid sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className={labelCls} htmlFor="ing-name">Nome</label>
                  <input id="ing-name" className={inputCls} placeholder="Ex.: Leite condensado"
                    value={ingName} onChange={(e) => setIngName(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls} htmlFor="ing-unit">Unidade</label>
                  <select id="ing-unit" className={inputCls} value={ingUnit}
                    onChange={(e) => setIngUnit(e.target.value as IngredientUnit)}>
                    <option value="ml">ml</option>
                    <option value="g">g</option>
                    <option value="un">un</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="ing-min">Estoque mínimo (opcional)</label>
                  <input id="ing-min" className={inputCls} inputMode="decimal" placeholder="Ex.: 1000"
                    value={ingMin} onChange={(e) => setIngMin(e.target.value)} />
                </div>
                {!editingIngredient && (
                  <div>
                    <label className={labelCls} htmlFor="ing-qty">Quantidade atual ({ingUnit})</label>
                    <input id="ing-qty" className={inputCls} inputMode="decimal" placeholder="Ex.: 2000"
                      value={ingQuantity} onChange={(e) => setIngQuantity(e.target.value)} />
                  </div>
                )}
              </div>
              {editingIngredient && (
                <p className="text-xs text-slate-500">
                  A quantidade não muda por aqui: use compra ou ajuste abaixo, para ficar no histórico.
                </p>
              )}
              <div className="flex gap-2">
                <button type="button" className={primaryBtn} disabled={busy || !ingName.trim()}
                  onClick={() => void run(async () => {
                    await productionAction('saveIngredient', {
                      ...(editingIngredient ? { id: editingIngredient.id } : {}),
                      name: ingName.trim(),
                      unit: ingUnit,
                      minQuantity: ingMin.trim() ? parseQuantityBR(ingMin) : null,
                      ...(editingIngredient ? {} : { quantity: parseQuantityBR(ingQuantity) ?? 0 }),
                    });
                    const wasEditing = Boolean(editingIngredient);
                    startEditIngredient(null);
                    return wasEditing ? 'Insumo atualizado.' : `Insumo ${ingName.trim()} cadastrado.`;
                  })}>
                  {editingIngredient ? 'Salvar insumo' : 'Cadastrar insumo'}
                </button>
                {editingIngredient && (
                  <button type="button" className={ghostBtn} onClick={() => startEditIngredient(null)}>
                    Cancelar edição
                  </button>
                )}
              </div>
            </div>

            {/* Compra / ajuste */}
            <div className="border-t border-slate-100 pt-4 space-y-3">
              <h3 className="text-sm font-extrabold text-slate-700">Compra ou ajuste de insumo</h3>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls} htmlFor="move-ing">Insumo</label>
                  <select id="move-ing" className={inputCls} value={moveIngredientId}
                    onChange={(e) => setMoveIngredientId(e.target.value)}>
                    <option value="">Escolha…</option>
                    {state.ingredients.map((ing) => (
                      <option key={ing.id} value={ing.id}>{ing.name} ({ing.unit})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor="move-qty">Quantidade</label>
                  <input id="move-qty" className={inputCls} inputMode="decimal"
                    placeholder="Na unidade do insumo" value={moveQuantity}
                    onChange={(e) => setMoveQuantity(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls} htmlFor="move-note">Observação (opcional)</label>
                  <input id="move-note" className={inputCls} placeholder="Ex.: caixa no Atacadão"
                    value={moveNote} onChange={(e) => setMoveNote(e.target.value)} />
                </div>
              </div>
              <p className="text-xs text-slate-500">
                <strong>Compra</strong> soma a quantidade (comprou 1 litro de leite = +1000 ml).{' '}
                <strong>Ajuste</strong> define a quantidade atual contada (corrige o saldo).
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primaryBtn}
                  disabled={busy || !moveIngredientId || parseQuantityBR(moveQuantity) === null}
                  onClick={() => void run(async () => {
                    await productionAction('purchase', {
                      ingredientId: moveIngredientId,
                      quantity: parseQuantityBR(moveQuantity),
                      note: moveNote.trim(),
                    });
                    setMoveQuantity(''); setMoveNote('');
                    return 'Compra registrada no estoque de produção.';
                  })}>
                  Registrar compra (somar)
                </button>
                <button type="button" className={ghostBtn}
                  disabled={busy || !moveIngredientId || parseQuantityBR(moveQuantity) === null}
                  onClick={() => void run(async () => {
                    await productionAction('adjustment', {
                      ingredientId: moveIngredientId,
                      quantity: parseQuantityBR(moveQuantity),
                      note: moveNote.trim(),
                    });
                    setMoveQuantity(''); setMoveNote('');
                    return 'Ajuste registrado.';
                  })}>
                  Ajustar para esta quantidade
                </button>
              </div>
            </div>
          </section>

          {/* Receitas */}
          <section className={cardCls}>
            <h2 className="font-extrabold text-slate-800">Receitas por sabor</h2>
            <p className="text-sm text-slate-500 -mt-2">
              Quanto de cada insumo vai em <strong>1 dindin</strong> do sabor. Combos não têm receita
              (são montados dos sabores).
            </p>
            <ul className="divide-y divide-slate-100">
              {flavors.map((p) => {
                const recipe = state.recipes.find((r) => r.productId === p.id);
                return (
                  <li key={p.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm">
                      <strong className="text-slate-800">{p.name}</strong>{' '}
                      <span className="text-slate-500">
                        {recipe
                          ? recipe.items.map((item) => {
                              const ing = state.ingredients.find((i) => i.id === item.ingredientId);
                              return `${ing?.name ?? 'insumo removido'} ${formatQuantity(item.quantityPerUnit)} ${ing?.unit ?? ''}`;
                            }).join(' · ')
                          : 'sem receita'}
                      </span>
                    </div>
                    <button type="button" className={ghostBtn} onClick={() => openRecipe(p.id)}>
                      {recipe ? 'Editar receita' : 'Cadastrar receita'}
                    </button>
                  </li>
                );
              })}
            </ul>

            {recipeProductId && (
              <div className="border-t border-slate-100 pt-4 space-y-3">
                <h3 className="text-sm font-extrabold text-slate-700">
                  Receita: {flavors.find((p) => p.id === recipeProductId)?.name} (por 1 dindin)
                </h3>
                {state.ingredients.length === 0 && (
                  <p className="text-sm text-amber-700">Cadastre os insumos primeiro, depois monte a receita.</p>
                )}
                {recipeRows.map((row, index) => (
                  <div key={index} className="grid grid-cols-[1fr_130px_auto] gap-2 items-end">
                    <div>
                      <label className={labelCls} htmlFor={`recipe-ing-${index}`}>Insumo</label>
                      <select id={`recipe-ing-${index}`} className={inputCls} value={row.ingredientId}
                        onChange={(e) => setRecipeRows(recipeRows.map((r, i) => i === index ? { ...r, ingredientId: e.target.value } : r))}>
                        <option value="">Escolha…</option>
                        {state.ingredients.map((ing) => (
                          <option key={ing.id} value={ing.id}>{ing.name} ({ing.unit})</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls} htmlFor={`recipe-qty-${index}`}>
                        Por dindin ({state.ingredients.find((i) => i.id === row.ingredientId)?.unit || 'unidade'})
                      </label>
                      <input id={`recipe-qty-${index}`} className={inputCls} inputMode="decimal" placeholder="Ex.: 60"
                        value={row.quantity}
                        onChange={(e) => setRecipeRows(recipeRows.map((r, i) => i === index ? { ...r, quantity: e.target.value } : r))} />
                    </div>
                    <button type="button" className={ghostBtn} aria-label="Remover linha"
                      onClick={() => setRecipeRows(recipeRows.filter((_, i) => i !== index))}>
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={ghostBtn}
                    onClick={() => setRecipeRows([...recipeRows, { ingredientId: '', quantity: '' }])}>
                    <span className="inline-flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Adicionar insumo</span>
                  </button>
                  <button type="button" className={primaryBtn} disabled={busy}
                    onClick={() => void run(async () => {
                      await productionAction('saveRecipe', {
                        productId: recipeProductId,
                        items: recipeRows
                          .filter((r) => r.ingredientId)
                          .map((r) => ({ ingredientId: r.ingredientId, quantityPerUnit: parseQuantityBR(r.quantity) })),
                      });
                      return 'Receita salva. As próximas entradas desse sabor já debitam os insumos.';
                    })}>
                    Salvar receita
                  </button>
                  {state.recipes.some((r) => r.productId === recipeProductId) &&
                    (confirmDeleteRecipe ? (
                      <>
                        <button type="button" disabled={busy}
                          className="bg-rose-600 text-white font-semibold px-3 py-1.5 rounded-full text-xs disabled:opacity-50"
                          onClick={() => void run(async () => {
                            await productionAction('deleteRecipe', { productId: recipeProductId });
                            setConfirmDeleteRecipe(false);
                            setRecipeRows([{ ingredientId: '', quantity: '' }]);
                            return 'Receita excluída.';
                          })}>
                          Confirmar exclusão da receita
                        </button>
                        <button type="button" className={ghostBtn} onClick={() => setConfirmDeleteRecipe(false)}>
                          Cancelar
                        </button>
                      </>
                    ) : (
                      <button type="button" className={ghostBtn} onClick={() => setConfirmDeleteRecipe(true)}>
                        Excluir receita
                      </button>
                    ))}
                </div>
              </div>
            )}
          </section>

          {/* Histórico */}
          <section className={cardCls}>
            <h2 className="font-extrabold text-slate-800 flex items-center gap-2">
              <History className="w-5 h-5 text-slate-500" /> Histórico de movimentações
            </h2>
            {state.movements.length === 0 ? (
              <p className="text-sm text-slate-500">Nenhuma movimentação ainda.</p>
            ) : (
              <ul className="text-sm text-slate-600 space-y-1.5">
                {state.movements.map((m) => (
                  <li key={m.id} className="border-b border-slate-50 pb-1.5">{movementLabel(m)}</li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
