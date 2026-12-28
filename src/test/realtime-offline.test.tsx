import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProvider } from "@/components/brain/app-context";

type Event = { eventType: string; new: object };
const channel = vi.hoisted(() => ({ notes: (_: unknown) => {} }));
vi.mock("@/integrations/supabase/client", () => {
  const ch = {
    on: (_: string, f: { table: string }, fn: (e: unknown) => void) => {
      if (f.table === "notes") channel.notes = fn;
      return ch;
    },
    subscribe: () => ch,
  };
  const never = () => new Promise(() => {});
  const list = { order: () => list, range: never };
  return {
    supabase: {
      channel: () => ch,
      removeChannel: () => {},
      auth: { getUser: never },
      from: () => ({ select: () => list }),
    },
  };
});
vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: "/inicio" }),
  useNavigate: () => () => {},
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => async () => ({ ok: true }),
}));

afterEach(cleanup);

describe("aviso em tempo real", () => {
  it("sem o texto não faz o conteúdo antigo passar por novo", () => {
    const qc = new QueryClient();
    qc.setQueryData(["note", "a"], { id: "a", title: "x", content: "velho" }, { updatedAt: 1000 });
    render(
      <QueryClientProvider client={qc}>
        <AppProvider>{null}</AppProvider>
      </QueryClientProvider>,
    );
    const update = (row: object) => channel.notes({ eventType: "UPDATE", new: row } as Event);
    update({ id: "a", title: "y" });
    expect(qc.getQueryData(["note", "a"])).toMatchObject({ title: "y", content: "velho" });
    expect(qc.getQueryState(["note", "a"])!.dataUpdatedAt).toBe(1000);
    update({ id: "a", title: "y", content: "do servidor" });
    expect(qc.getQueryState(["note", "a"])!.dataUpdatedAt).toBeGreaterThan(1000);
  });
});
