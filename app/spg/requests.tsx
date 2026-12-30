"use client"

import { useEffect, useState, type FormEvent } from "react"

type Action = "submit" | "request-info" | "reply" | "record-referral"
type Case = {
  id: string
  unit: string
  city: string
  products: string
  contact: string
  status: "submitted" | "needs-info" | "responded" | "referred"
  revision: number
  history: { action: Action; date: string; message?: string }[]
}

const statuses: Record<Case["status"], string> = {
  submitted: "Aguardando triagem",
  "needs-info": "Complemento solicitado",
  responded: "Complemento enviado",
  referred: "Encaminhamento registrado",
}
const actions: Record<Action, string> = {
  submit: "Solicitação enviada",
  "request-info": "Equipe pediu um complemento",
  reply: "Produtor respondeu",
  "record-referral": "Equipe registrou o encaminhamento",
}

async function request(path: string, payload?: object) {
  const response = await fetch(path, payload ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  } : { cache: "no-store" })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || "Tente novamente.")
  return result
}

export default function SpgRequests({ admin = false, name = "", city = "" }) {
  const path = admin ? "/api/admin/spg" : "/api/spg"
  const [cases, setCases] = useState<Case[] | null>(null)
  const [cursor, setCursor] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  async function load(next = "", signal?: { cancelled: boolean }) {
    setBusy(true)
    setError("")
    try {
      const result = await request(path + (next ? "?cursor=" + encodeURIComponent(next) : ""))
      if (signal?.cancelled) return
      const items = admin ? result.cases as Case[] : result.case ? [result.case as Case] : []
      setCases(previous => next ? [...(previous ?? []), ...items] : items)
      setCursor(result.cursor ?? "")
    } catch (cause) {
      if (!signal?.cancelled) setError(cause instanceof Error ? cause.message : "Falha de comunicação.")
    } finally {
      if (!signal?.cancelled) setBusy(false)
    }
  }

  useEffect(() => {
    const signal = { cancelled: false }
    void load("", signal)
    return () => { signal.cancelled = true }
  }, [path])

  async function save(event: FormEvent<HTMLFormElement>, item?: Case) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const action = item
      ? admin ? fields.get("action") : "reply"
      : "submit"
    const body = item
      ? { action, message: fields.get("message"), revision: item.revision }
      : { action, unit: fields.get("unit"), city: fields.get("city"), products: fields.get("products"), contact: fields.get("contact") }
    setBusy(true)
    setError("")
    setNotice("")
    try {
      const result = await request(path + (admin && item ? "?id=" + item.id : ""), body)
      setCases(previous => item ? previous?.map(row => row.id === item.id ? result.case : row) ?? [] : [result.case])
      form.reset()
      setNotice("Solicitação atualizada.")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha de comunicação.")
    } finally {
      setBusy(false)
    }
  }

  return <section className="panel" id="solicitacao-spg" aria-labelledby="spg-title">
    <h2 id="spg-title">{admin ? "Triagem de solicitações do SPG" : "Solicitar participação no SPG"}</h2>
    <p>{admin
      ? "Revise as solicitações, peça complementos e registre encaminhamentos já realizados."
      : "Informe sua unidade produtiva. A equipe revisará a solicitação, e você poderá acompanhar o andamento aqui."}</p>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {busy && <p role="status">Aguarde…</p>}
    {(!busy || cases) && <button type="button" disabled={busy} onClick={() => void load()}>Atualizar {admin ? "fila" : "andamento"}</button>}
    {cases?.length === 0 && (admin ? <p>Nenhuma solicitação recebida.</p> : <form onSubmit={event => void save(event)}>
      <label className="field">Nome da unidade produtiva<input name="unit" required maxLength={100} defaultValue={name} /></label>
      <label className="field">Município e estado<input name="city" required maxLength={100} defaultValue={city} /></label>
      <label className="field">Produtos de interesse<textarea name="products" required maxLength={500} /></label>
      <label className="field">E-mail ou telefone para contato<input name="contact" required maxLength={150} /></label>
      <p>Esses dados serão usados pela equipe na triagem e no contato sobre este pedido.</p>
      <button type="submit" className="primary" disabled={busy}>Enviar solicitação</button>
    </form>)}
    {cases?.map(item => <article key={item.id}>
      <h3>{item.unit} · {item.city}</h3>
      <p><strong>{statuses[item.status]}</strong></p>
      <p>Produtos: {item.products}</p>
      <p>Contato: {item.contact}</p>
      <ol>{item.history.map((entry, index) => <li key={index}>
        <strong>{actions[entry.action]}</strong> · {new Date(entry.date).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}
        {entry.message && <p className="spg-message">{entry.message}</p>}
      </li>)}</ol>
      {(admin ? ["submitted", "responded"].includes(item.status) : item.status === "needs-info") &&
        <form onSubmit={event => void save(event, item)}>
          {admin && <label className="field">Ação<select name="action">
            <option value="request-info">Pedir complemento</option>
            <option value="record-referral">Registrar encaminhamento já realizado</option>
          </select></label>}
          <label className="field">{admin ? "Mensagem para o produtor" : "Seu complemento"}
            <textarea name="message" required maxLength={1500} />
          </label>
          <button className="primary" type="submit" disabled={busy}>{admin ? "Registrar ação" : "Enviar complemento"}</button>
        </form>}
    </article>)}
    {cursor && <button type="button" disabled={busy} onClick={() => void load(cursor)}>Carregar mais solicitações</button>}
  </section>
}
