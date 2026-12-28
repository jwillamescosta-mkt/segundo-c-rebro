import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://app.test";
const code = readFileSync("public/sw.js", "utf8");
const abs = (x: string | { url: string }) =>
  new URL(typeof x === "string" ? x : x.url, ORIGIN).href;

function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  return {
    stores,
    open: async (name: string) => {
      const m = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, m);
      return {
        match: async (k: string) => m.get(abs(k))?.clone(),
        put: async (k: string, r: Response) => void m.set(abs(k), r),
        keys: async () => [...m.keys()].map((url) => ({ url })),
        delete: async (k: { url: string }) => m.delete(abs(k)),
      };
    },
  };
}

const res = (body: string, type: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": type } });

function worker() {
  const site = {
    assets: ["/assets/a-1.js"],
    html: '<script src="/assets/a-1.js"></script><link href="/assets/css-1.css">',
    broken: new Set<string>(),
    offline: false,
    asked: [] as string[],
  };
  const fetch = async (x: string | { url: string }) => {
    const path = new URL(abs(x)).pathname;
    site.asked.push(path);
    if (site.offline) throw new TypeError("sem rede");
    if (site.broken.has(path)) return res("erro", "text/plain", 500);
    if (path === "/offline-assets.json")
      return res(JSON.stringify(site.assets), "application/json");
    if (path === "/inicio") return res(site.html, "text/html");
    return res(path, "text/javascript");
  };
  const listeners: Record<string, (e: unknown) => void> = {};
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
  };
  const caches = fakeCaches();
  new Function("self", "caches", "fetch", code)(self, caches, fetch);

  return {
    site,
    update: async () => {
      let done: Promise<unknown> = Promise.resolve();
      listeners["message"]!({ data: "atualizar", waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    },
    /** Resposta do service worker, ou null quando o pedido segue direto para a rede. */
    get: async (path: string, mode = "navigate", method = "GET") => {
      let out: Promise<Response> | null = null;
      listeners["fetch"]!({
        request: { url: new URL(path, ORIGIN).href, mode, method, clone: () => ({}) },
        respondWith: (p: Promise<Response>) => (out = p),
      });
      return out as Promise<Response> | null;
    },
    saved: () =>
      [...(caches.stores.get("sc-arquivos-v1")?.keys() ?? [])]
        .map((u) => new URL(u).pathname)
        .filter((p) => p.startsWith("/assets/"))
        .sort(),
    everything: () =>
      [...caches.stores.values()].flatMap((m) => [...m.keys()].map((u) => new URL(u).pathname)),
  };
}

describe("service worker", () => {
  it("não toca em API, compartilhadas, entrada, banco, funções do servidor nem envios", async () => {
    const w = worker();
    await w.update();
    w.site.offline = true;
    for (const path of ["/api/capturar", "/s/abc", "/entrar", "/reset-password", "/?code=1"])
      expect(await w.get(path), path).toBeNull();
    expect(await w.get("/_serverFn/x", "cors")).toBeNull();
    expect(await w.get("https://db.supabase.co/rest/v1/notes", "cors")).toBeNull();
    expect(await w.get("/inicio", "navigate", "POST")).toBeNull();
    expect(w.everything().filter((p) => /api|\/s\/|entrar|serverFn|rest/.test(p))).toEqual([]);
  });

  it("sem rede: /inicio vem da casca e as outras páginas vão para lá", async () => {
    const w = worker();
    await w.update();
    w.site.offline = true;
    expect(await (await w.get("/inicio"))!.text()).toBe(w.site.html);
    const other = (await w.get("/nota/123"))!;
    expect(other.status).toBe(302);
    expect(other.headers.get("location")).toBe(`${ORIGIN}/inicio`);
    expect(await (await w.get("/assets/a-1.js", "cors"))!.text()).toBe("/assets/a-1.js");
  });

  it("sem casca, a falha de rede aparece como é", async () => {
    const w = worker();
    w.site.offline = true;
    await expect(w.get("/inicio")).rejects.toThrow("sem rede");
  });

  it("falha no meio da atualização mantém a casca anterior", async () => {
    const w = worker();
    await w.update();
    const before = w.site.html;
    w.site.assets = ["/assets/a-2.js", "/assets/b-2.js"];
    w.site.html = '<script src="/assets/a-2.js"></script>';
    w.site.broken.add("/assets/b-2.js");
    await w.update();
    w.site.offline = true;
    expect(await (await w.get("/inicio"))!.text()).toBe(before);
    expect(w.saved()).toContain("/assets/a-1.js");
  });

  it("depois de duas versões os arquivos antigos saem", async () => {
    const w = worker();
    const publish = async (v: number) => {
      w.site.assets = [`/assets/a-${v}.js`];
      w.site.html = `<script src="/assets/a-${v}.js"></script>`;
      await w.update();
    };
    await publish(1);
    await publish(2);
    await publish(2); // abrir de novo sem publicação não esquece a versão anterior
    expect(w.saved()).toEqual(["/assets/a-1.js", "/assets/a-2.js"]);
    await publish(3);
    expect(w.saved()).toEqual(["/assets/a-2.js", "/assets/a-3.js"]);
  });

  it("conhece todas as páginas do app", () => {
    for (const file of readdirSync("src/routes/_app")) {
      const page = file.replace(/\.tsx$/, "");
      expect(code).toContain(page.startsWith("nota.$") ? '"/nota/"' : `"/${page}"`);
    }
  });
});
