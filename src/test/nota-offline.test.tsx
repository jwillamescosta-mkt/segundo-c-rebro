import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteGate } from "@/routes/_app/nota.$id";
import { PAGE_START } from "@/lib/offline-data";
import { writeBackup } from "@/lib/draft-backup";

const answer = vi.hoisted(() => ({ current: (): Promise<unknown> => new Promise(() => {}) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: {} }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => answer.current() }) }) }),
  },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => () => {},
}));
vi.mock("@/components/brain/app-context", () => ({
  useBrain: () => ({ notes: [], links: [], byId: new Map() }),
  useApp: () => ({ runProcess: () => {} }),
}));
vi.mock("@/components/brain/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
}));
vi.mock("@/components/brain/GenerateCardsButton", () => ({ GenerateCardsButton: () => null }));
vi.mock("@/components/brain/ExpressButton", () => ({ ExpressButton: () => null }));

const note = {
  id: "n1",
  title: "Título",
  content: "texto do aparelho",
  summary: "resumo",
  type: "ideia",
  tags: [],
  status: "pronta",
  updated_at: "2026-01-01",
};
const serverSays = (data: unknown) => (answer.current = async () => ({ data, error: null }));
const offlineFetch = () =>
  (answer.current = async () => ({ data: null, error: new Error("sem rede") }));
const editor = () => screen.queryByLabelText("Título");

function open(cachedAt?: number) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cachedAt !== undefined) qc.setQueryData(["note", "n1"], note, { updatedAt: cachedAt });
  render(
    <QueryClientProvider client={qc}>
      <NoteGate id="n1" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  localStorage.clear();
  answer.current = () => new Promise(() => {});
});

describe("nota sem internet", () => {
  it("a cópia do aparelho nunca abre o editor", async () => {
    offlineFetch();
    open(PAGE_START - 1000);
    expect(screen.getByText("texto do aparelho")).toBeTruthy();
    expect(editor()).toBeNull();
    expect((await screen.findByRole("status")).textContent).toContain("cópia deste aparelho");
    expect(editor()).toBeNull();
  });

  it("enquanto a leitura não chega mostra a cópia sem aviso; quando chega, abre o editor", async () => {
    let arrive: (v: unknown) => void = () => {};
    const reply = new Promise((r) => (arrive = r));
    answer.current = () => reply;
    open(PAGE_START - 1000);
    expect(screen.queryByRole("status")).toBeNull();
    expect(editor()).toBeNull();
    arrive({ data: { ...note, content: "texto novo" }, error: null });
    expect(await screen.findByLabelText("Título")).toBeTruthy();
    expect(screen.getByText("texto novo")).toBeTruthy();
  });

  it("mostra o texto ainda não enviado", () => {
    writeBackup("n1", {
      title: "Título",
      content: "escrito sem rede",
      base: { title: "Título", content: "x" },
    });
    open(PAGE_START - 1000);
    expect(screen.getByText("escrito sem rede")).toBeTruthy();
    expect(screen.getByText("Este texto seu ainda não foi enviado.")).toBeTruthy();
  });

  it("nota que não está no aparelho avisa e deixa tentar de novo", async () => {
    offlineFetch();
    open();
    expect(await screen.findByText(/ainda não está neste aparelho/)).toBeTruthy();
    expect(screen.queryByText(/Nota não encontrada/)).toBeNull();
    serverSays(note);
    fireEvent.click(screen.getByText("Tentar de novo"));
    expect(await screen.findByLabelText("Título")).toBeTruthy();
  });

  it("um vazio do servidor continua sendo nota não encontrada", async () => {
    serverSays(null);
    open();
    expect(await screen.findByText(/Nota não encontrada/)).toBeTruthy();
  });
});
