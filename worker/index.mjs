const customerEncoder = new TextEncoder()
const customerCookieName = "__Host-exergia-customer"
const customerSessionAge = 7 * 24 * 60 * 60

function customerHex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")
}

async function customerKey(email, secret, sign) {
  return "email-accounts/" + await sign(secret, "email-key:" + email)
}

async function passwordHash(password, salt, secret, sign) {
  const peppered = await sign(secret, "email-password:" + password)
  const material = await crypto.subtle.importKey("raw", customerEncoder.encode(peppered), "PBKDF2", false, ["deriveBits"])
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: customerEncoder.encode(salt), iterations: 100_000,
  }, material, 256)
  return customerHex(bits)
}

function customerCookie(value, age) {
  return customerCookieName + "=" + value + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" + age
}

async function makeCustomerSession(accountKey, secret, sign) {
  const age = customerSessionAge
  const payload = (Date.now() + age * 1000) + "." + accountKey.split("/")[1]
  return customerCookie(payload + "." + await sign(secret, "email-session:" + payload), age)
}

async function getCustomerSession(request, secret, sign, equal) {
  if (!secret) return null
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-exergia-customer=([^;]+)/)?.[1]
  const match = token?.match(/^((\d{13})\.([a-f0-9]{64}))\.([a-f0-9]{64})$/)
  if (!match || Number(match[2]) <= Date.now()) return null
  const expected = await sign(secret, "email-session:" + match[1])
  return equal(match[4], expected) ? { key: "email-accounts/" + match[3], issued: Number(match[2]) - customerSessionAge * 1000 } : null
}

const encoder = new TextEncoder()
const idPattern = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const orderPattern = new RegExp("^pedido-" + idPattern + "$")
const uploadTypes = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" }

function json(body, status = 200, extra = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } })
}

function error(message, status) {
  return json({ error: message }, status)
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")
}

function equal(a, b) {
  if (a.length !== b.length) return false
  let difference = 0
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}

async function sign(secret, message) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)))
}

function cookie(value, age) {
  return "__Host-exergia-admin=" + value + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" + age
}

async function authorized(request, env) {
  if (!env.ADMIN_SESSION_KEY) return false
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-exergia-admin=([^;]+)/)?.[1]
  const match = token?.match(/^(\d{13}\.[0-9a-f-]{36})\.([0-9a-f]{64})$/)
  if (!match || Number(match[1].split(".")[0]) <= Date.now()) return false
  return equal(match[2], await sign(env.ADMIN_SESSION_KEY, match[1] + ":" + env.ADMIN_PASSWORD_HASH))
}

async function getConfig(bucket) {
  const stored = await bucket.get("config/producer.json")
  if (stored) return stored.json()
  return { producer: "", name: "", city: "", pix: "" }
}

function validFile(type, bytes) {
  const prefix = Array.from(bytes.slice(0, 8))
  if (type === "application/pdf") return [37, 80, 68, 70, 45].every((byte, index) => prefix[index] === byte)
  if (type === "image/png") return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => prefix[index] === byte)
  return type === "image/jpeg" && [255, 216, 255].every((byte, index) => prefix[index] === byte)
}

function parseProfile(data) {
  const name = typeof data?.name === "string" ? data.name.trim() : ""
  const city = typeof data?.city === "string" ? data.city.trim() : ""
  if (!["buyer", "producer"].includes(data?.role) || !name || name.length > 100
    || (data.role === "producer" && (!city || city.length > 100))) return null
  return { role: data.role, name, ...(data.role === "producer" ? { city } : {}) }
}

function mailReady(env) {
  return Boolean(env.RESEND_API_KEY && env.ACCOUNT_EMAIL_FROM)
}

async function sendAccountLink(env, bucket, key, file, account, email, purpose) {
  if (account[purpose]?.sentAt > Date.now() - 60_000) return
  const token = hex(crypto.getRandomValues(new Uint8Array(32)))
  const duration = purpose === "verify" ? 24 * 60 : 30
  account[purpose] = {
    hash: await sign(env.CUSTOMER_SECRET, purpose + ":" + token),
    expires: Date.now() + duration * 60_000,
    sentAt: Date.now(),
  }
  const saved = await bucket.put(key, JSON.stringify(account), { onlyIf: { etagMatches: file.etag } })
  if (!saved) return
  const link = "https://exergia-sol-compra.greenpillbr.chatgpt.site/conta#" + purpose + "=" + key.split("/")[1] + "." + token
  const subject = purpose === "verify" ? "Confirme seu e-mail no Exergia SOL" : "Redefina sua senha no Exergia SOL"
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.ACCOUNT_EMAIL_FROM, to: [email], subject,
        text: subject + "\n\n" + link + "\n\nEste link só pode ser usado uma vez e expira em "
          + (purpose === "verify" ? "24 horas." : "30 minutos.") + " Se você não solicitou a operação, ignore este e-mail.",
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (response.ok) return
  } catch {
    // Keep the original account available if the mail provider is unreachable.
  }
  delete account[purpose]
  await bucket.put(key, JSON.stringify(account), { onlyIf: { etagMatches: saved.etag } })
  throw new Error("Account email delivery unavailable")
}

async function applyAccountLink(data, env, bucket, purpose) {
  const match = typeof data.token === "string" && data.token.match(/^([a-f0-9]{64})\.([a-f0-9]{64})$/)
  const invalid = () => error("O link é inválido, expirou ou já foi usado.", 400)
  if (!match) return invalid()
  const key = "email-accounts/" + match[1]
  const file = await bucket.get(key)
  const account = file && await file.json()
  const ticket = account && account[purpose]
  if (!ticket || ticket.expires <= Date.now()
    || !equal(ticket.hash, await sign(env.CUSTOMER_SECRET, purpose + ":" + match[2]))) return invalid()
  if (purpose === "verify") {
    account.verified = true
  } else {
    if (!validPassword(data.password)) return error("Use uma senha de 12 a 128 caracteres.", 400)
    account.salt = crypto.randomUUID()
    account.hash = await passwordHash(data.password, account.salt, env.CUSTOMER_SECRET, sign)
    account.passwordChangedAt = Date.now()
    account.verified = true
    delete account.verify
  }
  delete account[purpose]
  if (!(await bucket.put(key, JSON.stringify(account), { onlyIf: { etagMatches: file.etag } }))) return invalid()
  return purpose === "verify" ? json({ ok: true }) : json({ ok: true }, 200, { "Set-Cookie": customerCookie("", 0) })
}

function validPassword(value) {
  return typeof value === "string" && value.length >= 12 && value.length <= 128
}

const freightCities = ["rio", "sao-paulo"]
const freightKey = "freight/state.json"

async function getFreight(bucket) {
  const file = await bucket.get(freightKey)
  const state = file ? await file.json() : { minimums: {}, batches: [] }
  return { file, state }
}

async function freightOrders(bucket, state) {
  const used = new Set(state.batches.flatMap(batch => batch.orders.map(order => order.order)))
  const candidates = []
  let cursor
  do {
    const page = await bucket.list({ prefix: "pix/", include: ["customMetadata"], limit: 50, cursor })
    const records = await Promise.all(page.objects.map(async object => {
      const { id, order, destination } = object.customMetadata ?? {}
      if (!id || !order || used.has(order)) return null
      const decision = await bucket.get("decisions/" + id)
      if (!decision || await decision.text() !== "approved") return null
      const assignment = destination || await (await bucket.get("freight-destinations/" + id))?.text()
      return freightCities.includes(assignment) ? { order, destination: assignment, baskets: 1 } : null
    }))
    for (const record of records) {
      if (!record || used.has(record.order)) continue
      used.add(record.order)
      candidates.push(record)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return candidates
}

async function freightRoute(request, bucket) {
  const { file, state } = await getFreight(bucket)
  if (request.method === "GET") {
    const candidates = await freightOrders(bucket, state)
    const routes = Object.fromEntries(freightCities.map(city => [city, {
      minimum: state.minimums[city] ?? null,
      baskets: candidates.filter(order => order.destination === city).length,
    }]))
    return json({ routes, batches: state.batches })
  }
  if (request.method !== "POST") return error("Operação inválida.", 405)
  const data = await request.json()
  if (!freightCities.includes(data?.destination)) return error("Selecione um destino válido.", 400)
  const city = data.destination
  if (data.action === "minimum") {
    if (!Number.isSafeInteger(data.minimum) || data.minimum < 1 || data.minimum > 100_000) {
      return error("Informe um mínimo válido de cestas.", 400)
    }
    state.minimums[city] = data.minimum
  } else if (data.action === "close") {
    const minimum = state.minimums[city]
    if (!minimum) return error("Defina o mínimo de cestas para este destino.", 409)
    const orders = (await freightOrders(bucket, state)).filter(order => order.destination === city)
    if (orders.length < minimum) return error("O volume confirmado ainda está abaixo do mínimo.", 409)
    state.batches.unshift({
      id: "frete-" + crypto.randomUUID(), origin: "Costa do Cacau, BA", destination: city,
      minimum, baskets: orders.length, orders: orders.map(({order, baskets}) => ({order, baskets})),
      closedAt: new Date().toISOString(),
    })
  } else {
    return error("Operação inválida.", 400)
  }
  const onlyIf = file ? { etagMatches: file.etag } : { etagDoesNotMatch: "*" }
  if (!(await bucket.put(freightKey, JSON.stringify(state), { onlyIf }))) {
    return error("O painel foi atualizado em outra sessão. Atualize e tente novamente.", 409)
  }
  return json({ ok: true })
}

const sealId = new RegExp("^([a-f0-9]{32})-(" + idPattern + ")$")
const sealKey = id => "seals/" + id.replace("-", "/")
const publicSeal = ({ owner, peers, ...lot }) => ({
  ...lot, peers: peers.map(({ name, date }) => ({ name, date })),
})

async function signedProfile(request, env, bucket) {
  const session = await getCustomerSession(request, env.CUSTOMER_SECRET, sign, equal)
  if (session) {
    const record = await bucket.get(session.key)
    const account = record && await record.json()
    if (account && account.verified !== false && (!account.passwordChangedAt || session.issued >= account.passwordChangedAt)) {
      return { id: session.key, profile: account.profile }
    }
  }
  const identity = request.headers.get("oai-authenticated-user-id")
  if (!identity) return null
  const id = "accounts/" + hex(await crypto.subtle.digest("SHA-256", encoder.encode(identity)))
  const record = await bucket.get(id)
  const profile = record && await record.json()
  return profile ? { id, profile } : null
}

async function sealProducer(request, env, bucket) {
  const user = await signedProfile(request, env, bucket)
  if (!user) return null
  const producer = user.profile.producer
  return producer || user.profile.role === "producer"
    ? { id: user.id, name: producer?.name ?? user.profile.name }
    : null
}

async function sealRoute(request, env, bucket, url) {
  const parts = url.pathname.split("/")
  const resource = parts[3]
  const action = parts[4]
  if (parts.length > 5 || (action && action !== "confirm")) return error("Rota inválida.", 404)
  if (resource && resource !== "mine" && !sealId.test(resource)) return error("Lote não encontrado.", 404)
  if (resource && resource !== "mine" && !action && request.method === "GET") {
    const stored = await bucket.get(sealKey(resource))
    if (!stored) return error("Lote não encontrado.", 404)
    const { links } = await originLinks(bucket)
    return json({ lot: { ...publicSeal(await stored.json()), catalog: links[resource] ?? null } })
  }
  const producer = await sealProducer(request, env, bucket)
  if (!producer) return error("Entre com uma conta de produtor.", 403)
  if (!env.CUSTOMER_SECRET) return error("Registro de lotes temporariamente indisponível.", 503)
  const namespace = (await sign(env.CUSTOMER_SECRET, "seal-owner:" + producer.id)).slice(0, 32)
  if (resource === "mine" && request.method === "GET") {
    const page = await bucket.list({
      prefix: "seals/" + namespace + "/", include: ["customMetadata"], limit: 30,
      cursor: url.searchParams.get("cursor") || undefined,
    })
    return json({ lots: page.objects.map(item => item.customMetadata), cursor: page.truncated ? page.cursor : "" })
  }
  if (request.method !== "POST") return error("Operação inválida.", 405)
  const data = await request.json()
  if (!resource) {
    const fields = ["product", "producer", "region", "date"]
    if (!fields.every(key => typeof data?.[key] === "string" && data[key].trim() && data[key].length <= 80)) {
      return error("Preencha produto, produtor, região e data.", 400)
    }
    const date = data.date.trim()
    const parsed = new Date(date + "T00:00:00Z")
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) {
      return error("Informe uma data de lote válida.", 400)
    }
    const id = namespace + "-" + crypto.randomUUID()
    const fieldsTrimmed = Object.fromEntries(fields.map(key => [key, data[key].trim()]))
    const lot = { id, ...fieldsTrimmed, owner: producer.id, peers: [] }
    const saved = await bucket.put(sealKey(id), JSON.stringify(lot), {
      onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { id, product: lot.product, date, count: "0" },
    })
    return saved ? json({ lot: publicSeal(lot) }, 201) : error("Tente registrar o lote novamente.", 409)
  }
  if (action !== "confirm" || resource === "mine") return error("Operação inválida.", 405)
  if (data?.visited !== true) return error("Confirme que você visitou o lote.", 400)
  const key = sealKey(resource)
  const stored = await bucket.get(key)
  if (!stored) return error("Lote não encontrado.", 404)
  const lot = await stored.json()
  if (lot.owner === producer.id) return error("O próprio produtor não pode confirmar o lote.", 409)
  if (lot.peers.some(peer => peer.id === producer.id)) return error("Você já confirmou este lote.", 409)
  if (lot.peers.length >= 2) return error("Este lote já tem as duas confirmações.", 409)
  const today = new Intl.DateTimeFormat("sv-SE", {timeZone: "America/Sao_Paulo"}).format(new Date())
  lot.peers.push({ id: producer.id, name: producer.name, date: today })
  const saved = await bucket.put(key, JSON.stringify(lot), {
    onlyIf: { etagMatches: stored.etag },
    customMetadata: { id: lot.id, product: lot.product, date: lot.date, count: String(lot.peers.length) },
  })
  return saved ? json({ lot: publicSeal(lot) }) : error("O lote mudou. Atualize a página e tente novamente.", 409)
}

const basketPrefix = "basket-orders/"
const basketId = new RegExp("^" + idPattern + "$")
const adminBasketId = new RegExp("^[a-f0-9]{64}/" + idPattern + "$")

async function listBaskets(bucket, prefix, url, privateView) {
  const page = await bucket.list({ prefix, limit: 12, cursor: url.searchParams.get("cursor") || undefined })
  const rows = await Promise.all(page.objects.map(async item => {
    const file = await bucket.get(item.key)
    if (!file) return null
    const { delivery, contact, customer, ...order } = await file.json()
    return privateView ? { ...order, delivery, contact, customer, key: item.key.slice(basketPrefix.length) } : order
  }))
  const orders = rows.filter(Boolean).sort((a, b) => b.created.localeCompare(a.created))
  return json({ orders, cursor: page.truncated ? page.cursor : "" })
}

function orderDetails(data) {
  const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max + 1) : ""
  const delivery = {
    city: data?.delivery?.city,
    cep: text(data?.delivery?.cep, 9).replace("-", ""),
    street: text(data?.delivery?.street, 120), number: text(data?.delivery?.number, 24),
    neighborhood: text(data?.delivery?.neighborhood, 80), extra: text(data?.delivery?.extra, 100),
  }
  if (!freightCities.includes(delivery.city) || !/^\d{8}$/.test(delivery.cep)
    || !delivery.street || delivery.street.length > 120 || !delivery.number || delivery.number.length > 24
    || !delivery.neighborhood || delivery.neighborhood.length > 80 || delivery.extra.length > 100) return null
  const channel = data?.contact?.channel
  const value = text(data?.contact?.value, 254)
  if (channel === "email" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254) {
    return { delivery, contact: { channel, value } }
  }
  if (channel === "whatsapp" && /^[+\d ()-]{10,25}$/.test(value)) {
    const digits = value.replace(/\D/g, "")
    if (/^(?:55)?\d{10,11}$/.test(digits)) return { delivery, contact: { channel, value } }
  }
  return null
}

async function basketRoute(request, env, bucket, url) {
  const user = await signedProfile(request, env, bucket)
  if (user?.profile.role !== "buyer") return error("Entre com uma conta de comprador para enviar a cesta.", 403)
  const owner = hex(await crypto.subtle.digest("SHA-256", encoder.encode(user.id)))
  const prefix = basketPrefix + owner + "/"
  if (request.method === "GET") return listBaskets(bucket, prefix, url, false)
  if (request.method !== "POST") return error("Operação inválida.", 405)
  if (Number(request.headers.get("content-length")) > 8192) return error("O pedido é grande demais.", 413)
  const data = await request.json()
  if (!basketId.test(data?.id ?? "") || !Array.isArray(data.items) || !data.items.length || data.items.length > offers.length) {
    return error("Adicione produtos à sua cesta.", 400)
  }
  const details = orderDetails(data)
  if (!details) return error("Confira o endereço e informe um contato válido.", 400)
  const items = []
  const seen = new Set()
  for (const entry of data.items) {
    const offer = offers.find(item => item.id === entry?.id)
    if (!offer || seen.has(offer.id) || !Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > offer.limit) {
      return error("Confira os produtos e suas quantidades.", 400)
    }
    seen.add(offer.id)
    items.push({ ...offer, quantity: entry.quantity })
  }
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const grams = items.reduce((sum, item) => sum + item.grams * item.quantity, 0)
  const key = prefix + data.id
  const order = { id: data.id, status: "requested", created: new Date().toISOString(), city: details.delivery.city, items, subtotal, grams }
  const stored = await bucket.put(key, JSON.stringify({ ...order, ...details, customer: user.profile.name }),
    { onlyIf: { etagDoesNotMatch: "*" } })
  if (stored) return json({ order }, 201)
  const previous = await (await bucket.get(key))?.json()
  if (!previous) return error("Não foi possível confirmar o envio. Tente novamente.", 409)
  const { delivery, contact, customer, ...existing } = previous
  return json({ order: existing })
}

async function adminBasketRoute(request, bucket, url) {
  const suffix = url.pathname.slice("/api/admin/baskets".length)
  if (!suffix && request.method === "GET") return listBaskets(bucket, basketPrefix, url, true)
  if (request.method !== "POST" || !adminBasketId.test(suffix.slice(1))) return error("Operação inválida.", 405)
  const key = basketPrefix + suffix.slice(1)
  const file = await bucket.get(key)
  if (!file) return error("Cesta não encontrada.", 404)
  const data = await request.json()
  if (data?.status !== "contacted") return error("Situação inválida.", 400)
  const order = await file.json()
  if (order.status === "contacted") return json({ ok: true })
  order.status = "contacted"
  const saved = await bucket.put(key, JSON.stringify(order), { onlyIf: { etagMatches: file.etag } })
  return saved ? json({ ok: true }) : error("A cesta foi atualizada em outra sessão. Tente novamente.", 409)
}

const originLinksKey = "config/origin-links.json"

async function originLinks(bucket) {
  const file = await bucket.get(originLinksKey)
  return { file, links: file ? await file.json() : {} }
}

async function originRoute(request, bucket, url, admin) {
  const { file, links } = await originLinks(bucket)
  if (request.method === "GET") {
    const producerId = url.searchParams.get("producer")
    if (producerId && !producers.some(producer => producer.id === producerId)) return error("Produtor não encontrado.", 404)
    const matches = Object.entries(links).filter(([, link]) => !producerId || link.producerId === producerId)
    const items = (await Promise.all(matches.map(async ([id, link]) => {
      const stored = await bucket.get(sealKey(id))
      if (!stored) return null
      const lot = await stored.json()
      return { ...link, id, product: lot.product, producer: lot.producer, region: lot.region, date: lot.date, confirmations: lot.peers.length }
    }))).filter(Boolean)
    return json({ links: items })
  }
  if (!admin || request.method !== "POST") return error("Operação inválida.", 405)
  const data = await request.json()
  if (typeof data?.id !== "string" || !sealId.test(data.id)) return error("Informe um link ou código de lote válido.", 400)
  if (data.remove === true) {
    delete links[data.id]
  } else {
    if (!producers.some(producer => producer.id === data.producerId)) return error("Selecione um produtor do catálogo.", 400)
    if (typeof data.offerId !== "string" || (data.offerId && !offers.some(offer => offer.id === data.offerId && offer.producerId === data.producerId))) {
      return error("Selecione uma oferta do produtor escolhido.", 400)
    }
    const stored = await bucket.get(sealKey(data.id))
    if (!stored) return error("Lote não encontrado. Use um selo registrado neste site.", 404)
    if (!Object.hasOwn(links, data.id) && Object.keys(links).length >= 80) return error("Limite de vínculos atingido.", 409)
    links[data.id] = { producerId: data.producerId, offerId: data.offerId }
  }
  const saved = await bucket.put(originLinksKey, JSON.stringify(links), {
    onlyIf: file ? { etagMatches: file.etag } : { etagDoesNotMatch: "*" },
  })
  return saved ? json({ ok: true }) : error("Os vínculos mudaram em outra sessão. Atualize e tente novamente.", 409)
}

const spgPrefix = "spg/requests/"

async function spgRoute(request, env, bucket, url, admin) {
  const method = request.method
  const id = url.searchParams.get("id")
  if (admin && method === "GET") {
    const page = await bucket.list({
      prefix: spgPrefix, limit: 20, cursor: url.searchParams.get("cursor") || undefined,
    })
    const cases = await Promise.all(page.objects.map(async item => (await bucket.get(item.key))?.json()))
    return json({ cases: cases.filter(Boolean), cursor: page.truncated ? page.cursor : "" })
  }

  let caseId = id
  if (!admin) {
    const producer = await sealProducer(request, env, bucket)
    if (!producer) return error("Ative seu perfil de produtor para acessar a solicitação.", 403)
    caseId = hex(await crypto.subtle.digest("SHA-256", encoder.encode("spg:" + producer.id)))
  }
  if (!/^[a-f0-9]{64}$/.test(caseId ?? "")) return error("Solicitação inválida.", 400)

  const key = spgPrefix + caseId
  const file = await bucket.get(key)
  const current = file ? await file.json() : null
  if (method === "GET") return json({ case: current })
  if (method !== "POST") return error("Operação inválida.", 405)

  const raw = await request.text()
  if (raw.length > 8_192) return error("Solicitação muito longa.", 413)
  const data = JSON.parse(raw)
  const date = new Date().toISOString()
  let next

  if (!admin && data?.action === "submit") {
    if (current) return error("Já existe uma solicitação para esta conta.", 409)
    const unit = typeof data.unit === "string" ? data.unit.trim() : ""
    const city = typeof data.city === "string" ? data.city.trim() : ""
    const products = typeof data.products === "string" ? data.products.trim() : ""
    const contact = typeof data.contact === "string" ? data.contact.trim() : ""
    if (!unit || unit.length > 100 || !city || city.length > 100 || !products || products.length > 500 || !contact || contact.length > 150) {
      return error("Preencha unidade, município, produtos e contato.", 400)
    }
    next = {
      id: caseId, unit, city, products, contact, status: "submitted", revision: 1,
      history: [{ action: "submit", date }],
    }
  } else {
    if (!current) return error("Solicitação não encontrada.", 404)
    if (data?.revision !== current.revision) return error("A solicitação mudou. Atualize a tela e tente novamente.", 409)
    const allowed = admin
      ? ["submitted", "responded"].includes(current.status) && ["request-info", "record-referral"].includes(data.action)
      : current.status === "needs-info" && data.action === "reply"
    if (!allowed) return error("Esta ação não está disponível na etapa atual.", 409)
    const message = typeof data.message === "string" ? data.message.trim() : ""
    if (!message || message.length > 1500) return error("Escreva uma mensagem de até 1.500 caracteres.", 400)
    if (current.history.length >= 100) return error("O histórico chegou ao limite. Contate a equipe.", 409)
    const statuses = { "request-info": "needs-info", reply: "responded", "record-referral": "referred" }
    next = {
      ...current, status: statuses[data.action], revision: current.revision + 1,
      history: [...current.history, { action: data.action, date, message }],
    }
  }

  const onlyIf = file ? { etagMatches: file.etag } : { etagDoesNotMatch: "*" }
  const saved = await bucket.put(key, JSON.stringify(next), { onlyIf })
  return saved ? json({ case: next }, current ? 200 : 201)
    : error("A solicitação mudou. Atualize a tela e tente novamente.", 409)
}

async function route(request, env, url) {
  const { pathname } = url
  const method = request.method
  if (method !== "GET" && request.headers.get("sec-fetch-site") === "cross-site") return error("Origem inválida.", 403)
  if (method !== "GET" && request.headers.get("origin") && request.headers.get("origin") !== url.origin) {
    return error("Origem inválida.", 403)
  }

  if (pathname === "/api/admin/session") {
    if (method === "GET") return json({ signedIn: await authorized(request, env) })
    if (method === "DELETE") return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) })
    if (method !== "POST") return error("Operação inválida.", 405)
    if (!env.ADMIN_PASSWORD_HASH || !env.ADMIN_SESSION_KEY || !env.ADMIN_LOGIN) return error("Acesso administrativo pendente de configuração.", 503)
    const data = await request.json()
    if (typeof data?.login !== "string" || typeof data?.password !== "string" || data.password.length > 200) return error("Login ou senha inválidos.", 401)
    const verifier = await sign(env.ADMIN_SESSION_KEY, data.password)
    if (!(equal(verifier, env.ADMIN_PASSWORD_HASH) && data.login === env.ADMIN_LOGIN)) {
      return error("Login ou senha inválidos.", 401)
    }
    const hours = 4
    const payload = (Date.now() + hours * 3600_000) + "." + crypto.randomUUID()
    const mac = await sign(env.ADMIN_SESSION_KEY, payload + ":" + env.ADMIN_PASSWORD_HASH)
    return json({ signedIn: true }, 200, { "Set-Cookie": cookie(payload + "." + mac, hours * 3600) })
  }

  if (pathname.startsWith("/api/admin/") && !(await authorized(request, env))) return error("Entre como administrador.", 401)
  const bucket = env.BUCKET
  if (!bucket) return error("Armazenamento privado indisponível.", 503)
  if (pathname === "/api/spg") return spgRoute(request, env, bucket, url, false)
  if (pathname === "/api/admin/spg") return spgRoute(request, env, bucket, url, true)
  if (pathname === "/api/origin") return originRoute(request, bucket, url, false)
  if (pathname === "/api/admin/origin") return originRoute(request, bucket, url, true)
  if (pathname === "/api/admin/origin/lots" && method === "GET") {
    const page = await bucket.list({ prefix: "seals/", limit: 12, cursor: url.searchParams.get("cursor") || undefined })
    const { links } = await originLinks(bucket)
    const lots = (await Promise.all(page.objects.map(async item => {
      const file = await bucket.get(item.key)
      if (!file) return null
      const lot = publicSeal(await file.json())
      return { ...lot, catalog: links[lot.id] ?? null }
    }))).filter(Boolean)
    return json({ lots, cursor: page.truncated ? page.cursor : "" })
  }
  if (pathname === "/api/baskets") return basketRoute(request, env, bucket, url)
  if (pathname === "/api/admin/baskets" || pathname.startsWith("/api/admin/baskets/")) return adminBasketRoute(request, bucket, url)

  if (pathname === "/api/seals" || pathname.startsWith("/api/seals/")) return sealRoute(request, env, bucket, url)

  if (pathname === "/api/customer/session") {
    if (method === "DELETE") return json({ ok: true }, 200, { "Set-Cookie": customerCookie("", 0) })
    if (method !== "POST") return error("Operação inválida.", 405)
    const secret = env.CUSTOMER_SECRET
    if (!secret) return error("Cadastro por e-mail temporariamente indisponível.", 503)
    const data = await request.json()
    if (data?.action === "verify" || data?.action === "reset") {
      return applyAccountLink(data, env, bucket, data.action)
    }
    const email = typeof data?.email === "string" ? data.email.trim().toLowerCase() : ""
    const password = data?.password
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error("Informe um e-mail válido.", 400)
    const key = await customerKey(email, secret, sign)
    if (data.action === "forgot") {
      if (!mailReady(env)) return error("O envio de e-mail ainda não está disponível.", 503)
      const accountFile = await bucket.get(key)
      if (accountFile) {
        await sendAccountLink(env, bucket, key, accountFile, await accountFile.json(), email, "reset").catch(() => {})
      }
      return json({ ok: true })
    }
    if (!validPassword(password)) return error("Use uma senha de 12 a 128 caracteres.", 400)
    if (data.action === "register") {
      const profile = parseProfile(data)
      if (!profile) return error("Confira o tipo de cadastro, o nome e a cidade do produtor.", 400)
      const salt = crypto.randomUUID()
      const hash = await passwordHash(password, salt, secret, sign)
      const account = { profile, salt, hash, ...(mailReady(env) ? { verified: false } : {}) }
      const saved = await bucket.put(key, JSON.stringify(account), { onlyIf: { etagDoesNotMatch: "*" } })
      if (!saved) return error("Não foi possível criar a conta. Se já tiver cadastro, use Entrar.", 409)
      if (account.verified === false) {
        try {
          await sendAccountLink(env, bucket, key, saved, account, email, "verify")
          return json({ verificationRequired: true }, 201)
        } catch {
          return error("Conta criada, mas o e-mail não foi enviado. Use Entrar para tentar novamente.", 502)
        }
      }
      return json({ profile }, 201, { "Set-Cookie": await makeCustomerSession(key, secret, sign) })
    }
    if (data.action !== "login") return error("Operação inválida.", 400)
    const file = await bucket.get(key)
    const account = file ? await file.json() : null
    const hash = await passwordHash(password, account?.salt ?? "no-account-salt", secret, sign)
    if (!account || !equal(hash, account.hash)) return error("E-mail ou senha inválidos.", 401)
    if (account.verified !== true && mailReady(env)) {
      try {
        await sendAccountLink(env, bucket, key, file, account, email, "verify")
        return json({ verificationRequired: true })
      } catch {
        return error("Não foi possível enviar a confirmação. Tente novamente mais tarde.", 502)
      }
    }
    if (account.verified === false) return error("Confirme seu e-mail para entrar.", 403)
    return json({ profile: account.profile }, 200, { "Set-Cookie": await makeCustomerSession(key, secret, sign) })
  }

  if (pathname === "/api/profile/producer") {
    if (method !== "POST") return error("Operação inválida.", 405)
    const user = await signedProfile(request, env, bucket)
    if (!user) return error("Entre na sua conta antes de ativar o perfil.", 401)
    const data = await request.json()
    const name = typeof data?.name === "string" ? data.name.trim() : ""
    const city = typeof data?.city === "string" ? data.city.trim() : ""
    if (!name || name.length > 80 || !city || city.length > 100 || data.accepted !== true) {
      return error("Confira o nome, município e aceite dos termos.", 400)
    }
    const file = await bucket.get(user.id)
    if (!file) return error("Conta não encontrada.", 404)
    const account = await file.json()
    const emailAccount = user.id.startsWith("email-accounts/")
    const profile = emailAccount ? account.profile : account
    if (profile.role === "producer" || profile.producer) return json({ profile })
    const next = { ...profile, producer: { name, city, activatedAt: new Date().toISOString(), termsVersion: "pilot-1" } }
    const stored = await bucket.put(user.id, JSON.stringify(emailAccount ? { ...account, profile: next } : next), { onlyIf: { etagMatches: file.etag } })
    return stored ? json({ profile: next }) : error("A conta mudou em outra sessão. Atualize e tente novamente.", 409)
  }

  if (pathname === "/api/profile") {
    const customer = await getCustomerSession(request, env.CUSTOMER_SECRET, sign, equal)
    if (method === "GET" && customer) {
      const accountFile = await bucket.get(customer.key)
      const account = accountFile && await accountFile.json()
      if (account && (!account.passwordChangedAt || customer.issued >= account.passwordChangedAt)) {
        return json({ profile: account.profile, provider: "email" })
      }
    }
    const identity = request.headers.get("oai-authenticated-user-id")
    if (!identity) return error("Entre com ChatGPT para acessar seu cadastro.", 401)
    const key = "accounts/" + hex(await crypto.subtle.digest("SHA-256", encoder.encode(identity)))
    const stored = await bucket.get(key)
    if (method === "GET") return json({ profile: stored ? await stored.json() : null, provider: "chatgpt" })
    if (method !== "POST") return error("Operação inválida.", 405)
    if (stored) return error("Esta conta já tem um cadastro.", 409)
    const data = await request.json()
    const profile = parseProfile(data)
    if (!profile) return error("Confira o tipo de cadastro, o nome e a cidade do produtor.", 400)
    const saved = await bucket.put(key, JSON.stringify(profile), { onlyIf: { etagDoesNotMatch: "*" } })
    if (!saved) return error("Esta conta já tem um cadastro.", 409)
    return json({ profile }, 201)
  }

  if (pathname === "/api/admin/freight") return freightRoute(request, bucket)

  const planId = pathname.match(new RegExp("^/api/admin/freight/plans/(frete-" + idPattern + ")$"))?.[1]
  if (planId) {
    const { state } = await getFreight(bucket)
    if (!state.batches.some(batch => batch.id === planId)) return error("Lote não encontrado.", 404)
    const key = "freight/plans/" + planId
    const stored = await bucket.get(key)
    if (method === "GET") return json({ plan: stored ? await stored.json() : null, revision: stored?.etag ?? "" })
    if (method !== "POST") return error("Operação inválida.", 405)
    const { plan, revision } = await request.json()
    const numbers = ["kg", "packed", "volume", "cubic", "products", "freight", "operation", "advance", "contribution", "handling", "losses", "days"]
    const strings = { dispatch: 160, receipt: 160, notes: 2000 }
    if (!numbers.every(field => typeof plan?.[field] === "number" && Number.isFinite(plan[field]) && plan[field] >= 0 && plan[field] <= 10_000_000)
      || !Object.entries(strings).every(([field, limit]) => typeof plan?.[field] === "string" && plan[field].length <= limit)
      || !["network", "bus", "parcel", "ltl", "cold"].includes(plan.mode)
      || !["ambient", "sensitive", "frozen"].includes(plan.cargo)
      || plan.contribution > 100 || plan.advance > plan.operation || (plan.packed > 0 && plan.packed < plan.kg)) {
      return error("Confira pesos, custos e condições da expedição.", 400)
    }
    if (typeof revision !== "string" || revision !== (stored?.etag ?? "")) {
      return error("A ficha mudou em outra sessão. Recarregue a ficha antes de salvar.", 409)
    }
    const fields = [...numbers, ...Object.keys(strings), "mode", "cargo"]
    const record = Object.fromEntries(fields.map(field => [field, plan[field]]))
    const onlyIf = stored ? { etagMatches: revision } : { etagDoesNotMatch: "*" }
    const updated = await bucket.put(key, JSON.stringify(record), { onlyIf })
    if (!updated) return error("A ficha mudou em outra sessão. Recarregue a ficha antes de salvar.", 409)
    return json({ revision: updated.etag })
  }

  const legacyDestination = pathname.match(new RegExp("^/api/admin/freight/destination/(" + idPattern + ")$"))?.[1]
  if (legacyDestination && method === "POST") {
    const file = await bucket.head("pix/" + legacyDestination)
    if (!file) return error("Pedido não encontrado.", 404)
    if (file.customMetadata?.destination) return error("O pedido já tem um destino.", 409)
    const decision = await bucket.get("decisions/" + legacyDestination)
    if (!decision || await decision.text() !== "approved") return error("Aprove o comprovante primeiro.", 409)
    const data = await request.json()
    if (!freightCities.includes(data?.destination)) return error("Selecione um destino válido.", 400)
    const result = await bucket.put("freight-destinations/" + legacyDestination, data.destination, { onlyIf: { etagDoesNotMatch: "*" } })
    if (!result) return error("O pedido já tem um destino.", 409)
    return json({ destination: data.destination })
  }

  if (pathname === "/api/config" && method === "GET") return json(await getConfig(bucket))

  if (pathname === "/api/admin/config" && method === "POST") {
    const data = await request.json()
    const fields = ["producer", "name", "city", "pix"]
    if (!fields.every(field => typeof data?.[field] === "string" && data[field].length <= 120)) return error("Verifique os dados do produtor.", 400)
    const settings = Object.fromEntries(fields.map(field => [field, data[field].trim()]))
    if (settings.producer && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(settings.producer)) return error("Informe um endereço público Solana válido.", 400)
    await bucket.put("config/producer.json", JSON.stringify(settings))
    return json(settings)
  }

  if (pathname === "/api/pix" && method === "POST") {
    if (Number(request.headers.get("content-length")) > 5_100_000) return error("Arquivo inválido. Limite de 5 MB.", 413)
    const form = await request.formData()
    const file = form.get("file")
    const order = form.get("order")
    const adults = Number(form.get("adults"))
    const destination = form.get("destination")
    if (!freightCities.includes(destination)) return error("Escolha Rio de Janeiro ou São Paulo como destino.", 400)
    if (typeof order !== "string" || !orderPattern.test(order) || !Number.isInteger(adults) || adults < 1 || adults > 10) return error("Informe um pedido válido.", 400)
    if (!(file instanceof File) || !file.size || file.size > 5_000_000 || !Object.hasOwn(uploadTypes, file.type)) {
      return error("Arquivo inválido. Use PDF, PNG ou JPEG de até 5 MB.", 400)
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!validFile(file.type, bytes)) return error("Arquivo inválido. O conteúdo não corresponde ao formato informado.", 400)
    const id = crypto.randomUUID()
    await bucket.put("pix/" + id, bytes, {
      customMetadata: { id, order, destination, adults: String(adults), created: new Date().toISOString() },
      httpMetadata: { contentType: file.type },
    })
    return json({ id, status: "pending" }, 201)
  }

  const statusId = pathname.match(new RegExp("^/api/pix/(" + idPattern + ")$"))?.[1]
  if (statusId && method === "GET") {
    const proof = await bucket.head("pix/" + statusId)
    if (!proof) return error("Comprovante não encontrado.", 404)
    const decision = await bucket.get("decisions/" + statusId)
    const status = decision ? await decision.text() : "pending"
    let freight = null
    if (status === "approved" && proof.customMetadata?.order) {
      const { state } = await getFreight(bucket)
      const batch = state.batches.find(item => item.orders.some(order => order.order === proof.customMetadata.order))
      if (batch) freight = { destination: batch.destination, closedAt: batch.closedAt }
    }
    return json({ status, freight })
  }

  if (pathname === "/api/admin/reviews" && method === "GET") {
    const cursor = url.searchParams.get("cursor") || undefined
    const page = await bucket.list({ prefix: "pix/", include: ["customMetadata"], limit: 30, cursor })
    const reviews = await Promise.all(page.objects.map(async object => {
      const metadata = object.customMetadata
      const decision = await bucket.get("decisions/" + metadata.id)
      const status = decision ? await decision.text() : "pending"
      const destination = metadata.destination || (status === "approved" ? await (await bucket.get("freight-destinations/" + metadata.id))?.text() : null)
      return { ...metadata, status, destination }
    }))
    return json({ reviews, cursor: page.truncated ? page.cursor : "" })
  }

  const reviewId = pathname.match(new RegExp("^/api/admin/reviews/(" + idPattern + ")$"))?.[1]
  if (reviewId && method === "GET") {
    const file = await bucket.get("pix/" + reviewId)
    if (!file) return error("Comprovante não encontrado.", 404)
    const extension = uploadTypes[file.httpMetadata?.contentType] || "bin"
    return new Response(file.body, { headers: {
      "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": 'attachment; filename="comprovante-' + reviewId + "." + extension + '"',
    } })
  }
  if (reviewId && method === "POST") {
    const data = await request.json()
    if (!["approved", "rejected"].includes(data?.status)) return error("Escolha aprovar ou rejeitar.", 400)
    if (!(await bucket.head("pix/" + reviewId))) return error("Comprovante não encontrado.", 404)
    const result = await bucket.put("decisions/" + reviewId, data.status, { onlyIf: { etagDoesNotMatch: "*" } })
    if (!result) return error("O comprovante já foi revisado.", 409)
    return json({ status: data.status })
  }
  return error("Página não encontrada.", 404)
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname.startsWith("/api/")) {
      try { return await route(request, env, url) }
      catch (exception) {
        if (exception instanceof SyntaxError || exception instanceof TypeError) return error("Não foi possível processar a solicitação.", 400)
        return error("Serviço temporariamente indisponível.", 503)
      }
    }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 })
    const path = url.pathname === "/" ? "/index.html" : url.pathname.replace(/\/$/, "")
    const asset = Object.hasOwn(assets, path) ? assets[path] : assets[path + ".html"]
    if (!asset) return new Response("Página não encontrada", { status: 404 })
    const [type, contents] = asset
    return new Response(request.method === "HEAD" ? null : Uint8Array.from(atob(contents), char => char.charCodeAt(0)), {
      headers: { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": path.startsWith("/_next/static/") ? "public,max-age=31536000,immutable" : "no-store" },
    })
  },
}
