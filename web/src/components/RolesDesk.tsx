// The desk's one table of the channel's moderators, VIPs and deck helpers. Reading comes from
// GET /api/me/roles; each role is given and taken with the calls it always had, moderators and
// VIPs through chat and helpers through the deck.
import { useCallback, useEffect, useState } from "react";
import { api, messageOf } from "../account-api.ts";
import { broadcastOf } from "../channel.ts";
import { openSession } from "../chat-session.ts";
import { chatConfig } from "../config.ts";
import {
  type Grant,
  type Person,
  type Power,
  people,
  powers,
  type Role,
  roleNames,
} from "../roles.ts";
import "../styles/roles.css";

const roles = Object.keys(roleNames) as Role[];
/** The chat:moderators actions that give and take the two chat roles. */
const chatActions = {
  moderator: { grant: "grant", remove: "remove" },
  vip: { grant: "vip", remove: "unvip" },
};

async function chatRole(channel: string, action: string, name: string): Promise<void> {
  const { client } = await openSession(chatConfig(import.meta.env, "").gatewayUrl);
  client.connect();
  try {
    await client.rpc("chat:moderators", { channel, action, name });
  } finally {
    client.disconnect();
  }
}

const helperPath = (name: string) => `/api/me/deck/helpers/${encodeURIComponent(name)}`;

/** What the form is open for: a new role, or one helper's permissions. */
type Editing = { name?: string; helper?: Grant };

export function RolesDesk({ channel }: { channel: string }) {
  const room = `chat:${broadcastOf(channel)}`;
  const [grants, setGrants] = useState<Grant[]>();
  const [filter, setFilter] = useState<Role>();
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const { roles } = await api<{ roles: Grant[] }>("GET", "/api/me/roles");
    setGrants(roles);
  }, []);
  useEffect(() => {
    load().catch((err) => setError(`Could not load roles. ${messageOf(err)}`));
  }, [load]);

  /** Makes a change, then reads the table again. */
  async function change(done: string, make: () => Promise<unknown>) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await make();
      await load();
      setEditing(undefined);
      setNotice(done);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function remove(name: string, role: Role) {
    const label = role === "vip" ? "VIP" : roleNames[role].toLowerCase();
    if (!window.confirm(`Remove ${name} as ${label}?`)) return;
    void change(`${name} is no longer a ${label}.`, () =>
      role === "helper"
        ? api("DELETE", helperPath(name))
        : chatRole(room, chatActions[role].remove, name),
    );
  }

  const rows = grants && people(grants, filter);
  return (
    <section>
      <h2>Roles</h2>
      <p>
        Moderators can review messages, change chat modes and ban viewers. VIPs get a badge and skip
        slow mode, link holding and followers-only chat. Deck helpers get only the deck permissions
        you select.
      </p>
      <div className="desk-foot">
        <label>
          Show{" "}
          <select
            value={filter ?? ""}
            onChange={(e) => setFilter((e.target.value as Role) || undefined)}
          >
            <option value="">All roles</option>
            {roles.map((role) => (
              <option key={role} value={role}>
                {roleNames[role]}s
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn fill"
          disabled={!grants || busy}
          onClick={() => setEditing({})}
        >
          Add role
        </button>
      </div>
      {editing && (
        <RoleForm
          key={editing.name ?? ""}
          editing={editing}
          busy={busy}
          onCancel={() => setEditing(undefined)}
          onSave={(name, role, allowed) =>
            void change(
              role === "helper"
                ? `${name}'s deck permissions are saved.`
                : `${name} is now a ${role === "vip" ? "VIP" : "moderator"}.`,
              () =>
                role === "helper"
                  ? api("PUT", helperPath(name), allowed)
                  : chatRole(room, chatActions[role].grant, name),
            )
          }
        />
      )}
      <p role="status">{notice}</p>
      {error && <p role="alert">{error}</p>}
      {!grants && !error && <p>Loading roles…</p>}
      {rows?.length === 0 && <p>Nobody holds {filter ? "this role" : "a role"} yet.</p>}
      {rows && rows.length > 0 && (
        <table className="roles">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Roles</th>
              <th scope="col">Last changed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((person) => (
              <Row
                key={person.name}
                person={person}
                busy={busy}
                onRemove={remove}
                onEdit={(helper) => setEditing({ name: person.name, helper })}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Row({
  person,
  busy,
  onRemove,
  onEdit,
}: {
  person: Person;
  busy: boolean;
  onRemove: (name: string, role: Role) => void;
  onEdit: (helper: Grant) => void;
}) {
  return (
    <tr>
      <th scope="row">{person.name}</th>
      <td>
        <ul>
          {person.grants.map((grant) => (
            <li key={grant.role}>
              <span>
                {roleNames[grant.role]}
                {grant.role === "helper" &&
                  `: ${(Object.keys(powers) as Power[])
                    .filter((power) => grant[power])
                    .map((power) => powers[power].toLowerCase())
                    .join(", ")}`}
              </span>
              {grant.role === "helper" && (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Change permissions of ${person.name}`}
                  disabled={busy}
                  onClick={() => onEdit(grant)}
                >
                  Change permissions
                </button>
              )}
              <button
                type="button"
                className="btn"
                aria-label={`Remove ${person.name} as ${roleNames[grant.role]}`}
                disabled={busy}
                onClick={() => onRemove(person.name, grant.role)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      </td>
      <td>
        {person.changed_at ? (
          <time dateTime={person.changed_at}>
            {new Date(person.changed_at).toLocaleDateString(undefined, { dateStyle: "medium" })}
          </time>
        ) : (
          "Not recorded"
        )}
      </td>
    </tr>
  );
}

function RoleForm({
  editing,
  busy,
  onSave,
  onCancel,
}: {
  editing: Editing;
  busy: boolean;
  onSave: (name: string, role: Role, allowed: Record<string, boolean>) => void;
  onCancel: () => void;
}) {
  const [role, setRole] = useState<Role>(editing.helper ? "helper" : "moderator");
  const [missing, setMissing] = useState(false);
  return (
    <form
      aria-label={editing.name ? `Permissions of ${editing.name}` : "Add a role"}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const name = editing.name ?? String(data.get("name")).trim();
        const allowed = Object.fromEntries(Object.keys(powers).map((k) => [k, data.has(k)]));
        const none = role === "helper" && !Object.values(allowed).includes(true);
        setMissing(none);
        if (name && !none) onSave(name, role, allowed);
      }}
    >
      <fieldset disabled={busy}>
        <legend>{editing.name ?? "New role"}</legend>
        {!editing.name && (
          <>
            <label>
              Account name
              <input name="name" required pattern="[a-zA-Z0-9_]{3,25}" />
            </label>
            <label>
              Role
              <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {roles.map((role) => (
                  <option key={role} value={role}>
                    {roleNames[role]}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {role === "helper" &&
          (Object.keys(powers) as Power[]).map((power) => (
            <label key={power}>
              <input type="checkbox" name={power} defaultChecked={editing.helper?.[power]} />{" "}
              {powers[power]}
            </label>
          ))}
        {missing && <p role="alert">Choose at least one permission.</p>}
        <button className="btn fill" type="submit">
          {editing.name ? "Save permissions" : "Add"}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </fieldset>
    </form>
  );
}
