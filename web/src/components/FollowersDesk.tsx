// The channel's followers on the desk, 50 a page. Those who hide their name from alerts are
// counted here and never listed. It reads each time the section opens.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api, messageOf } from "../account-api.ts";
import "../styles/followers.css";

interface List {
  total: number;
  hidden: number;
  matches: number;
  page_size: number;
  followers: { name: string; followed_at: string }[];
}

const count = (n: number, noun: string) => `${n.toLocaleString("en")} ${noun}${n === 1 ? "" : "s"}`;

export function FollowersDesk() {
  const open = useLocation().hash === "#followers";
  const [asked, setAsked] = useState({ q: "", sort: "newest", page: 1 });
  const [list, setList] = useState<List>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    // Only the latest read may write, so a slow answer cannot replace a newer search's.
    let current = true;
    setError("");
    const query = new URLSearchParams({ ...asked, page: String(asked.page) });
    api<List>("GET", `/api/channel/followers?${query}`).then(
      (found) => {
        if (current) setList(found);
      },
      (err) => {
        if (current) setError(`Could not load followers. ${messageOf(err)}`);
      },
    );
    return () => {
      current = false;
    };
  }, [open, asked]);

  const pages = list ? Math.max(1, Math.ceil(list.matches / list.page_size)) : 1;
  return (
    <section>
      <h2>Followers</h2>
      {list && (
        <p>
          {count(list.total, "follower")}.
          {list.hidden > 0 &&
            ` ${list.hidden.toLocaleString("en")} of them ${list.hidden === 1 ? "keeps their name" : "keep their names"} hidden.`}
        </p>
      )}
      <form
        aria-label="Search followers"
        onSubmit={(e) => {
          e.preventDefault();
          const q = String(new FormData(e.currentTarget).get("q")).trim();
          setAsked({ ...asked, q, page: 1 });
        }}
      >
        <label>
          Name
          <input type="search" name="q" maxLength={25} />
        </label>
        <button type="submit" className="btn">
          Search
        </button>
      </form>
      <label>
        Order{" "}
        <select
          value={asked.sort}
          onChange={(e) => setAsked({ ...asked, sort: e.target.value, page: 1 })}
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {!list && !error && <p>Loading followers…</p>}
      {list && list.followers.length === 0 && (
        <p>{asked.q ? "No follower by that name." : "No named followers yet."}</p>
      )}
      {list && list.followers.length > 0 && (
        <table className="followers">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Followed</th>
            </tr>
          </thead>
          <tbody>
            {list.followers.map((f) => (
              <tr key={f.name}>
                <th scope="row">{f.name}</th>
                <td>
                  <time dateTime={f.followed_at}>
                    {new Date(f.followed_at).toLocaleDateString(undefined, { dateStyle: "medium" })}
                  </time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pages > 1 && (
        <nav className="desk-foot" aria-label="Follower pages">
          <button
            type="button"
            className="btn"
            disabled={asked.page <= 1}
            onClick={() => setAsked({ ...asked, page: asked.page - 1 })}
          >
            Previous
          </button>
          <span>
            Page {asked.page} of {pages}
          </span>
          <button
            type="button"
            className="btn"
            disabled={asked.page >= pages}
            onClick={() => setAsked({ ...asked, page: asked.page + 1 })}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}
