// Who watches what in a load test, on this machine (load.mjs) or on several (fleet.mjs).

/** Viewers in one process at most; each MoQ process shares one UDP socket. */
export const PER_PROCESS = 100;

/**
 * Spreads `viewers` headless viewers over `streams` streams, `hlsShare` of them on
 * LL-HLS, in processes of one stream and tier each, and `browsers` browsers per
 * tier over the streams.
 */
export function plan({ streams: count, viewers, hlsShare, browsers }) {
  const streams = Array.from({ length: count }, (_, i) => `load-${i + 1}.hang`);
  const hlsViewers = Math.round(viewers * hlsShare);
  const tiers = { moq: viewers - hlsViewers, hls: hlsViewers };
  const processes = [];
  for (const [tier, total] of Object.entries(tiers)) {
    for (const [i, stream] of streams.entries()) {
      let left = Math.floor(total / count) + (i < total % count ? 1 : 0);
      for (; left > 0; left -= PER_PROCESS) {
        processes.push({ tier, stream, viewers: Math.min(left, PER_PROCESS) });
      }
    }
  }
  const views = Object.keys(tiers).flatMap((tier) =>
    Array.from({ length: browsers }, (_, i) => ({ tier, stream: streams[i % count] })),
  );
  return { streams, processes, views, moqViewers: tiers.moq, hlsViewers };
}

/** Splits `total` by `weights` into whole numbers that add up to it. */
export function spread(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  let weight = 0;
  let given = 0;
  return weights.map((w) => {
    weight += w;
    const upTo = Math.round((total * weight) / sum);
    const share = upTo - given;
    given = upTo;
    return share;
  });
}

/**
 * Gives each host its share of `viewers` by weight, `hlsShare` of them on LL-HLS,
 * and each viewer the target it starts on: the least watched one open to its host.
 * Returns, for each host, one index into `targets` per viewer in starting order, the
 * two tiers mixed. A target with `hosts` is open to those only.
 */
export function assign({ hosts, targets, viewers, hlsShare }) {
  const watching = targets.map(() => 0);
  const open = (tier, host) =>
    targets.flatMap((t, i) =>
      t.tier === tier && (!t.hosts || t.hosts.includes(host.name)) ? [i] : [],
    );
  const hls = Math.round(viewers * hlsShare);
  const perTier = Object.entries({ moq: viewers - hls, hls }).map(([tier, total]) => {
    const weights = hosts.map((host) => (open(tier, host).length > 0 ? host.weight : 0));
    if (total > 0 && !weights.some((w) => w > 0))
      throw new Error(`${total} viewers on ${tier}, but no host has a target for them`);
    const shares = total > 0 ? spread(total, weights) : weights.map(() => 0);
    return hosts.map((host, i) => {
      const choices = open(tier, host);
      return Array.from({ length: shares[i] }, () => {
        const least = choices.reduce((a, b) => (watching[b] < watching[a] ? b : a));
        watching[least]++;
        return least;
      });
    });
  });
  return hosts.map((_, h) => {
    const [moq, hls] = perTier.map((tier) => tier[h]);
    const all = moq.length + hls.length;
    const before = (i) => Math.floor((i * moq.length) / all);
    return Array.from({ length: all }, (_, i) =>
      before(i + 1) > before(i) ? moq[before(i)] : hls[i - before(i)],
    );
  });
}
