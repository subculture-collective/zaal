// Where the desk's Chat section points at the roles table, which holds moderators and VIPs.
import { Link } from "react-router";
import { broadcastOf } from "../channel.ts";

export function ChannelModerators({ channel }: { channel: string }) {
  return (
    <section className="panel">
      <h2>Moderators and VIPs</h2>
      <p>
        Add and remove them in <Link to={{ hash: "roles" }}>Roles</Link>, with your deck helpers.
      </p>
      <a href={`/moderate?broadcast=${broadcastOf(channel)}`}>Open moderation console</a>
    </section>
  );
}
