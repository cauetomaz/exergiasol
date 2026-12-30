const cnpo = "https://dados.agricultura.gov.br/dataset/cadastro-nacional-de-produtores-organicos"

export default function Certificacao() {
  return <main className="journey-page">
    <p><a href="/produtores">Quem produz</a></p>
    <h1>Certificação participativa</h1>
    <p className="journey-lead">O Exergia SOL quer aproximar produtores, consumidores e técnicos de um Sistema Participativo de Garantia (SPG), em parceria com um OPAC.</p>
    <section className="panel" aria-labelledby="consulta">
      <h2 id="consulta">Consultar a certificação de um produtor</h2>
      <p>Procure pelo nome cadastrado no Cadastro Nacional de Produtores Orgânicos e confira se a atividade ou o produto está abrangido pela certificação. Em caso de dúvida sobre o escopo, consulte o certificado com o produtor ou o organismo responsável.</p>
      <p><a href={cnpo}>Consultar o cadastro oficial do MAPA</a></p>
      <p>O <a href="/selo">selo entre pares</a> do Exergia SOL registra confirmações de origem de lotes. A certificação orgânica pelo SPG é emitida por um Organismo Participativo de Avaliação da Conformidade (OPAC) credenciado pelo MAPA.</p>
    </section>
    <section className="panel" aria-labelledby="participar-spg">
      <h2 id="participar-spg">Participar de um SPG</h2>
      <p>Produtores podem procurar um SPG da região e consultar o OPAC sobre ingresso, visitas, registros e avaliação. Consumidores e técnicos interessados podem consultar o grupo sobre as formas de participação.</p>
      <p><a href="/participar#solicitacao-spg">Enviar ou acompanhar uma solicitação</a></p>
      <p>O canal oficial do OPAC parceiro do Exergia SOL está a definir.</p>
      <p><a href="https://ciorganicos.com.br/organicos/certificacao-de-organicos/certificacao-participativa/">Entender a certificação participativa no Centro de Inteligência em Orgânicos</a></p>
    </section>
  </main>
}
