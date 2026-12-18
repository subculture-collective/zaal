# Save links for a show

In **Producer desk → Link shelves**, create a shelf and save up to 100
links. A link can have a segment and a note. A channel owner, admin or
helper with **Organize the deck** can manage and share the channel’s shelves.
Helpers open the desk with `/desk.html?channel=alice` for Alice’s channel.

**Create share link** shows a URL once. Anyone who has it can read the
current list, including notes and future additions. **Replace share link**
invalidates the previous URL. **Stop sharing** revokes it. A signed-in
channel owner can choose **Import a copy** on the shared page. The new
shelf starts private and survives edits, revocation and deletion of the
original. Deleting a channel removes its shelves.

**Send to deck** and **Send all to deck** approve copies of the selected
links. Helpers also need **Review submissions**. Links keep their notes
and join matching segments by name, ignoring case. The shelf stays intact.
If the channel disallows duplicates, a pending or approved match cancels
the whole batch. Send the other links individually.

## API

Use JSON under `/api/channels/{channel}/shelves`. Each call checks the
session and the current channel permissions.

| Method and suffix | Result |
| --- | --- |
| GET collection | Shelf IDs and names in `shelves`, plus `can_send` |
| POST collection | Send `{"name":"Friday show"}` to get the new `id` |
| GET `/{shelf}` | Name, ID, sharing state and ordered items with IDs |
| POST `/{shelf}/items` | Append `{"url":"https://example.org/news","segment":"Open","notes":"Read the lead"}`. Only `url` is required. Success returns 204. |
| DELETE `/{shelf}/items/{item}` or `/{shelf}` | Remove the item or the entire shelf |
| POST or DELETE `/{shelf}/share` | Issue a new `token` or revoke the current one |
| POST `/import` | Send the shared `token` to get the independent copy’s `id` |
| POST `/{shelf}/send` | Send an `ids` array of shelf item IDs. Approve them in shelf order in one transaction. |

Shelf and segment names allow 80 characters each. Notes allow 1,000.
The public page at `/desk.html?shelf` reads a 256-bit random token from
the URL fragment and posts it as the JSON field `token` to
`/api/shelves/read`. Only its SHA-256 hash is stored. The response includes
the shelf name, URLs, titles, segments and notes. It omits internal IDs and
extracted text. All shelf responses use `Cache-Control: no-store`.

The shelf migration uses its own goose table, `deck_shelf_db_version`.
`deck_shelves` owns `deck_shelf_items`. The existing [guarded extractor](extract/README.md)
fills in metadata. Saving and importing never queue AI. Transfer copies
available metadata into approved deck rows under the channel lock and
calls `queueAI` for each. If extraction is still pending, the deck worker
finishes it before enrichment. The channel’s AI permissions apply at
approval. The transfer records one approval audit entry and publishes
`deck.changed` after commit.
