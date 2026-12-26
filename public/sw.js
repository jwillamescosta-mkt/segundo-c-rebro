/*
 * Abre o app sem internet. Guarda só a "casca": a página /inicio (sem dados de ninguém) e os arquivos
 * de /assets. Nunca guarda outras páginas, respostas da API, do banco ou funções do servidor.
 */
const CASCA = "sc-casca-v1";
const ARQUIVOS = "sc-arquivos-v1";
const ESPERA_MS = 4000;
const FIXOS = [
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/manifest.webmanifest",
];
const PAGINAS = [
  "/",
  "/inicio",
  "/agenda",
  "/atalhos",
  "/compartilhadas",
  "/entrevista",
  "/estudar",
  "/grafo",
  "/indices",
  "/metas",
  "/notas",
  "/perguntar",
  "/revisar",
  "/tarefas",
];
// Nomes de arquivo mudam a cada versão, então a resposta guardada vale para qualquer cabeçalho.
const IGUAL = { ignoreVary: true };

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** Só vale a resposta 200 que é mesmo o arquivo (e não uma página de erro em HTML). */
const serve = (r) =>
  r.status === 200 && !(r.headers.get("content-type") || "").includes("text/html");

async function lerCasca() {
  const guardada = await (await caches.open(CASCA)).match("/inicio");
  return guardada ? guardada.json() : null;
}

async function atualizar() {
  const resLista = await fetch("/offline-assets.json", { cache: "no-store" });
  if (resLista.status !== 200) throw new Error("sem a lista de arquivos");
  const lista = await resLista.json();
  const pagina = await fetch("/inicio", { cache: "no-store" });
  const tipo = pagina.headers.get("content-type") || "";
  if (pagina.status !== 200 || pagina.redirected || !tipo.includes("text/html"))
    throw new Error("página inicial não veio inteira");
  const html = await pagina.text();
  const atual = [...new Set([...lista, ...(html.match(/\/assets\/[\w.~-]+/g) || [])])]
    .filter((a) => typeof a === "string" && a.startsWith("/assets/"))
    .sort();

  const arquivos = await caches.open(ARQUIVOS);
  await Promise.all(
    atual.map(async (caminho) => {
      if (await arquivos.match(caminho, IGUAL)) return;
      const r = await fetch(caminho);
      if (!serve(r)) throw new Error("falhou: " + caminho);
      await arquivos.put(caminho, r);
    }),
  );
  // Ícones: se faltar algum, o app abre do mesmo jeito.
  await Promise.all(
    FIXOS.map(async (caminho) => {
      try {
        const r = await fetch(caminho);
        if (serve(r)) await arquivos.put(caminho, r);
      } catch {
        /* fica o que já havia */
      }
    }),
  );

  // Tudo baixado: agora, num passo só, a casca nova entra no lugar da antiga.
  const antes = await lerCasca();
  const mesma = antes && antes.atual.join() === atual.join();
  const anterior = antes ? (mesma ? antes.anterior : antes.atual) : [];
  const headers = [...pagina.headers].filter(
    ([k]) => !["content-encoding", "content-length"].includes(k),
  );
  await (
    await caches.open(CASCA)
  ).put("/inicio", new Response(JSON.stringify({ html, headers, atual, anterior })));

  // Fica a versão atual e a anterior (uma aba antiga ainda aberta continua funcionando).
  const manter = new Set([...atual, ...anterior, ...FIXOS]);
  for (const pedido of await arquivos.keys())
    if (!manter.has(new URL(pedido.url).pathname)) await arquivos.delete(pedido);
}

let fila = Promise.resolve();
self.addEventListener("message", (event) => {
  if (event.data !== "atualizar") return;
  // Falhou (sem internet, publicação pela metade): a casca anterior continua valendo.
  fila = fila.then(atualizar).catch(() => {});
  event.waitUntil(fila);
});

async function arquivo(request) {
  const arquivos = await caches.open(ARQUIVOS);
  const guardado = await arquivos.match(request, IGUAL);
  if (guardado) return guardado;
  const r = await fetch(request);
  if (serve(r)) await arquivos.put(request, r.clone()).catch(() => {});
  return r;
}

async function fixo(request) {
  const arquivos = await caches.open(ARQUIVOS);
  try {
    const r = await fetch(request);
    if (serve(r)) await arquivos.put(request, r.clone()).catch(() => {});
    return r;
  } catch (e) {
    const guardado = await arquivos.match(request, IGUAL);
    if (guardado) return guardado;
    throw e;
  }
}

async function navegar(request, caminho) {
  const rede = fetch(request);
  rede.catch(() => {});
  const casca = await lerCasca().catch(() => null);
  if (!casca) return rede;
  let relogio;
  try {
    // A raiz não tem limite de tempo: pode ser um link de nova senha, que não pode ser desviado.
    if (caminho === "/") return await rede;
    const demora = new Promise((_, falha) => {
      relogio = setTimeout(() => falha(new Error("demorou")), ESPERA_MS);
    });
    return await Promise.race([rede, demora]);
  } catch {
    if (caminho === "/inicio") return new Response(casca.html, { headers: casca.headers });
    return Response.redirect(new URL("/inicio", self.location.origin).href, 302);
  } finally {
    clearTimeout(relogio);
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/assets/")) return event.respondWith(arquivo(request));
  if (FIXOS.includes(url.pathname)) return event.respondWith(fixo(request));
  if (request.mode !== "navigate") return;
  const caminho = url.pathname.replace(/(.)\/+$/, "$1");
  // Só as páginas do app. Entrada, nova senha, notas compartilhadas e API vão sempre direto à rede.
  if (!PAGINAS.includes(caminho) && !caminho.startsWith("/nota/")) return;
  if (caminho === "/" && url.search) return;
  event.respondWith(navegar(request, caminho));
});
