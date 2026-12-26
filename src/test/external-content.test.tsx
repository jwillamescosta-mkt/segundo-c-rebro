import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainMarkdown } from "@/components/brain/Markdown";
import { MAX_PAGE_BYTES, assertPublicUrl, fetchPublicText } from "@/lib/public-fetch";

afterEach(() => vi.unstubAllGlobals());

describe("endereços permitidos", () => {
  it.each([
    "http://localhost/",
    "http://localhost./",
    "http://servidor/",
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://10.1.2.3/",
    "http://100.64.0.1/",
    "http://169.254.169.254/latest",
    "http://172.20.0.1/",
    "http://192.168.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://banco.internal/",
    "ftp://exemplo.com/",
    "https://usuario:senha@exemplo.com/",
  ])("recusa %s", (u) => expect(() => assertPublicUrl(u)).toThrow());

  it.each(["https://exemplo.com/a", "http://8.8.8.8/", "https://172.217.0.1/"])("aceita %s", (u) =>
    expect(assertPublicUrl(u).href).toBe(u),
  );
});

describe("leitura de página", () => {
  const html = { "content-type": "text/html" };
  const to = (location: string) => new Response(null, { status: 302, headers: { location } });

  it("não segue redirecionamento para endereço interno", async () => {
    const f = vi.fn().mockResolvedValueOnce(to("http://169.254.169.254/"));
    vi.stubGlobal("fetch", f);
    await expect(fetchPublicText("https://exemplo.com")).rejects.toThrow("não permitido");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("segue redirecionamento público e relativo, e devolve o endereço final", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(to("https://www.exemplo.com/"))
      .mockResolvedValueOnce(to("/artigo"))
      .mockResolvedValueOnce(new Response("<p>olá</p>", { headers: html }));
    vi.stubGlobal("fetch", f);
    const r = await fetchPublicText("https://exemplo.com");
    expect(r.url.href).toBe("https://www.exemplo.com/artigo");
    expect(r.text).toBe("<p>olá</p>");
  });

  it("para em redirecionamento sem fim", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => to("https://exemplo.com/")),
    );
    await expect(fetchPublicText("https://exemplo.com")).rejects.toThrow("vezes demais");
  });

  it("corta páginas gigantes sem baixar tudo", async () => {
    let sent = 0;
    const body = new ReadableStream({
      pull(c) {
        sent++;
        c.enqueue(new Uint8Array(500_000).fill(97));
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { headers: html })));
    const r = await fetchPublicText("https://exemplo.com");
    expect(r.text).toHaveLength(MAX_PAGE_BYTES);
    expect(sent).toBeLessThan(10);
  });
});

describe("imagens externas", () => {
  it("só carregam depois do toque", () => {
    render(<PlainMarkdown content="![gráfico](https://site.exemplo/x.png?d=segredo)" />);
    expect(document.querySelector("img")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Mostrar imagem “gráfico” de site.exemplo/ }),
    );
    expect(document.querySelector("img")?.getAttribute("src")).toContain("site.exemplo");
  });
});
