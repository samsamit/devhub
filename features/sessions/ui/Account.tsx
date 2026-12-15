// The default provider's account in the sidebar (D6, D16): only what needs
// the user (`AccountWarning`): an API key billed instead of the plan, a
// missing sign-in, a usage limit that stops new turns (not one auto-switch
// covers: T-15), a provider that couldn't be read or waits for a binary.
// Each opens Settings → Providers (ProvidersPage.tsx); the line at the
// sidebar's foot saying where new sessions run is ProviderFoot.tsx.

import { openSettings } from "@dev-hub/core/client";
import { SidebarButton } from "@dev-hub/core/ui";
import { TriangleAlertIcon } from "lucide-react";
import type { AccountState, LimitWindow } from "../usage.ts";
import { useAccount } from "./account-data.ts";
import { useAllProviders, useAutoSwitch, useNow, useProvidersLoad } from "./providers-data.ts";
import { backTime, footStatus } from "./providers-view.ts";

/** The Providers page in Settings (its id kept from when it was the Account page). */
export const PROVIDERS_SETTINGS = "sessions.account";

const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

const hitLimit = (state: AccountState) =>
  [state.limits.fiveHour, state.limits.sevenDay].find((w) => w?.status === "rejected");

const API_KEY_WARNING = "Using an API key: usage is billed to the API, not your subscription.";
const UNREAD = "Couldn't read the Claude account.";
const limitText = (hit: LimitWindow) =>
  `Usage limit reached${hit.resetsAt ? `; resets ${time(hit.resetsAt)}` : ""}.`;

/**
 * In the sidebar, above the sessions: only what needs the user about the
 * default provider, each line opening the Providers page. Nothing while all
 * is well.
 */
export function AccountWarning() {
  const view = useAccount();
  useProvidersLoad();
  const all = useAllProviders();
  const autoSwitch = useAutoSwitch();
  const now = useNow();
  if (view.state === "loading") return null;
  // A reached limit auto-switch covers needs nothing from the person (T-15).
  const work = all.length > 1 ? footStatus(all, autoSwitch, now) : null;
  const lines: { tone: "warning" | "danger"; text: string }[] = [];
  // With more than one provider, each line says whose it is.
  const chosen = all.find((p) => p.default);
  const whose = all.length > 1 && chosen ? `${chosen.name}: ` : "";
  if (chosen?.problem === "needsBinary") {
    lines.push({ tone: "danger", text: `${chosen.name} needs a binary path.` });
  } else if (view.state === "error") {
    lines.push({ tone: "warning", text: UNREAD });
  } else {
    const { account, signedIn } = view.account;
    const hit = hitLimit(view.account);
    if (signedIn === false) {
      lines.push({ tone: "warning", text: `${whose}Claude Code isn't signed in.` });
    } else if (!account) lines.push({ tone: "warning", text: UNREAD });
    if (account?.apiKeySource) lines.push({ tone: "warning", text: API_KEY_WARNING });
    if (work?.kind === "blocked" && work.every) {
      const back = work.back ? `; the first is back at ${backTime(work.back, now)}` : "";
      lines.push({ tone: "danger", text: `Every provider is at its usage limit${back}.` });
    } else if (hit && work?.kind !== "covered") {
      lines.push({ tone: "danger", text: `${whose}${limitText(hit)}` });
    }
  }
  if (lines.length === 0) return null;
  return (
    <div role="status" className="flex flex-col">
      {lines.map(({ tone, text }) => (
        <SidebarButton
          key={text}
          line
          title="Open Providers in Settings"
          className={
            tone === "danger"
              ? "text-status-danger hover:text-status-danger"
              : "text-status-warning hover:text-status-warning"
          }
          onClick={() => openSettings(PROVIDERS_SETTINGS)}
          icon={<TriangleAlertIcon className="text-current" />}
        >
          {text}
        </SidebarButton>
      ))}
    </div>
  );
}
