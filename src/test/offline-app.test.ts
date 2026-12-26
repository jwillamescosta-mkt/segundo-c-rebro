import { afterEach, describe, expect, it, vi } from "vitest";
import { canEnter } from "@/lib/offline-app";

const session = async () => ({ data: { session: {} }, error: null });
const none = async () => ({ data: { session: null }, error: null });
const retryable = async () => ({
  data: { session: null },
  error: { name: "AuthRetryableFetchError" },
});
const saved = () => "u";
const nothing = () => null;
const on = () => true;
const off = () => false;

afterEach(() => vi.useRealTimers());

describe("quem pode entrar", () => {
  it("com sessão entra; sem sessão vai para a entrada", async () => {
    expect(await canEnter(session, saved, on)).toBe(true);
    expect(await canEnter(none, saved, on)).toBe(false);
    expect(await canEnter(none, nothing, on)).toBe(false);
  });

  it("sem internet entra com a sessão guardada, sem esperar", async () => {
    const get = vi.fn(none);
    expect(await canEnter(get, saved, off)).toBe(true);
    expect(get).not.toHaveBeenCalled();
    expect(await canEnter(none, nothing, off)).toBe(false);
  });

  it("falha de rede ao renovar o acesso não expulsa", async () => {
    expect(await canEnter(retryable, saved, on)).toBe(true);
    expect(await canEnter(retryable, nothing, on)).toBe(false);
  });

  it("sem resposta em 4 s entra", async () => {
    vi.useFakeTimers();
    const result = canEnter(() => new Promise(() => {}), saved, on);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await result).toBe(true);
  });

  it("sessão que o Supabase apagou é um não de verdade", async () => {
    let id: string | null = "u";
    const revoked = async () => {
      id = null;
      return { data: { session: null }, error: { name: "AuthApiError" } };
    };
    expect(await canEnter(revoked, () => id, on)).toBe(false);
  });
});
