import { TriangleAlert, X } from "lucide-react";
import { useRequestHealth } from "@/lib/requestHealth";

/**
 * A server that answers with 5xx is not the same as a browser that is offline
 * (S8). This notice is raised by the API interceptors, stays until the next
 * successful response, and can be dismissed early.
 */
export function RequestFailureBanner() {
  const degraded = useRequestHealth((state) => state.degraded);
  const dismiss = useRequestHealth((state) => state.dismiss);

  if (!degraded) return null;

  return (
    <div
      role="status"
      className="bg-warning text-warning-foreground relative z-50 flex min-h-9 w-full items-center justify-center gap-2 px-10 py-1.5 text-sm font-medium"
    >
      <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>
        The administration server is having trouble. Some data may be stale
        until it recovers.
      </span>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss server notice"
        className="focus-visible:ring-ring absolute right-2 rounded-sm p-1 hover:bg-black/10 focus-visible:ring-2 focus-visible:outline-none"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
