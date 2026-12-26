/** Leitura de páginas da web a pedido do usuário, sem alcançar endereços internos. */

const MAX_REDIRECTS = 5;
export const MAX_PAGE_BYTES = 2_000_000;

/** Aceita só http(s) de um domínio público. `URL` já normaliza IPs disfarçados (ex.: 2130706433 vira 127.0.0.1). */
export function assertPublicUrl(raw: string | URL) {
  const u = new URL(raw);
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error("URL inválida.");
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  const [a, b] = ipv4 ? [Number(ipv4[1]), Number(ipv4[2])] : [-1, -1];
  const privateIp =
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
  // Sem ponto: nome de rede interna (inclui localhost). Com colchete: IPv6 direto, que nenhum site comum usa.
  if (privateIp || !h.includes(".") || h.startsWith("[") || /\.(local|localhost|internal)$/.test(h))
    throw new Error("Endereço não permitido.");
  return u;
}

/** Lê até `max` bytes e larga o resto, para uma página gigante não esgotar a memória. */
async function readCapped(res: Response, max: number) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let out = "";
  let left = max;
  while (left > 0) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    out += decoder.decode(value.subarray(0, left), { stream: true });
    left -= value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return out;
}

/** Baixa o texto de uma página, conferindo cada redirecionamento antes de segui-lo. */
export async function fetchPublicText(raw: string) {
  let url = assertPublicUrl(raw);
  const signal = AbortSignal.timeout(15000);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url.toString(), {
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; SegundoCerebro/1.0)",
        accept: "text/html,*/*",
      },
      redirect: "manual",
      signal,
    });
    const next = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get("location");
    if (next) {
      await res.body?.cancel().catch(() => {});
      url = assertPublicUrl(new URL(next, url));
      continue;
    }
    if (!res.ok) throw new Error(`O site respondeu com erro ${res.status}.`);
    const type = res.headers.get("content-type") ?? "";
    if (type && !/text|html|xml|json/i.test(type))
      throw new Error("O endereço não é uma página de texto.");
    return { url, text: await readCapped(res, MAX_PAGE_BYTES) };
  }
  throw new Error("O site redireciona vezes demais.");
}
