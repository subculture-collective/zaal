import { expect, test } from "@playwright/test";

for (const quality of [true, false]) {
  test(`private summary with playback data ${quality}`, async ({ page }) => {
    const id = "20261205T210000Z";
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/me") return route.fulfill({ json: { name: "Alice", role: "streamer" } });
      if (path === "/api/vods")
        return route.fulfill({
          json: {
            recordings: [
              {
                id,
                title: "Opening set",
                playlist: "/mock.m3u8",
                duration_ms: 8000,
                started_at: null,
              },
            ],
          },
        });
      if (path === `/api/vods/alice.hang/${id}/summary`)
        return route.fulfill({
          json: {
            peak: quality ? 8 : null,
            average: quality ? 4.5 : null,
            follows: 0,
            clips: 3,
            messages: 15,
            qoe: quality ? "MoQ share 85%" : "",
          },
        });
      return route.fulfill({ status: 503 });
    });
    await page.goto("/desk#summary");
    const target = `/desk?broadcast=alice.hang&recording=${id}#summary`;
    await expect(page.getByRole("link", { name: /Opening set/ })).toHaveAttribute("href", target);
    if (quality) {
      await page.goto(`/?broadcast=alice.hang&recording=${id}`);
      await expect(page.getByRole("link", { name: "Broadcast summary" })).toHaveAttribute(
        "href",
        target,
      );
      await page.goto("/desk#summary");
    }
    await page.getByRole("link", { name: /Opening set/ }).click();
    const panel = page.locator("#summary");
    await expect(panel.locator("dd")).toHaveText([
      quality ? "8" : "Unavailable",
      quality ? "4.5" : "Unavailable",
      "0",
      "15",
      "3",
    ]);
    await expect(panel).toContainText(quality ? "MoQ share 85%" : "Playback quality unavailable.");
  });
}
