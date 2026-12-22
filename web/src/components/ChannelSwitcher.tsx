// The desk's way between the channels someone helps run. It shows only when there are any.

import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../account-api.ts";
import { type Helped, helpedAddress, helpedLabel, runs } from "../my-roles.ts";

/** The channels `name` helps run: empty while loading, signed out or unavailable. */
export function useHelped(name: string | undefined): Helped[] {
  const [channels, setChannels] = useState<Helped[]>([]);
  useEffect(() => {
    let live = true;
    setChannels([]);
    if (name) {
      api<{ channels?: Helped[] }>("GET", "/api/me/roles").then(
        (reply) => live && setChannels(reply.channels ?? []),
        // Without the list there is no switcher; the desk works as it did.
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [name]);
  return channels;
}

interface Props {
  channels: readonly Helped[];
  /** The channel whose desk this is, in lowercase. */
  current?: string;
  /** The signed-in account's own channel, if it has one. */
  own?: string;
}

export function ChannelSwitcher({ channels, current, own }: Props) {
  const navigate = useNavigate();
  if (!channels.length) return null;
  const here = channels.find((c) => runs(c) && c.channel.toLowerCase() === current);
  const value = here ? helpedAddress(here) : current && current === own ? "/desk" : "";
  return (
    <label className="desk-switcher">
      Channel
      <select value={value} onChange={(event) => void navigate(event.target.value)}>
        {!value && (
          <option value="" disabled>
            Choose a channel
          </option>
        )}
        {own && <option value="/desk">{own} · Your channel</option>}
        {channels.map((helped) => (
          <option key={helped.channel} value={helpedAddress(helped)}>
            {helpedLabel(helped)}
          </option>
        ))}
      </select>
    </label>
  );
}
