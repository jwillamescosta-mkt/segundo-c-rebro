import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, withSecurityHeaders } from "@/lib/security-headers";

const DB = "https://banco.supabase.co";

describe("proteções do navegador", () => {
  it("só fala com o próprio app e com o banco dele", () => {
    const connect = contentSecurityPolicy(DB)
      .split("; ")
      .find((d) => d.startsWith("connect-src"));
    expect(connect).toBe(`connect-src 'self' data: blob: ${DB} wss://banco.supabase.co`);
  });
  it("não carrega nada do Google", () => {
    expect(contentSecurityPolicy(DB)).not.toMatch(/google|gstatic/);
  });
  it("protege páginas e mantém corpo e status", async () => {
    const r = withSecurityHeaders(
      new Response("<p>oi</p>", { status: 404, headers: { "content-type": "text/html" } }),
      DB,
    );
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("<p>oi</p>");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(r.headers.get("permissions-policy")).toContain("microphone=(self)");
  });
  it("não mexe nas respostas da API", () => {
    const r = new Response("{}", { headers: { "content-type": "application/json" } });
    expect(withSecurityHeaders(r, DB)).toBe(r);
  });
  it("continua válida sem o endereço do banco", () => {
    expect(contentSecurityPolicy(undefined)).toContain("connect-src 'self' data: blob:;");
  });
});
