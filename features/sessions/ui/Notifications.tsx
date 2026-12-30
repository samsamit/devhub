// The notifications page in Settings: whether browser notifications are on
// and which events they cover (notifications.ts). `NotificationsWatcher` runs
// in the shell's background, so notices start before Settings ever opens.

import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@dev-hub/core/ui";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect } from "react";
import { keepSessionsList } from "./data.ts";
import { setNotifySettings, startNotifications, useNotifySettings } from "./notifications.ts";

/** The notifications' page in Settings. */
export const NOTIFICATIONS_SETTINGS = "sessions.notifications";

/** Renders nothing: from start-up, notifications follow the session list for the page's lifetime. */
export function NotificationsWatcher() {
  useEffect(() => {
    keepSessionsList();
    startNotifications();
  }, []);
  return null;
}

export function NotificationsSettings() {
  const { settings, permission } = useNotifySettings();
  const on = settings.browser;
  return (
    <FieldGroup className="gap-5">
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="notify-browser">Browser notifications</FieldLabel>
          <FieldDescription>
            Shown while dev-hub is in the background. The page title counts the sessions that need
            you either way.
          </FieldDescription>
          {on && permission === "denied" ? (
            <p role="status" className="flex items-start gap-1.5 text-sm text-status-warning">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              Blocked: the browser blocks notifications for this site. Allow them in its site
              settings.
            </p>
          ) : null}
          {permission === "unsupported" ? (
            <p role="status" className="text-sm text-muted-foreground">
              Unavailable: this browser can't show notifications here.
            </p>
          ) : null}
        </FieldContent>
        <Switch
          id="notify-browser"
          checked={on}
          disabled={!on && permission === "unsupported"}
          onCheckedChange={(browser) => setNotifySettings({ ...settings, browser })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="notify-events">Notify me</FieldLabel>
        <Select
          value={settings.finished ? "finished" : "needs-you"}
          onValueChange={(value) =>
            setNotifySettings({ ...settings, finished: value === "finished" })
          }
        >
          <SelectTrigger id="notify-events" className="w-full @md:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="needs-you">When a session needs me</SelectItem>
            <SelectItem value="finished">Also when a turn finishes</SelectItem>
          </SelectContent>
        </Select>
        <FieldDescription>
          A session needs you when it asks a permission or a question, or fails.
        </FieldDescription>
      </Field>
    </FieldGroup>
  );
}
