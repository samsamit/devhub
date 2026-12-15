// The quiet row in the sidebar's top area: "Hirings" with how many candidates
// wait for the person. It renders nothing while none wait; Settings → Agents
// → Hirings reaches the page at any time.

import { openView, useShownIn } from "@dev-hub/core/client";
import { SidebarButton } from "@dev-hub/core/ui";
import { UserPlusIcon } from "lucide-react";
import { useHiringLoad, useWaitingCount } from "./data.ts";

export const HIRINGS = { kind: "hiring", params: {} };

export function HiringRow() {
  useHiringLoad();
  const waiting = useWaitingCount();
  const shown = useShownIn(HIRINGS) !== null;
  if (waiting === 0) return null;
  return (
    <SidebarButton
      aria-current={shown ? "page" : undefined}
      onClick={() => openView(HIRINGS)}
      icon={<UserPlusIcon />}
      trailing={<span className="text-xs font-medium text-status-waiting">{waiting} waiting</span>}
    >
      Hirings
    </SidebarButton>
  );
}
