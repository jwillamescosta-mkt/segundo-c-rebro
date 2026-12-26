import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftSync, type Draft } from "@/hooks/use-draft-sync";
import { clearBackupsOnSignOut, readBackup, writeBackup } from "@/lib/draft-backup";

vi.mock("sonner", () => ({
  toast: Object.assign(
    vi.fn(() => "aviso"),
    { dismiss: vi.fn(), error: vi.fn() },
  ),
}));

/** Salvamento que só termina quando o teste manda (simula a rede lenta). */
function slowSave() {
  const calls: { draft: Draft; resolve: () => void }[] = [];
  const save = vi.fn((draft: Draft) => new Promise<void>((resolve) => calls.push({ draft, resolve })));
  return { save, calls };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("rascunho da nota (digitação rápida)", () => {
  it("digitar enquanto salva NÃO volta para a versão antiga quando o servidor ecoa o que foi salvo", async () => {
    const { save, calls } = slowSave();
    const { result, rerender } = renderHook(({ server }) => useDraftSync(server, save), { initialProps: { server: { title: "T", content: "" } } });

    act(() => result.current.edit({ content: "Olá" }));
    await act(async () => vi.advanceTimersByTime(900)); // começa a salvar "Olá"
    expect(calls[0]!.draft.content).toBe("Olá");

    act(() => result.current.edit({ content: "Olá mun" })); // continua digitando
    await act(async () => calls[0]!.resolve()); // salvamento de "Olá" termina
    rerender({ server: { title: "T", content: "Olá" } }); // eco do servidor/cache com a versão antiga
    expect(result.current.draft.content).toBe("Olá mun");

    await act(async () => vi.advanceTimersByTime(900)); // salva a versão mais nova
    expect(calls[1]!.draft.content).toBe("Olá mun");
  });

  it("espera parar de digitar: várias letras seguidas geram um único salvamento", async () => {
    const { save, calls } = slowSave();
    const { result } = renderHook(() => useDraftSync({ title: "T", content: "" }, save));
    for (const c of ["a", "ab", "abc", "abcd"]) {
      act(() => result.current.edit({ content: c }));
      await act(async () => vi.advanceTimersByTime(200));
    }
    await act(async () => vi.advanceTimersByTime(900));
    expect(calls.map((c) => c.draft.content)).toEqual(["abcd"]);
  });

  it("sem edição pendente, adota mudanças do servidor (ex.: a IA transcreveu o áudio)", async () => {
    const { save } = slowSave();
    const { result, rerender } = renderHook(({ server }) => useDraftSync(server, save), { initialProps: { server: { title: "Processando…", content: "" } } });
    rerender({ server: { title: "Reunião", content: "## Transcrição\n\ntexto" } });
    expect(result.current.draft).toEqual({ title: "Reunião", content: "## Transcrição\n\ntexto" });
    expect(save).not.toHaveBeenCalled();
  });

  it("depois de salvar a última versão, volta a acompanhar o servidor", async () => {
    const { save, calls } = slowSave();
    const { result, rerender } = renderHook(({ server }) => useDraftSync(server, save), { initialProps: { server: { title: "T", content: "" } } });
    act(() => result.current.edit({ content: "fim" }));
    await act(async () => vi.advanceTimersByTime(900));
    await act(async () => calls[0]!.resolve());
    rerender({ server: { title: "T", content: "fim [[ligada]]" } }); // outra aba ou a IA alterou depois
    expect(result.current.draft.content).toBe("fim [[ligada]]");
  });

  it("se o salvamento falhar, a edição continua pendente e não é sobrescrita", async () => {
    const save = vi.fn(async () => {
      throw new Error("sem rede");
    });
    const { result, rerender } = renderHook(({ server }) => useDraftSync(server, save), { initialProps: { server: { title: "T", content: "" } } });
    act(() => result.current.edit({ content: "importante" }));
    await act(async () => vi.advanceTimersByTime(900));
    rerender({ server: { title: "T", content: "" } });
    rerender({ server: { title: "T", content: "x" } });
    expect(result.current.draft.content).toBe("importante");
  });
});

const vazio: Draft = { title: "T", content: "" };
const texto = (content: string): Draft => ({ title: "T", content });
const passa = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

/** Cada teste usa a sua nota, porque a fila de salvamento é por nota. */
function abrir(
  key: string,
  save: (d: Draft) => Promise<void>,
  server = vazio,
  extra: Parameters<typeof useDraftSync>[2] = {},
) {
  return renderHook(({ server }) => useDraftSync(server, save, { key, ...extra }), {
    initialProps: { server },
  });
}

function esconder() {
  const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  spy.mockRestore();
}

const falha = () =>
  vi.fn(async (_d: Draft) => {
    throw new Error("sem rede");
  });

describe("rascunho da nota: sair, falhar e recuperar", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(toast).mockClear();
  });
  afterEach(() => vi.restoreAllMocks());

  it("salva na hora ao sair da nota", async () => {
    const { save, calls } = slowSave();
    const optimistic = vi.fn();
    const h = abrir("sair", save, vazio, { optimistic });
    act(() => h.result.current.edit({ content: "a" }));
    h.unmount();
    expect(calls.map((c) => c.draft.content)).toEqual(["a"]);
    expect(optimistic).toHaveBeenCalledWith(texto("a"));
    expect(readBackup("sair")).toEqual({ ...texto("a"), base: vazio });
    await act(async () => calls[0]!.resolve());
    expect(readBackup("sair")).toBeNull();
    await passa(120_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each(["hidden", "pagehide"])("salva na hora em %s", (evento) => {
    const { save, calls } = slowSave();
    const h = abrir(evento, save);
    act(() => h.result.current.edit({ content: "a" }));
    if (evento === "hidden") esconder();
    else act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(calls.map((c) => c.draft.content)).toEqual(["a"]);
    expect(readBackup(evento)?.content).toBe("a");
    h.unmount();
  });

  it("nunca sobrepõe salvamentos, mesmo saindo e voltando", async () => {
    const { save, calls } = slowSave();
    const optimistic = vi.fn();
    const h = abrir("ordem", save, vazio, { optimistic });
    act(() => h.result.current.edit({ content: "1" }));
    await passa(900);
    act(() => h.result.current.edit({ content: "12" }));
    h.unmount();
    expect(optimistic).toHaveBeenLastCalledWith(texto("12"));
    const volta = abrir("ordem", save, texto("12"));
    act(() => volta.result.current.edit({ content: "123" }));
    await passa(900);
    expect(calls).toHaveLength(1);
    await act(async () => calls[0]!.resolve());
    expect(calls.map((c) => c.draft.content)).toEqual(["1", "123"]);
    expect(readBackup("ordem")?.base).toEqual(texto("1"));
    await act(async () => calls[1]!.resolve());
    expect(readBackup("ordem")).toBeNull();
    volta.unmount();
    expect(calls).toHaveLength(2);
  });

  it("tenta de novo em 3 s, 10 s, 30 s e 60 s, com um só aviso", async () => {
    const save = falha();
    const onError = vi.fn();
    const h = abrir("tentar", save, vazio, { onError });
    act(() => h.result.current.edit({ content: "a" }));
    await passa(900);
    let n = 1;
    for (const espera of [3_000, 10_000, 30_000, 60_000, 60_000]) {
      await passa(espera - 1);
      expect(save).toHaveBeenCalledTimes(n);
      await passa(1);
      expect(save).toHaveBeenCalledTimes(++n);
    }
    expect(onError).toHaveBeenCalledTimes(1);
    expect(readBackup("tentar")?.content).toBe("a");
    h.unmount();
    const aoSair = save.mock.calls.length;
    await passa(300_000);
    expect(save).toHaveBeenCalledTimes(aoSair);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tenta na hora quando a internet volta; nova sequência de falhas avisa de novo", async () => {
    let online = false;
    const save = vi.fn(async (_d: Draft) => {
      if (!online) throw new Error("sem rede");
    });
    const onError = vi.fn();
    const h = abrir("online", save, vazio, { onError });
    act(() => h.result.current.edit({ content: "a" }));
    await passa(900);
    online = true;
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(save).toHaveBeenCalledTimes(2);
    expect(readBackup("online")).toBeNull();
    await passa(300_000);
    expect(save).toHaveBeenCalledTimes(2);
    online = false;
    act(() => h.result.current.edit({ content: "b" }));
    await passa(900);
    expect(onError).toHaveBeenCalledTimes(2);
    h.unmount();
  });

  it.each([
    ["o servidor não mudou", vazio],
    ["o cache já mostra o texto novo", texto("guardado")],
  ])("restaura e salva a cópia quando %s", async (nome, server) => {
    writeBackup(nome, { ...texto("guardado"), base: vazio });
    const { save, calls } = slowSave();
    const h = abrir(nome, save, server);
    expect(h.result.current.draft.content).toBe("guardado");
    expect(calls.map((c) => c.draft.content)).toEqual(["guardado"]);
    await act(async () => calls[0]!.resolve());
    await passa(5_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(readBackup(nome)).toBeNull();
    h.unmount();
  });

  it("depois de falha, reabrir com o texto antigo do servidor mantém o pendente", async () => {
    const save = falha();
    const h = abrir("reabrir", save);
    act(() => h.result.current.edit({ content: "a" }));
    h.unmount();
    await passa(0);
    const volta = abrir("reabrir", save);
    expect(volta.result.current.draft.content).toBe("a");
    volta.rerender({ server: texto("outro") });
    expect(volta.result.current.draft.content).toBe("a");
    volta.unmount();
  });

  it("não sobrescreve se o servidor mudou; só recupera pelo botão", async () => {
    writeBackup("conflito", { ...texto("meu"), base: vazio });
    const { save, calls } = slowSave();
    const h = abrir("conflito", save, texto("do servidor"));
    await passa(5_000);
    expect(h.result.current.draft.content).toBe("do servidor");
    expect(save).not.toHaveBeenCalled();
    expect(readBackup("conflito")?.content).toBe("meu");
    const opcoes = vi.mocked(toast).mock.calls[0]![1] as unknown as {
      action: { label: string; onClick: () => void };
    };
    expect(opcoes.action.label).toBe("Recuperar");
    act(() => opcoes.action.onClick());
    expect(h.result.current.draft.content).toBe("meu");
    await passa(900);
    expect(calls[0]!.draft.content).toBe("meu");
    await act(async () => calls[0]!.resolve());
    expect(readBackup("conflito")).toBeNull();
    h.unmount();
  });

  it("modo estrito (montagem dupla) salva a cópia uma única vez", async () => {
    writeBackup("estrito", { ...texto("a"), base: vazio });
    const { save, calls } = slowSave();
    const h = renderHook(() => useDraftSync(vazio, save, { key: "estrito" }), {
      wrapper: StrictMode,
    });
    await passa(900);
    await act(async () => calls[0]!.resolve());
    await passa(5_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(h.result.current.draft.content).toBe("a");
    h.unmount();
  });

  it("armazenamento que dá erro não atrapalha editar nem perde o texto ao voltar", async () => {
    for (const m of ["getItem", "setItem", "removeItem"] as const)
      vi.spyOn(Storage.prototype, m).mockImplementation(() => {
        throw new Error("cheio");
      });
    const save = falha();
    const h = abrir("cheio", save);
    act(() => h.result.current.edit({ content: "a" }));
    await passa(900);
    esconder();
    h.unmount();
    await passa(0);
    const volta = abrir("cheio", save);
    expect(volta.result.current.draft.content).toBe("a");
    volta.unmount();
  });

  // Fica por último: depois de sair da conta, nada mais é gravado até recarregar.
  it("sair da conta apaga as cópias e não grava de novo", () => {
    writeBackup("x", { ...texto("a"), base: vazio });
    localStorage.setItem("tema", "claro");
    clearBackupsOnSignOut();
    writeBackup("y", { ...texto("b"), base: vazio });
    expect(readBackup("x")).toBeNull();
    expect(readBackup("y")).toBeNull();
    expect(localStorage.getItem("tema")).toBe("claro");
  });
});
