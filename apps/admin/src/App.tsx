import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { AppErrorBoundary } from "@/app/AppErrorBoundary";
import { AppRoutes } from "@/app/router";
import { RequestFailureBanner } from "@/components/shared/RequestFailureBanner";
import { Toaster } from "@/components/shared/Toaster";
import { AuthProvider } from "@/features/auth/auth";
import { queryClient } from "@/lib/queryClient";

export default function App() {
  return (
    <AuthProvider>
      <QueryClientProvider client={queryClient}>
        <AppErrorBoundary>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </AppErrorBoundary>
        <RequestFailureBanner />
        <Toaster />
      </QueryClientProvider>
    </AuthProvider>
  );
}
