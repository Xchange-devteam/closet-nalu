// criar-cobranca-asaas — Closet Nalu
// Recebe { itens, forma: 'PIX'|'BOLETO'|'CARTAO', parcelas?, cartao?, titular?, cpf?, telefone? } + JWT.
// Cartao: os dados vao direto ao Asaas nesta requisicao; nunca sao gravados nem registrados em log.
// Calcula o total com os preços do banco, cria/reusa o cliente no Asaas,
// cria a cobrança no meio escolhido, guarda QR Code Pix / linha do boleto no pedido
// e devolve { pedido_id, invoice_url } para o checkout transparente.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

const ASAAS_URL = (Deno.env.get('ASAAS_API_URL') ?? '').replace(/\/+$/, '');
const ASAAS_KEY = Deno.env.get('ASAAS_API_KEY') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SITE_URL = (Deno.env.get('SITE_URL') ?? 'https://www.closetnalu.com.br').replace(/\/+$/, '');
const MAX_PARCELAS = 3;

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    return keys.default ?? (Object.values(keys)[0] as string) ?? '';
  } catch {
    return '';
  }
}

const admin = createClient(SUPABASE_URL, serviceKey(), {
  auth: { persistSession: false },
});

// ---------- Frete (Melhor Envio) ----------
const ME_URL = (Deno.env.get('MELHOR_ENVIO_URL') ?? 'https://melhorenvio.com.br').replace(/\/+$/, '');
const ME_TOKEN = Deno.env.get('MELHOR_ENVIO_TOKEN') ?? '';
const CEP_ORIGEM = Deno.env.get('CEP_ORIGEM') ?? '28941068';
// Medidas padrao de cada peca embalada (cm e kg). Ajuste aqui se precisar.
const PECA = { width: 20, height: 4, length: 28, weight: 0.4 };

// Transportadoras em que a loja consegue postar (o resto nao aparece para o cliente)
const TRANSPORTADORAS = ['correios', 'jadlog', 'loggi', 'jet', 'j&t'];
function transportadoraPermitida(sv: any) {
  const empresa = String(sv?.company?.name ?? '').toLowerCase();
  const servico = String(sv?.name ?? '').toLowerCase();
  return TRANSPORTADORAS.some((t) => empresa.includes(t)) && servico.includes('centralizado') === false;
}

async function cotarFrete(cepDestino: string, itens: any[]) {
  const ids = [...new Set(itens.map((i) => i?.produto_id).filter((x) => typeof x === 'string'))];
  const precos = new Map<string, number>();
  if (ids.length > 0) {
    const { data } = await admin
      .from('produtos')
      .select('id, preco_base, preco_promocional, em_promocao')
      .in('id', ids);
    for (const p of data ?? []) {
      precos.set(p.id, p.em_promocao && p.preco_promocional ? Number(p.preco_promocional) : Number(p.preco_base));
    }
  }
  const products = itens
    .filter((i) => precos.has(i?.produto_id))
    .map((i, n) => ({
      id: String(n + 1),
      ...PECA,
      insurance_value: precos.get(i.produto_id),
      quantity: Math.max(1, Math.min(20, Math.floor(Number(i.quantidade) || 1))),
    }));
  if (products.length === 0) return [];

  const r = await fetch(`${ME_URL}/api/v2/me/shipment/calculate`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ME_TOKEN}`,
      'User-Agent': 'Closet Nalu (loja.closetnalu@gmail.com)',
    },
    body: JSON.stringify({
      from: { postal_code: CEP_ORIGEM },
      to: { postal_code: cepDestino },
      products,
      options: { receipt: false, own_hand: false },
    }),
  });
  const data: any = await r.json().catch(() => null);
  if (r.ok === false || Array.isArray(data) === false) {
    console.error('Melhor Envio:', r.status, String(JSON.stringify(data)).slice(0, 300));
    throw new Error('frete_indisponivel');
  }
  return data
    .filter((sv: any) => sv && sv.error == null && (sv.price == null) === false && transportadoraPermitida(sv))
    .map((sv: any) => ({
      id: Number(sv.id),
      nome: `${sv.company?.name ?? ''} ${sv.name ?? ''}`.trim(),
      preco: Math.round(Number(sv.custom_price ?? sv.price) * 100) / 100,
      prazo: Number(sv.custom_delivery_time ?? sv.delivery_time) || null,
    }))
    .sort((a: any, b: any) => a.preco - b.preco);
}

async function asaas(path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`${ASAAS_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'closet-nalu',
      access_token: ASAAS_KEY,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg =
      data?.errors?.map((e: any) => e.description).join('; ') || `HTTP ${r.status}`;
    throw new Error(`Asaas: ${msg}`);
  }
  return data;
}

const soDigitos = (s: unknown) => String(s ?? '').replace(/\D/g, '');

function cpfValido(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const dv = (n: number) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(cpf[i]) * (n + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return dv(9) === Number(cpf[9]) && dv(10) === Number(cpf[10]);
}

// Data de vencimento no fuso de Brasília (UTC-3), N dias à frente
function vencimento(dias = 3): string {
  const d = new Date(Date.now() - 3 * 3600_000 + dias * 86400_000);
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'metodo_invalido' }, 405);

  let pedidoId: string | null = null;

  try {
    const body: any = await req.json().catch(() => ({}));

    // 0. Cotacao de frete (sem login: o cliente ve o frete antes de entrar)
    if (body.acao === 'cotar_frete') {
      const cepDestino = soDigitos(body.cep);
      if ((cepDestino.length === 8) === false) return json({ error: 'cep_invalido' }, 400);
      try {
        const opcoes = await cotarFrete(cepDestino, Array.isArray(body.itens) ? body.itens : []);
        return json({ opcoes });
      } catch (e) {
        return json({ error: 'frete_indisponivel' }, 502);
      }
    }

    // 1. Usuário logado
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !auth?.user) return json({ error: 'nao_autenticado' }, 401);
    const user = auth.user;

    // Estorno pelo admin (somente administradores)
    if (body.acao === 'estornar') {
      const { data: perfilAdm } = await admin.from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (perfilAdm?.role !== 'admin') return json({ error: 'sem_permissao' }, 403);
      const { data: ped } = await admin
        .from('pedidos')
        .select('id, status, forma_pagamento, asaas_payment_id')
        .eq('id', String(body.pedido_id ?? ''))
        .maybeSingle();
      if (!ped) return json({ error: 'pedido_nao_encontrado' }, 404);
      if (ped.status !== 'pago') return json({ error: 'pedido_nao_pago' }, 400);
      if (!ped.asaas_payment_id) return json({ error: 'sem_cobranca' }, 400);
      if (ped.forma_pagamento === 'BOLETO') return json({ error: 'boleto_manual' }, 400);
      try {
        const pag: any = await asaas(`/payments/${ped.asaas_payment_id}`);
        if (pag?.installment) await asaas(`/installments/${pag.installment}/refund`, 'POST', {});
        else await asaas(`/payments/${ped.asaas_payment_id}/refund`, 'POST', {});
      } catch (e) {
        return json({ error: 'estorno_falhou', detalhe: String((e as Error)?.message ?? e) }, 502);
      }
      await admin
        .from('pedidos')
        .update({ status: 'estornado', atualizado_em: new Date().toISOString() })
        .eq('id', ped.id)
        .eq('status', 'pago');
      return json({ ok: true });
    }

    // 2. Corpo da requisição (lido no início)
    // Sem forma informada (versão antiga do site) → UNDEFINED: cliente escolhe na página do Asaas
    const forma: string =
      body.forma === 'PIX' || body.forma === 'BOLETO' || body.forma === 'CARTAO' ? body.forma : 'UNDEFINED';
    const billingType = forma === 'CARTAO' ? 'CREDIT_CARD' : forma;
    const parcelas =
      forma === 'CARTAO' ? Math.min(MAX_PARCELAS, Math.max(1, Math.floor(Number(body.parcelas) || 1))) : 1;

    // Dados do cartao (checkout transparente de credito)
    const cartao = {
      nome: String(body.cartao?.nome ?? '').trim().toUpperCase(),
      numero: soDigitos(body.cartao?.numero),
      mes: soDigitos(body.cartao?.mes).padStart(2, '0'),
      ano: soDigitos(body.cartao?.ano),
      cvv: soDigitos(body.cartao?.cvv),
    };
    const titular = {
      cpf: soDigitos(body.titular?.cpf),
      cep: soDigitos(body.titular?.cep),
      numero: String(body.titular?.numero ?? '').trim(),
      telefone: soDigitos(body.titular?.telefone),
    };
    if (forma === 'CARTAO') {
      const mesNum = Number(cartao.mes);
      const cartaoOk =
        cartao.nome.length >= 3 &&
        cartao.numero.length >= 13 && cartao.numero.length <= 19 &&
        mesNum >= 1 && mesNum <= 12 &&
        cartao.ano.length === 4 &&
        cartao.cvv.length >= 3 && cartao.cvv.length <= 4 &&
        cpfValido(titular.cpf) &&
        titular.cep.length === 8 &&
        titular.numero.length >= 1 &&
        titular.telefone.length >= 10 && titular.telefone.length <= 11;
      if (cartaoOk === false) return json({ error: 'cartao_incompleto' }, 400);
    }
    const ipCliente =
      (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() ||
      req.headers.get('cf-connecting-ip') ||
      '';
    const itens: any[] = Array.isArray(body.itens) ? body.itens : [];
    if (itens.length === 0 || itens.length > 50) return json({ error: 'sacola_vazia' }, 400);
    for (const it of itens) {
      const q = Number(it?.quantidade);
      if (typeof it?.produto_id !== 'string' || !Number.isInteger(q) || q < 1 || q > 20) {
        return json({ error: 'item_invalido' }, 400);
      }
    }

    // 3. Perfil + CPF
    const { data: perfil } = await admin
      .from('profiles')
      .select('nome, email, telefone, cpf, asaas_customer_id')
      .eq('id', user.id)
      .maybeSingle();

    const cpf = soDigitos(body.cpf) || perfil?.cpf || '';
    if (!cpf) return json({ error: 'cpf_obrigatorio' }, 400);
    if (!cpfValido(cpf)) return json({ error: 'cpf_invalido' }, 400);

    let customerId: string | null = perfil?.asaas_customer_id ?? null;
    if (cpf !== perfil?.cpf) {
      // CPF novo ou alterado → cliente novo no Asaas
      customerId = null;
      await admin.from('profiles').update({ cpf, asaas_customer_id: null }).eq('id', user.id);
    }

    const nome =
      perfil?.nome || user.user_metadata?.full_name || user.user_metadata?.name || user.email;
    const email = perfil?.email || user.email;
    const telefone = soDigitos(body.telefone) || soDigitos(perfil?.telefone);
    if (!telefone || telefone.length < 10) return json({ error: 'telefone_obrigatorio' }, 400);

    // 4. Preços reais do banco (nunca confia no front)
    const ids = [...new Set(itens.map((i) => i.produto_id))];
    const { data: produtos, error: prodErr } = await admin
      .from('produtos')
      .select('id, nome, preco_base, preco_promocional, em_promocao, ativo, tamanhos, produto_variantes(tamanho, cor, estoque)')
      .in('id', ids);
    if (prodErr) throw prodErr;
    const mapa = new Map<string, any>((produtos ?? []).map((p: any) => [p.id, p]));

    let totalCentavos = 0;
    const linhas: any[] = [];
    const qtdPorVariante = new Map<string, number>();
    for (const it of itens) {
      const p = mapa.get(it.produto_id);
      if (!p || !p.ativo) {
        return json({ error: 'produto_indisponivel', produto_id: it.produto_id }, 400);
      }
      const tamanho = it.tamanho ? String(it.tamanho) : null;
      if (tamanho && Array.isArray(p.tamanhos) && p.tamanhos.length && !p.tamanhos.includes(tamanho)) {
        return json({ error: 'tamanho_invalido', produto_id: p.id }, 400);
      }
      // Cor e estoque (so para pecas com variantes cadastradas)
      const variantes: any[] = Array.isArray(p.produto_variantes) ? p.produto_variantes : [];
      let cor: string | null = null;
      if (variantes.length > 0) {
        cor = it.cor ? String(it.cor) : null;
        const v = variantes.find((x: any) => x.tamanho === tamanho && x.cor === cor);
        const chaveVar = p.id + '|' + tamanho + '|' + cor;
        const jaPedido = (qtdPorVariante.get(chaveVar) ?? 0) + Number(it.quantidade);
        if (!v || Number(v.estoque) < jaPedido) {
          return json({ error: 'sem_estoque', produto_id: p.id }, 400);
        }
        qtdPorVariante.set(chaveVar, jaPedido);
      }
      const preco =
        p.em_promocao && p.preco_promocional != null
          ? Number(p.preco_promocional)
          : Number(p.preco_base);
      const centavos = Math.round(preco * 100);
      const qtd = Number(it.quantidade);
      totalCentavos += centavos * qtd;
      linhas.push({
        produto_id: p.id,
        nome_produto: p.nome,
        preco_unit: centavos / 100,
        quantidade: qtd,
        tamanho,
        cor,
      });
    }
    const subtotal = totalCentavos / 100;

    // Entrega: retirada na loja (gratis) ou frete recalculado aqui no servidor
    const ent: any = body.entrega ?? {};
    const tipoEntrega = ent.tipo === 'RETIRADA' ? 'RETIRADA' : ent.tipo === 'ENTREGA' ? 'ENTREGA' : '';
    if (tipoEntrega === '') return json({ error: 'entrega_obrigatoria' }, 400);
    const endereco = {
      cep: soDigitos(ent.cep),
      rua: String(ent.rua ?? '').trim(),
      numero: String(ent.numero ?? '').trim(),
      complemento: String(ent.complemento ?? '').trim(),
      bairro: String(ent.bairro ?? '').trim(),
      cidade: String(ent.cidade ?? '').trim(),
      uf: String(ent.uf ?? '').trim().toUpperCase().slice(0, 2),
    };
    let frete: { valor: number; nome: string; id: number | null; prazo: number | null } =
      { valor: 0, nome: 'Retirada na loja', id: null, prazo: null };
    if (tipoEntrega === 'ENTREGA') {
      const enderecoOk =
        endereco.cep.length === 8 && endereco.rua.length > 0 && endereco.numero.length > 0 &&
        endereco.bairro.length > 0 && endereco.cidade.length > 0 && endereco.uf.length === 2;
      if (enderecoOk === false) return json({ error: 'endereco_incompleto' }, 400);
      let opcoes: any[] = [];
      try {
        opcoes = await cotarFrete(endereco.cep, itens);
      } catch (e) {
        return json({ error: 'frete_indisponivel' }, 502);
      }
      const escolhido = opcoes.find((o) => Number(o.id) === Number(ent.servico_id));
      if (escolhido === undefined) return json({ error: 'frete_invalido' }, 400);
      frete = { valor: escolhido.preco, nome: escolhido.nome, id: escolhido.id, prazo: escolhido.prazo };
    }
    // Desconto de 5% no Pix, so sobre os produtos (frete cheio)
    const desconto = forma === 'PIX' ? Math.round(subtotal * 0.05 * 100) / 100 : 0;
    const total = Math.round((subtotal - desconto + frete.valor) * 100) / 100;
    if (total < 5) return json({ error: 'valor_minimo', minimo: 5 }, 400);

    // 5. Cliente no Asaas (cria uma vez, reusa depois)
    if (!customerId) {
      const cli = await asaas('/customers', 'POST', {
        name: nome,
        cpfCnpj: cpf,
        email,
        ...(telefone.length >= 10 && telefone.length <= 11 ? { mobilePhone: telefone } : {}),
        externalReference: user.id,
      });
      customerId = cli.id;
      await admin.from('profiles').update({ asaas_customer_id: customerId }).eq('id', user.id);
    }

    // 6. Pedido + itens
    const { data: pedido, error: pedErr } = await admin
      .from('pedidos')
      .insert({
        cliente_id: user.id,
        nome_cliente: nome,
        email_cliente: email,
        telefone_cliente: telefone || null,
        total,
        subtotal,
        desconto,
        frete_valor: frete.valor,
        frete_servico: frete.nome,
        frete_servico_id: frete.id,
        frete_prazo: frete.prazo,
        entrega_tipo: tipoEntrega,
        entrega_cep: tipoEntrega === 'ENTREGA' ? endereco.cep : null,
        entrega_rua: tipoEntrega === 'ENTREGA' ? endereco.rua : null,
        entrega_numero: tipoEntrega === 'ENTREGA' ? endereco.numero : null,
        entrega_complemento: tipoEntrega === 'ENTREGA' ? endereco.complemento || null : null,
        entrega_bairro: tipoEntrega === 'ENTREGA' ? endereco.bairro : null,
        entrega_cidade: tipoEntrega === 'ENTREGA' ? endereco.cidade : null,
        entrega_uf: tipoEntrega === 'ENTREGA' ? endereco.uf : null,
        status: 'pendente',
        forma_pagamento: forma === 'UNDEFINED' ? null : forma,
        parcelas: forma === 'CARTAO' ? parcelas : null,
      })
      .select('id')
      .single();
    if (pedErr) throw pedErr;
    pedidoId = pedido.id as string;

    const { error: itErr } = await admin
      .from('pedido_itens')
      .insert(linhas.map((l) => ({ ...l, pedido_id: pedidoId })));
    if (itErr) throw itErr;

    // 7. Cobrança no Asaas, já no meio escolhido
    const dadosCobranca: Record<string, unknown> = {
      customer: customerId,
      billingType,
      dueDate: vencimento(3),
      description: `Pedido Closet Nalu #${pedidoId.slice(0, 8)}`,
      externalReference: pedidoId,
    };
    if (forma === 'CARTAO' && parcelas >= 2) {
      dadosCobranca.installmentCount = parcelas;
      dadosCobranca.totalValue = total;
    } else {
      dadosCobranca.value = total;
    }
    if (forma === 'CARTAO') {
      dadosCobranca.creditCard = {
        holderName: cartao.nome,
        number: cartao.numero,
        expiryMonth: cartao.mes,
        expiryYear: cartao.ano,
        ccv: cartao.cvv,
      };
      dadosCobranca.creditCardHolderInfo = {
        name: cartao.nome,
        email,
        cpfCnpj: titular.cpf,
        postalCode: titular.cep,
        addressNumber: titular.numero,
        mobilePhone: titular.telefone,
      };
      if (ipCliente) dadosCobranca.remoteIp = ipCliente;
    }

    let cobranca: any;
    try {
      cobranca = await asaas('/payments', 'POST', dadosCobranca);
    } catch (e) {
      if (forma === 'CARTAO') {
        // Cartao recusado: o Asaas nao cria a cobranca. Marca o pedido como falhou e avisa o cliente.
        const motivo = String((e as Error)?.message ?? '').replace(/^Asaas: /, '');
        console.error('Cartao nao aprovado no pedido', pedidoId, motivo);
        await admin
          .from('pedidos')
          .update({ status: 'falhou', atualizado_em: new Date().toISOString() })
          .eq('id', pedidoId);
        return json({ error: 'cartao_recusado', detalhe: motivo }, 402);
      }
      throw e;
    }
    const aprovado = forma === 'CARTAO' && (cobranca.status === 'CONFIRMED' || cobranca.status === 'RECEIVED');

    // 8. Dados para mostrar no próprio site (falhas aqui não derrubam o pedido)
    const extras: Record<string, unknown> = {};
    if (forma === 'PIX') {
      try {
        const pix = await asaas(`/payments/${cobranca.id}/pixQrCode`);
        extras.pix_qrcode = pix.encodedImage ?? null;
        extras.pix_copia_cola = pix.payload ?? null;
        extras.pix_expira_em = pix.expirationDate
          ? String(pix.expirationDate).replace(' ', 'T') + '-03:00'
          : null;
      } catch (e) {
        console.error('QR Code Pix indisponível:', e);
      }
    } else if (forma === 'BOLETO') {
      extras.boleto_url = cobranca.bankSlipUrl ?? null;
      try {
        const linha = await asaas(`/payments/${cobranca.id}/identificationField`);
        extras.boleto_linha = linha.identificationField ?? null;
      } catch (e) {
        console.error('Linha digitável indisponível:', e);
      }
    }

    await admin
      .from('pedidos')
      .update({
        asaas_payment_id: cobranca.id,
        asaas_invoice_url: cobranca.invoiceUrl,
        ...extras,
        ...(aprovado ? { status: 'pago' } : {}),
        atualizado_em: new Date().toISOString(),
      })
      .eq('id', pedidoId);

    return json({ pedido_id: pedidoId, invoice_url: cobranca.invoiceUrl });
  } catch (e) {
    console.error(e);
    if (pedidoId) {
      await admin
        .from('pedidos')
        .update({ status: 'falhou', atualizado_em: new Date().toISOString() })
        .eq('id', pedidoId);
    }
    return json({ error: 'erro_interno', detalhe: String((e as Error)?.message ?? e) }, 500);
  }
});
