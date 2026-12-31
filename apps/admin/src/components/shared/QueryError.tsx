import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * X1 — one shared "this query failed" surface.
 *
 * The dashboard used to render a failed query as an empty list, so a failed
 * detour fetch read as "no alternative routes" and a failed fare fetch read as
 * "no fare config exists". A failure must always look like a failure and offer
 * a retry; only a successful, empty result may render an empty state.
 */
export function QueryError({
  title,
  description,
  onRetry,
  compact = false,
}: {
  title: string;
  description?: string;
  onRetry?: () => void;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "text-destructive",
        compact ? "px-2 py-3 text-xs" : "space-y-1.5 px-1 py-2 text-xs",
      )}
    >
      <p className="font-medium">{title}</p>
      {description ? (
        <p className="text-muted-foreground text-xs">{description}</p>
      ) : null}
      {onRetry ? (
        <Button
          size="xs"
          variant="outline"
          className={compact ? "mt-1 h-6" : undefined}
          onClick={onRetry}
        >
          Retry
        </Button>
      ) : null}
    </div>
  );
}
