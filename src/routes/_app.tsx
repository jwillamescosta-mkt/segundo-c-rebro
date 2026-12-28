import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { AppProvider } from "@/components/brain/app-context";
import { AppShell } from "@/components/brain/AppShell";
import { canEnter, registerOfflineApp } from "@/lib/offline-app";
import { dropDeviceData, restoreDeviceData } from "@/lib/offline-data";

export const Route = createFileRoute("/_app")({
  ssr: false,
  beforeLoad: async ({ context }) => {
    if (!(await canEnter(() => supabase.auth.getSession()))) {
      void dropDeviceData();
      throw redirect({ to: "/entrar" });
    }
    await restoreDeviceData(context.queryClient);
  },
  component: AppLayout,
});

function AppLayout() {
  useEffect(() => registerOfflineApp(), []);
  return (
    <AppProvider>
      <AppShell>
        <Outlet />
      </AppShell>
    </AppProvider>
  );
}
