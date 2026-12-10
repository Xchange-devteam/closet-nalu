import { corFundo } from '../lib/cores'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'

function redimensionar(file, maxLargura) {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const escala = maxLargura / img.width
      const largura = img.width > maxLargura ? maxLargura : img.width
      const altura = img.width > maxLargura ? img.height * escala : img.height
      const canvas = document.createElement('canvas')
      canvas.width = largura
      canvas.height = altura
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, largura, altura)
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.85)
    }
    img.src = URL.createObjectURL(file)
  })
}

export default function AdminProdutos() {
  const [pecas, setPecas] = useState([])
  const [subcategorias, setSubcategorias] = useState([])
  const [carregando, setCarregando] = useState(true)

  const [nome, setNome] = useState('')
  const [subId, setSubId] = useState('')
  const [precoBase, setPrecoBase] = useState('')
  const [desconto, setDesconto] = useState('0')
  const [parcelas, setParcelas] = useState('1')
  const [tamanhos, setTamanhos] = useState('P, M, G')
  const [cores, setCores] = useState([])
  const [novaCor, setNovaCor] = useState('')
  const [estoque, setEstoque] = useState({})
  const [estoqueOriginal, setEstoqueOriginal] = useState({})
  const [descricao, setDescricao] = useState('')
  const [fotos, setFotos] = useState([])

  const navigate = useNavigate()

  useEffect(() => { carregarTudo() }, [])

  async function carregarTudo() {
    const { data: user } = await supabase.auth.getUser()
    if (!user.user) { navigate('/admin/login'); return }

    const { data: prods } = await supabase
      .from('produtos')
      .select('id, nome, subcategoria_id, parcelas, tamanhos, descricao, produto_variantes(tamanho, cor, estoque), preco_base, percentual_desconto, preco_promocional, produto_fotos(url, ordem)')
      .order('criado_em', { ascending: false })
    setPecas(prods || [])

    const { data: subs } = await supabase
      .from('subcategorias')
      .select('id, nome, categorias(nome)')
      .order('ordem')
    setSubcategorias(subs || [])

    setCarregando(false)
  }

  async function escolherFoto(e) {
    const arquivos = Array.from(e.target.files)
    if (!arquivos.length) return
    const novas = []
    for (const file of arquivos) {
      const full = await redimensionar(file, 1080)
      const mini = await redimensionar(file, 400)
      novas.push({ full, mini, previa: URL.createObjectURL(mini) })
    }
    setFotos((prev) => [...prev, ...novas])
    e.target.value = ''
  }

  function removerFoto(idx) {
    setFotos((prev) => prev.filter((_, i) => i !== idx))
  }

  const [salvando, setSalvando] = useState(false)
  const [editandoId, setEditandoId] = useState(null)

  function arrTamanhos() {
    return tamanhos.split(',').map(t => t.trim()).filter(Boolean)
  }

  // Ordem em que os tamanhos aparecem no admin e na loja
  const ORDEM_TAMANHOS = ['PP', 'P', 'P/M', 'M', 'G', 'G/GG', 'GG', 'U', '36', '38', '40', '42', '44']
  const posTamanho = (t) => { const i = ORDEM_TAMANHOS.indexOf(t); return i === -1 ? 999 : i }

  function toggleTamanho(t) {
    const arr = arrTamanhos()
    if (arr.includes(t)) {
      setTamanhos(arr.filter(x => x !== t).join(', '))
    } else {
      setTamanhos([...arr, t].sort((a, b) => posTamanho(a) - posTamanho(b)).join(', '))
    }
  }

  const CORES_PADRAO = ['Preto', 'Branco', 'Off White', 'Bege', 'Nude', 'Marrom', 'Rosa', 'Vermelho', 'Vinho', 'Azul', 'Azul Marinho', 'Verde', 'Verde Militar', 'Verde Bandeira', 'Amarelo', 'Estampado']

  function toggleCor(c) {
    setCores(cores.includes(c) ? cores.filter(x => x !== c) : [...cores, c])
  }

  function adicionarCor() {
    const c = novaCor.trim()
    if (c && !cores.includes(c)) setCores([...cores, c])
    setNovaCor('')
  }

  function mudarEstoque(t, c, v) {
    setEstoque({ ...estoque, [t + '|' + c]: v.replace(/\D/g, '') })
  }

  // Busca o estoque atual no banco ao abrir a peca
  async function carregarVariantes(id) {
    const { data } = await supabase.from('produto_variantes').select('tamanho, cor, estoque').eq('produto_id', id)
    const coresP = []
    const est = {}
    for (const v of data || []) {
      if (!coresP.includes(v.cor)) coresP.push(v.cor)
      est[v.tamanho + '|' + v.cor] = String(v.estoque)
    }
    setCores(coresP); setEstoque(est); setEstoqueOriginal(est)
  }

  // Venda no balcao: desconta 1 direto no banco
  async function venderNaLoja(t, c) {
    if (!editandoId) return
    if (!window.confirm('Vendi na loja: ' + nome + ' ' + t + ' ' + c + '?\nO estoque desta combinação diminui 1.')) return
    const { data, error } = await supabase.rpc('vender_na_loja', { p_produto: editandoId, p_tamanho: t, p_cor: c })
    if (error) { alert('Erro ao dar baixa: ' + error.message); return }
    const k = t + '|' + c
    setEstoque((e) => ({ ...e, [k]: String(data) }))
    setEstoqueOriginal((o) => ({ ...o, [k]: String(data) }))
  }

  async function salvar() {
    if (!nome || !precoBase || !subId) {
      alert('Preencha nome, categoria e preço base.')
      return
    }
    if (!fotos.length && !editandoId) {
      alert('Escolha pelo menos uma foto da peça.')
      return
    }
    const temFotoNova = fotos.length > 0
    setSalvando(true)

    const baseUrl = 'https://nsrgacuqcrygqdwersbk.supabase.co/storage/v1/object/public/produtos/'
    const urlsFull = []
    if (temFotoNova) {
      for (let k = 0; k < fotos.length; k++) {
        const slug = Date.now() + '-' + k
        const nFull = `prod-${slug}-full.jpg`
        const nMini = `prod-${slug}-mini.jpg`
        const u1 = await supabase.storage.from('produtos').upload(nFull, fotos[k].full, { contentType: 'image/jpeg' })
        const u2 = await supabase.storage.from('produtos').upload(nMini, fotos[k].mini, { contentType: 'image/jpeg' })
        if (u1.error || u2.error) {
          alert('Erro ao subir foto: ' + (u1.error?.message || u2.error?.message))
          setSalvando(false)
          return
        }
        urlsFull.push(baseUrl + nFull)
      }
    }

    const dados = {
      nome,
      subcategoria_id: subId,
      preco_base: parseFloat(precoBase.replace(',', '.')),
      percentual_desconto: parseInt(desconto) || 0,
      parcelas: parseInt(parcelas) || 1,
      tamanhos: tamanhos.split(',').map(t => t.trim()).filter(Boolean),
      descricao,
    }

    let prodId = editandoId
    if (editandoId) {
      const { error } = await supabase.from('produtos').update(dados).eq('id', editandoId)
      if (error) { alert('Erro ao atualizar: ' + error.message); setSalvando(false); return }
    } else {
      const { data: prod, error } = await supabase.from('produtos').insert({ ...dados, ativo: true, destaque: true }).select('id').single()
      if (error) { alert('Erro ao salvar a peça: ' + error.message); setSalvando(false); return }
      prodId = prod.id
    }

    if (temFotoNova) {
      if (editandoId) await supabase.from('produto_fotos').delete().eq('produto_id', prodId)
      const registros = urlsFull.map((u, idx) => ({ produto_id: prodId, url: u, ordem: idx }))
      await supabase.from('produto_fotos').insert(registros)
    }

    // Variantes: estoque por tamanho x cor (refeitas a cada salvamento)
    // Le o estoque atual do banco (pode ter havido venda desde que a peca foi aberta)
    const atuais = new Map()
    if (editandoId) {
      const { data: vAtuais } = await supabase.from('produto_variantes').select('tamanho, cor, estoque').eq('produto_id', prodId)
      for (const v of vAtuais || []) atuais.set(v.tamanho + '|' + v.cor, Number(v.estoque))
    }
    const { error: delVarErr } = await supabase.from('produto_variantes').delete().eq('produto_id', prodId)
    if (delVarErr) { alert('Erro ao salvar estoque: ' + delVarErr.message); setSalvando(false); return }
    const tams = arrTamanhos()
    if (cores.length > 0 && tams.length > 0) {
      const variantes = []
      for (const c of cores) {
        for (const t of tams) {
          const k = t + '|' + c
          const digitado = Math.max(0, parseInt(estoque[k]) || 0)
          let final = digitado
          if (editandoId && atuais.has(k) && estoqueOriginal[k] !== undefined) {
            final = Math.max(0, atuais.get(k) + (digitado - (parseInt(estoqueOriginal[k]) || 0)))
          }
          variantes.push({ produto_id: prodId, tamanho: t, cor: c, estoque: final })
        }
      }
      const { error: varErr } = await supabase.from('produto_variantes').insert(variantes)
      if (varErr) { alert('Erro ao salvar estoque: ' + varErr.message); setSalvando(false); return }
    }

    setNome(''); setSubId(''); setPrecoBase(''); setDesconto('0'); setParcelas('1'); setTamanhos('P, M, G'); setDescricao(''); setCores([]); setEstoque({}); setEstoqueOriginal({}); setNovaCor('')
    setFotos([])
    setEditandoId(null)
    setSalvando(false)
    carregarTudo()
    alert('Peça salva com sucesso!')
  }

  function editar(p) {
    setEditandoId(p.id)
    setNome(p.nome)
    setSubId(p.subcategoria_id || '')
    setPrecoBase(String(p.preco_base).replace('.', ','))
    setDesconto(String(p.percentual_desconto))
    setParcelas(String(p.parcelas || 1))
    setTamanhos((p.tamanhos || []).join(', '))
    const coresP = []
    const est = {}
    for (const v of (p.produto_variantes || [])) {
      if (!coresP.includes(v.cor)) coresP.push(v.cor)
      est[v.tamanho + '|' + v.cor] = String(v.estoque)
    }
    setCores(coresP); setEstoque(est); setEstoqueOriginal(est); setNovaCor('')
    carregarVariantes(p.id)
    setDescricao(p.descricao || '')
    setFotos([])
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function cancelarEdicao() {
    setEditandoId(null)
    setNome(''); setSubId(''); setPrecoBase(''); setDesconto('0'); setParcelas('1'); setTamanhos('P, M, G'); setDescricao(''); setCores([]); setEstoque({}); setEstoqueOriginal({}); setNovaCor('')
    setFotos([])
  }

  async function excluir(id, nomePeca) {
    if (!confirm(`Excluir a peça "${nomePeca}"? Esta ação não pode ser desfeita.`)) return
    const { error } = await supabase.from('produtos').delete().eq('id', id)
    if (error) {
      alert('Erro ao excluir: ' + error.message)
      return
    }
    carregarTudo()
  }

  const brl = (v) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const base = parseFloat(precoBase.replace(',', '.')) || 0
  const pct = parseInt(desconto) || 0
  const precoFinal = base * (1 - pct / 100)

  return (
    <div style={{ minHeight: '100vh', background: '#fff', fontFamily: 'Arial, sans-serif' }}>
      <div style={{ background: '#AA1B2F', color: '#fff', padding: '16px 18px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <span onClick={() => navigate('/admin')} style={{ cursor: 'pointer', fontSize: 20 }}>←</span>
        <span style={{ fontFamily: 'Georgia, serif', fontSize: 18, letterSpacing: 1 }}>Gerenciar produtos</span>
      </div>

      <div style={{ maxWidth: 640, margin: '0 auto' }}>

        <div style={{ padding: 18, borderBottom: '8px solid #f4f4f2' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: '#AA1B2F' }}>{editandoId ? '✏️ Editar peça' : '+ Nova peça'}</span>
            {editandoId && <span onClick={cancelarEdicao} style={{ fontSize: 12, color: '#999', cursor: 'pointer' }}>cancelar</span>}
          </div>

          <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
              {fotos.map((f, idx) => (
                <div key={idx} style={{ position: 'relative', width: 60, height: 60 }}>
                  <img src={f.previa} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 6 }} />
                  <span onClick={() => removerFoto(idx)} style={{ position: 'absolute', top: -6, right: -6, background: '#c0392b', color: '#fff', borderRadius: '50%', width: 18, height: 18, fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>×</span>
                </div>
              ))}
              <label style={{ width: 60, height: 60, border: '1px dashed #ccc', borderRadius: 8, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#aaa', gap: 2, cursor: 'pointer' }}>
                <span style={{ fontSize: 20 }}>＋</span>
                <span style={{ fontSize: 9 }}>foto</span>
                <input type="file" accept="image/*" multiple onChange={escolherFoto} style={{ display: 'none' }} />
              </label>
            </div>
            <div style={{ flex: 1 }}>
              <input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Nome da peça" style={{ width: '100%', height: 36, border: '0.5px solid #ddd', borderRadius: 6, padding: '0 10px', fontSize: 13, marginBottom: 8, boxSizing: 'border-box' }} />
              <select value={subId} onChange={(e) => setSubId(e.target.value)} style={{ width: '100%', height: 36, border: '0.5px solid #ddd', borderRadius: 6, padding: '0 8px', fontSize: 13, color: '#666', boxSizing: 'border-box' }}>
                <option value="">Escolha a categoria...</option>
                {subcategorias.map((s) => (
                  <option key={s.id} value={s.id}>{s.nome}</option>
                ))}
              </select>
            </div>
          </div>

          <textarea value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Descrição da peça (opcional)" rows={3} style={{ width: '100%', border: '0.5px solid #ddd', borderRadius: 6, padding: '8px 10px', fontSize: 13, marginBottom: 12, boxSizing: 'border-box', fontFamily: 'Arial, sans-serif', resize: 'vertical' }} />

          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: 11, color: '#888' }}>Preço base (R$)</label>
              <input value={precoBase} onChange={(e) => setPrecoBase(e.target.value)} placeholder="0,00" style={{ width: '100%', height: 36, border: '0.5px solid #ddd', borderRadius: 6, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }} />
            </div>
            <div style={{ width: 90 }}>
              <label style={{ fontSize: 11, color: '#888' }}>Desconto %</label>
              <input value={desconto} onChange={(e) => setDesconto(e.target.value)} style={{ width: '100%', height: 36, border: '0.5px solid #ddd', borderRadius: 6, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }} />
            </div>
            <div style={{ width: 70 }}>
              <label style={{ fontSize: 11, color: '#888' }}>Parcelas</label>
              <input value={parcelas} onChange={(e) => setParcelas(e.target.value)} style={{ width: '100%', height: 36, border: '0.5px solid #ddd', borderRadius: 6, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }} />
            </div>
          </div>

          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11, color: '#888' }}>Tamanhos (toque para selecionar)</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {ORDEM_TAMANHOS.map((t) => {
                const ativo = arrTamanhos().includes(t)
                return (
                  <button key={t} type="button" onClick={() => toggleTamanho(t)} style={{ fontSize: 12, minWidth: 38, padding: '6px 10px', border: '0.5px solid ' + (ativo ? '#AA1B2F' : '#ccc'), borderRadius: 8, background: ativo ? '#AA1B2F' : '#fff', color: ativo ? '#fff' : '#666', cursor: 'pointer', fontWeight: ativo ? 600 : 400 }}>{t}</button>
                )
              })}
            </div>
          </div>

          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11, color: '#888' }}>Cores (toque para selecionar)</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {[...CORES_PADRAO, ...cores.filter(c => !CORES_PADRAO.includes(c))].map((c) => {
                const ativo = cores.includes(c)
                return (
                  <button key={c} type="button" onClick={() => toggleCor(c)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '6px 10px', border: '0.5px solid ' + (ativo ? '#AA1B2F' : '#ccc'), borderRadius: 8, background: ativo ? '#AA1B2F' : '#fff', color: ativo ? '#fff' : '#666', cursor: 'pointer', fontWeight: ativo ? 600 : 400 }}><span style={{ width: 14, height: 14, borderRadius: '50%', border: '1px solid rgba(0,0,0,0.2)', background: corFundo(c), flexShrink: 0 }} />{c}</button>
                )
              })}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <input value={novaCor} onChange={(e) => setNovaCor(e.target.value)} placeholder="Outra cor" style={{ flex: 1, height: 32, border: '0.5px solid #ddd', borderRadius: 6, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }} />
              <button type="button" onClick={adicionarCor} style={{ height: 32, padding: '0 12px', border: '0.5px solid #AA1B2F', borderRadius: 6, background: '#fff', color: '#AA1B2F', fontSize: 12, cursor: 'pointer' }}>Adicionar</button>
            </div>
          </div>

          {cores.length > 0 && arrTamanhos().length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 11, color: '#888' }}>Estoque por tamanho e cor</label>
              {editandoId && <div style={{ fontSize: 11, color: '#AA1B2F', marginTop: 2 }}>Vendeu no balcão? Toque em −1 na combinação vendida.</div>}
              {cores.map((c) => (
                <div key={c} style={{ marginTop: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#333', marginBottom: 4 }}><span style={{ width: 12, height: 12, borderRadius: '50%', border: '1px solid rgba(0,0,0,0.2)', background: corFundo(c) }} />{c}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {arrTamanhos().map((t) => (
                      <label key={t} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: '#888' }}>
                        {t}
                        <input inputMode="numeric" value={estoque[t + '|' + c] ?? ''} onChange={(e) => mudarEstoque(t, c, e.target.value)} placeholder="0" style={{ width: 44, height: 30, border: '0.5px solid #ddd', borderRadius: 6, textAlign: 'center', fontSize: 13 }} />
                        {editandoId && estoqueOriginal[t + '|' + c] !== undefined && Number(estoque[t + '|' + c]) > 0 && (
                          <button type="button" onClick={() => venderNaLoja(t, c)} title="Vendi na loja" style={{ height: 30, padding: '0 7px', border: '0.5px solid #AA1B2F', borderRadius: 6, background: '#fff', color: '#AA1B2F', fontSize: 12, cursor: 'pointer' }}>−1</button>
                        )}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ background: '#f9f3f0', borderRadius: 8, padding: '10px 12px', marginBottom: 12, fontSize: 12, color: '#AA1B2F' }}>
            Preço final calculado: <b>R$ {brl(precoFinal)}</b>{pct > 0 && <> &nbsp;·&nbsp; selo <b>-{pct}%</b></>}
            {fotos.length > 0 && <div style={{ marginTop: 6, color: '#3B7A5A' }}>✓ {fotos.length} foto(s) pronta(s)</div>}
          </div>

          <button onClick={salvar} disabled={salvando} style={{ width: '100%', height: 40, background: '#AA1B2F', color: '#fff', border: 'none', borderRadius: 8, fontSize: 14, cursor: 'pointer', opacity: salvando ? 0.6 : 1 }}>{salvando ? 'Salvando...' : 'Salvar peça'}</button>
        </div>

        <div style={{ padding: 18 }}>
          <div style={{ fontSize: 13, fontWeight: 500, color: '#333', marginBottom: 12 }}>Peças cadastradas ({pecas.length})</div>

          {carregando && <p style={{ color: '#999' }}>Carregando...</p>}

          {!carregando && pecas.map((p) => {
            const foto = p.produto_fotos?.sort((a, b) => a.ordem - b.ordem)[0]?.url
            return (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '0.5px solid #eee' }}>
                <div style={{ width: 44, height: 44, borderRadius: 6, background: '#eee', flexShrink: 0, overflow: 'hidden' }}>
                  {foto && <img src={foto} alt={p.nome} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13 }}>{p.nome}</div>
                  <div style={{ fontSize: 11, color: '#999' }}>
                    {p.percentual_desconto > 0 ? <><span style={{ textDecoration: 'line-through' }}>{brl(p.preco_base)}</span> → R$ {brl(p.preco_promocional)} · -{p.percentual_desconto}%</> : <>R$ {brl(p.preco_promocional)}</>}
                  </div>
                </div>
                <span onClick={() => editar(p)} style={{ cursor: 'pointer', fontSize: 17, padding: '0 4px' }} title="Editar">✏️</span>
                <span onClick={() => excluir(p.id, p.nome)} style={{ cursor: 'pointer', color: '#c0392b', fontSize: 18, padding: '0 4px' }} title="Excluir">🗑</span>
              </div>
            )
          })}
        </div>

      </div>
    </div>
  )
}
