import { type FormEvent, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Clip, clipTitle, type Tag, tagLink } from "./clips.ts";
import { Shell } from "./components/Shell.tsx";

type Result = {
  tag: Tag;
  admin: boolean;
  clips: Pick<Clip, "id" | "by" | "title" | "broadcast">[];
  more: boolean;
};
const query = new URLSearchParams(location.search);
const slug = query.get("tag") ?? "";
const path = `/api/tags/${encodeURIComponent(slug)}`;
const offset = Math.max(0, Number(query.get("offset")) || 0);

function TagPage() {
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${path}?offset=${offset}`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setResult(data);
        document.title = `#${data.tag.name} clips`;
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, []);

  async function edit(action: object, destination = tagLink(slug)) {
    setError("");
    try {
      const res = await fetch(path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      location.assign(destination);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function merge(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const target = String(new FormData(e.currentTarget).get("merge_into")).trim();
    if (confirm(`Move these clips to #${target} and retire #${slug}?`))
      void edit({ merge_into: target }, tagLink(target));
  }
  return (
    <Shell>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          {result.tag.parent && <a href={tagLink(result.tag.parent)}>#{result.tag.parent}</a>}
          <h1>#{result.tag.name}</h1>
          {result.admin && (
            <details>
              <summary>Manage #{slug}</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void edit(Object.fromEntries(new FormData(e.currentTarget)));
                }}
              >
                <label>
                  Display name{" "}
                  <input name="name" required maxLength={40} defaultValue={result.tag.name} />
                </label>{" "}
                <label>
                  Parent slug <input name="parent" defaultValue={result.tag.parent} />
                </label>{" "}
                <button type="submit">Update tag</button>
              </form>
              <form onSubmit={merge}>
                <label>
                  Destination slug <input name="merge_into" required />
                </label>{" "}
                <button type="submit">Merge tags</button>
              </form>
              <button
                type="button"
                onClick={() => {
                  if (confirm("Remove this tag from every clip and block future use?"))
                    void edit({ block: true }, "/search.html");
                }}
              >
                Block tag
              </button>
            </details>
          )}
          {!result.clips.length && <p>No clips to show.</p>}
          <ul>
            {result.clips.map((clip) => (
              <li key={clip.id}>
                <a href={`/clip.html?id=${clip.id}`}>{clipTitle(clip)}</a> · {clip.broadcast}
              </li>
            ))}
          </ul>
          {offset > 0 && (
            <a href={`${tagLink(slug)}&offset=${Math.max(0, offset - 20)}`}>Previous</a>
          )}{" "}
          {result.more && <a href={`${tagLink(slug)}&offset=${offset + 20}`}>Next</a>}
        </>
      )}
    </Shell>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("page has no root");
createRoot(root).render(
  <StrictMode>
    <TagPage />
  </StrictMode>,
);
