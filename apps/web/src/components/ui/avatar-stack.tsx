import type { PlatformId } from "@posthub/core";
import { Avatar } from "./avatar";

/** Overlapping avatars with a "+N" tail. */
export function AvatarStack({
  people,
  max = 5,
}: {
  people: Array<{ id: string; name: string; src?: string | null; platform?: PlatformId }>;
  max?: number;
}) {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  return (
    <div className="flex items-center">
      {shown.map((p, i) => (
        <span key={p.id} className="relative inline-flex rounded-full ring-2 ring-surface" style={{ marginLeft: i === 0 ? 0 : -8, zIndex: max - i }}>
          <Avatar name={p.name} src={p.src} platform={p.platform} size="sm" />
        </span>
      ))}
      {rest > 0 && (
        <span className="relative -ml-2 grid size-8 place-items-center rounded-full bg-sunken text-xs font-semibold text-ink-2 ring-2 ring-surface">
          +{rest}
        </span>
      )}
    </div>
  );
}
