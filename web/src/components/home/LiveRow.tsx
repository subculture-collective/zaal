// The live channels, most watched first, asked again every 10 s. Mature streams are left out for a
// viewer who chose to hide them, as on the browse page. A signed-in viewer's row is the rest of the
// live channels, recommended: the followed ones have a row of their own.

import { useEffect, useState } from "react";
import { sortChannels } from "../../browse.ts";
import { categoriesPage, categoryTiles, livePage } from "../../browse-tabs.ts";
import { subscribeDirectory } from "../../directory-poll.ts";
import { getMature, listable } from "../../preferences.ts";
import { Card, CategoryTiles, type Channel } from "../Directory.tsx";
import { Row, type RowState } from "./Row.tsx";

const shown = 8;

interface Props {
  /** The channels to recommend, out of the live ones; absent, the row lists them all. */
  recommend?: (channels: Channel[]) => Channel[];
}

export function LiveRow({ recommend }: Props) {
  const [state, setState] = useState<RowState<Channel>>({ kind: "loading" });
  useEffect(
    () =>
      subscribeDirectory((channels) => {
        // An old list could show a stream that has ended.
        setState(
          channels ? { kind: "ready", items: listable(channels, getMature()) } : { kind: "failed" },
        );
      }),
    [],
  );

  const items = state.kind === "ready" ? (recommend?.(state.items) ?? state.items) : [];
  const tiles = state.kind === "ready" ? categoryTiles(state.items).slice(0, 6) : [];
  const hideRecommendations = recommend && state.kind === "ready" && items.length === 0;
  return (
    <>
      {!hideRecommendations && (
        <Row
          id="home-live"
          title={recommend ? "Recommended" : "Live channels"}
          state={state.kind === "ready" ? { kind: "ready", items } : state}
          empty="No one is live right now."
          failed="Cannot load the live channels right now."
          more={<a href={livePage()}>Browse all</a>}
        >
          {(channels) =>
            sortChannels(channels, "viewers")
              .slice(0, shown)
              .map((channel) => <Card key={channel.broadcast} channel={channel} />)
          }
        </Row>
      )}
      {tiles.length > 0 && (
        <section className="home-row" aria-labelledby="home-categories">
          <div className="home-row-head">
            <h2 id="home-categories">Categories</h2>
            <a href={categoriesPage}>Browse all categories</a>
          </div>
          <CategoryTiles tiles={tiles} />
        </section>
      )}
    </>
  );
}
