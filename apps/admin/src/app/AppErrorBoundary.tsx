import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Plate } from "@/components/shared/Plate";

/**
 * X3 — the app shell survives a render error.
 *
 * Without a boundary a thrown render error unmounts the whole SPA and leaves a
 * blank page, even though the Draft is still in localStorage. The fallback
 * keeps a shell on screen and offers the two recovery paths that actually
 * help: reload the dashboard (the Draft offer appears on the route) or go back
 * to the route list.
 */
export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Keep the trace for the console; there is no telemetry endpoint yet.
    console.error("Dashboard render failed", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <div className="bg-background flex min-h-dvh items-center justify-center p-6">
        <Plate padded="md" className="w-full max-w-md space-y-4 text-center">
          <div className="bg-destructive/10 text-destructive mx-auto flex size-10 items-center justify-center rounded-lg">
            <AlertTriangle className="size-5" />
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-base font-semibold">
              The dashboard stopped rendering
            </h1>
            <p className="text-muted-foreground text-sm">
              Your unsaved work is still stored on this device. Reload to reopen
              the route, where the draft can be restored.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Button onClick={() => window.location.reload()}>
              Reload the dashboard
            </Button>
            <Button
              variant="outline"
              onClick={() => window.location.assign("/routes")}
            >
              Back to routes
            </Button>
          </div>
        </Plate>
      </div>
    );
  }
}
