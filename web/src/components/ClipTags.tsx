import { type FormEvent, useEffect, useState } from "react";
import { type Tag, tagLink } from "../clips.ts";

type Selection = { tags: Tag[]; suggestions?: (Tag & { input: string })[]; can_edit: boolean };

export function ClipTags({ id }: { id: string }) {
  const path = `/api/clips/${encodeURIComponent(id)}/tags`;
  const [selection, setSelection] = useState<Selection>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(path, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        setSelection(await res.json());
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Could not load tags.");
      });
    return () => controller.abort();
  }, [path]);
  async function change(url: string, options: RequestInit) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(url, options);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setSelection(body);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  function attach(name: string) {
    return change(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
  }
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (await attach(String(new FormData(form).get("name")))) form.reset();
  }
  return (
    <div className="clip-share">
      {selection?.tags.map((tag) => (
        <span key={tag.slug}>
          <a href={tagLink(tag.slug)}>#{tag.name}</a>{" "}
          {selection.can_edit && (
            <button
              type="button"
              aria-label={`Remove ${tag.name}`}
              disabled={busy}
              onClick={() =>
                change(`${path}/${encodeURIComponent(tag.slug)}`, { method: "DELETE" })
              }
            >
              ×
            </button>
          )}
        </span>
      ))}
      {selection?.can_edit && selection.tags.length < 5 && (
        <form onSubmit={add}>
          <label>
            Tag <input name="name" required maxLength={40} placeholder="Up to five tags" />
          </label>{" "}
          <button type="submit" disabled={busy}>
            Add tag
          </button>
          {selection.suggestions?.map((tag) => (
            <button key={tag.slug} type="button" disabled={busy} onClick={() => attach(tag.input)}>
              + #{tag.name}
            </button>
          ))}
        </form>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
