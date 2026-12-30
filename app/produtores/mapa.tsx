"use client"

import { useState } from "react"
import producers from "../../config/produtores.json"

export default function MapaProdutores() {
  const locations = producers.filter(producer => producer.location)
  const [selectedId, setSelectedId] = useState(locations[0]?.id)
  const producer = locations.find(item => item.id === selectedId)
  if (!producer) return null

  const { latitude, longitude } = producer.location
  const query = new URLSearchParams({
    bbox: [longitude - 0.27, latitude - 0.17, longitude + 0.27, latitude + 0.17].join(","),
    layer: "mapnik",
    marker: [latitude, longitude].join(","),
  })

  return <section className="panel producer-map" id="mapa" aria-labelledby="mapa-titulo">
    <h2 id="mapa-titulo">Mapa dos produtores</h2>
    <p>Os marcadores indicam a sede do município informado no catálogo.</p>
    <label className="field" htmlFor="mapa-produtor">Escolha um produtor</label>
    <select id="mapa-produtor" value={selectedId} onChange={event => setSelectedId(event.target.value)}>
      {locations.map(item => <option key={item.id} value={item.id}>{item.name} · {item.origin}</option>)}
    </select>
    <iframe title={`Mapa de ${producer.origin}`} loading="lazy"
      src={`https://www.openstreetmap.org/export/embed.html?${query}`} />
    <p><a href={`/produtores/${producer.id}`}>Conhecer {producer.name}</a>{" · "}
      <a href={`https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=12/${latitude}/${longitude}`}>Abrir no OpenStreetMap</a></p>
  </section>
}
