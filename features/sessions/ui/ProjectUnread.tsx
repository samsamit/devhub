// A project row's unread count (T-56), a badge on the shell's project rows.

import type { BadgeComponent } from "@dev-hub/core/client";
import { UnreadCount } from "./status.tsx";
import { useUnreadCount } from "./unread-data.ts";

export const ProjectUnread: BadgeComponent = ({ id }) => {
  const count = useUnreadCount(id);
  return count > 0 ? <UnreadCount count={count} /> : null;
};
