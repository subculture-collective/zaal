import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api, fields, messageOf } from "../account-api.ts";

interface Member {
  id: string;
  name: string;
  role: "invited" | "owner" | "admin" | "member";
}
interface Group {
  id: string;
  name: string | null;
  owner: string;
  role: Member["role"];
  from: string | null;
  expires: string | null;
  members: Member[];
}

const path = "/api/safety/groups";

export function SafetyGroups() {
  const open = useLocation().hash === "#chat";
  const [groups, setGroups] = useState<Group[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");

  // Account sections stay mounted. Discard hidden rosters and ignore reads
  // started before a mutation, navigation or session change.
  useEffect(() => {
    if (busy) return;
    let timer: number;
    let generation = 0;
    function refresh() {
      window.clearTimeout(timer);
      const current = ++generation;
      if (document.hidden || !open) {
        setGroups(undefined);
        return;
      }
      api<Group[]>("GET", path)
        .then(
          (result) => {
            if (current === generation) {
              setGroups(result);
              setLoadError("");
            }
          },
          (err) => {
            if (current === generation) {
              setGroups(undefined);
              setLoadError(messageOf(err));
            }
          },
        )
        .finally(() => {
          if (current === generation) timer = window.setTimeout(refresh, 2000);
        });
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      generation++;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [busy, open]);

  async function change(
    action: string,
    membership?: string,
    target?: string,
    form?: HTMLFormElement,
  ) {
    setError("");
    setBusy(true);
    try {
      const name = form && fields(form).name.trim();
      const result = await api<Group[]>("POST", path, { action, membership, target, name });
      setGroups(result);
      form?.reset();
    } catch (err) {
      setGroups(undefined);
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function entry(action: string, label: string, button: string, id?: string) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void change(action, id, undefined, e.currentTarget);
        }}
      >
        <label>
          {label} <input name="name" required maxLength={action === "create" ? 60 : 25} />
        </label>
        <button className="btn" type="submit">
          {button}
        </button>
      </form>
    );
  }

  return (
    <section className="panel" aria-label="Private channel groups">
      <h2>Private channel groups</h2>
      <p>
        Connect with one channel or create a free, invitation-only group. Direct connections always
        stay between two channels. Joining lets members see your channel name and role. It shares no
        viewer records.
      </p>
      <p>Invitations expire after seven days. Only the invited channel owner can accept.</p>
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <fieldset disabled={busy || !groups}>
        {entry("direct", "Partner channel", "Invite directly")}
        {entry("create", "Group name", "Create group")}
        {groups?.map((g) => {
          const direct = g.name === null;
          const owner = g.role === "owner";
          const manage = owner || g.role === "admin";
          const partner = g.members.find((m) => m.id !== g.id)?.name ?? g.owner;
          const title = direct ? `Direct connection with ${partner}` : g.name;
          if (g.role === "invited")
            return (
              <div key={g.id}>
                <h3>{title}</h3>
                <p>
                  {g.from} invited you{!direct && ` to a group owned by ${g.owner}`}. Expires{" "}
                  {g.expires && new Date(g.expires).toLocaleString()}.
                </p>
                <button className="btn" type="button" onClick={() => void change("accept", g.id)}>
                  Accept
                </button>{" "}
                <button className="btn" type="button" onClick={() => void change("decline", g.id)}>
                  Decline
                </button>
              </div>
            );
          return (
            <div key={g.id}>
              <h3>{title}</h3>
              {!direct && manage && entry("invite", "Channel to invite", "Send invitation", g.id)}
              <ul>
                {g.members.map((m) => {
                  const pending = m.role === "invited";
                  const canRemove =
                    manage && m.id !== g.id && m.role !== "owner" && (owner || m.role !== "admin");
                  return (
                    <li key={m.id}>
                      {m.name}
                      {(!direct || pending) && ` (${m.role})`}{" "}
                      {!direct && owner && !pending && m.id !== g.id && (
                        <button
                          className="btn"
                          type="button"
                          onClick={() =>
                            void change(m.role === "admin" ? "demote" : "grant", g.id, m.id)
                          }
                        >
                          {m.role === "admin" ? "Revoke admin for" : "Make admin"} {m.name}
                        </button>
                      )}{" "}
                      {canRemove && (pending || !direct) && (
                        <button
                          className="btn"
                          type="button"
                          onClick={() => void change(pending ? "revoke" : "remove", g.id, m.id)}
                        >
                          {pending ? "Cancel invitation to" : "Remove member"} {m.name}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!g.members.some((m) => direct && m.role === "invited") && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    if (!owner || direct || window.confirm(`Dissolve ${title} for everyone?`))
                      void change("leave", g.id);
                  }}
                >
                  {direct ? "End connection" : owner ? "Dissolve group" : "Leave group"}
                </button>
              )}
            </div>
          );
        })}
      </fieldset>
    </section>
  );
}
