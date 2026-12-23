# A CDN for LL-HLS

Issue [#77](https://github.com/subculture-collective/zaal/issues/77). Read on 2026-12-23 from the vendors' own pages, linked below. Nothing here was tried on a vendor's network: we have no account. [#80](https://github.com/subculture-collective/zaal/issues/80) needs two of them.

**Recommendation: Bunny first, Amazon CloudFront second.** Bunny costs a tenth of CloudFront or Fastly at the prices we would start with, and its terms allow live video, but it does not document LL-HLS, so buy it only after the [checks](../../deploy/hlsedge/README.md#a-commercial-cdn) pass on a trial. If they fail, start with CloudFront, which documents LL-HLS and needs no contract, and take Fastly as the second.

What LL-HLS asks of a CDN: a cache key with the playlist's `_HLS_msn` and `_HLS_part` in it, requests held open until the next part exists (blocking playlist reload, and the hinted part), and one request to the origin for all who wait.

| | LL-HLS | One request for all who wait | Checking our token before the cache | List price, Europe and North America | Live video allowed |
|---|---|---|---|---|---|
| **Bunny** | **Not documented.** Queries are left out of the cache key until [Vary Cache](https://bunny.net/docs/cdn/vary-cache) adds them | [Request Coalescing](https://bunny.net/docs/cdn/request-coalescing), a switch; "ideal for live streaming". Each edge node by itself | Yes: a [middleware script](https://bunny.net/docs/scripting/middleware/overview) with *Run script before cache*, Ed25519 as is. Or its own [path token](https://bunny.net/docs/cdn/security/token-authentication/advanced), HMAC-SHA256 | [$0.005/GB Volume (10 locations), $0.01 Standard](https://bunny.net/docs/cdn/pricing); scripts [$0.20 per million requests](https://bunny.net/docs/scripting/pricing) | Yes, on any plan. [Notice](https://bunny.net/acceptable-use/) before events over 10,000 viewers at once, consent for live sport |
| **CloudFront** | [Documented](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/live-streaming.html): `_HLS_msn` and `_HLS_part` in the cache policy | [By default](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html), for one cache key at one location | Not Ed25519 in CloudFront Functions, whose [crypto](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html) is hashes and HMAC: a secret of its own, or Lambda@Edge | [First 1 TB free, then $0.085/GB, $0.060 from 50 TB](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/), and about $1 per million requests | The CloudFront section of its [service terms](https://aws.amazon.com/service-terms/) does not limit it. The flat-rate plans may be slowed down past their allowance |
| **Fastly** | [Listed as supported](https://docs.fastly.com/products/fastlys-streaming-delivery) | [By default](https://www.fastly.com/documentation/guides/concepts/edge-state/cache/request-collapsing/) | Yes, in Compute (not tried) | [$0.12/GB, then $0.08](https://www.fastly.com/pricing/), and about $1 per million requests. Streaming prices by quote | Yes: a product for it, in an account of its own |
| **Akamai** | [Documented](https://techdocs.akamai.com/adaptive-media-delivery/docs/hls-and-third-party-origin), with our own origin: `_HLS` in the cache key, HTTP/2, *ULL Streaming* on | Not found in the pages read | Its own [token](https://techdocs.akamai.com/adaptive-media-delivery/docs/add-token-auth), a shared secret, in a cookie or query. EdgeWorkers not checked | By contract | Yes, that is the product |
| **CDN77** | Not found on its pages | Not found on its own pages | Its own [token](https://client.cdn77.com/support/knowledgebase/security-measure/secure-token), a shared secret, in the path or query | [$990 a month with 250 TB, then $3.96/TB](https://www.cdn77.com/pricing) | Yes, [sold for live video](https://www.cdn77.com/live-streaming) |
| **Cloudflare** | Not found in the cache documentation | [By default](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/), at one location | Yes, in a Worker (not tried) | Video needs Enterprise: by contract | **No, below Enterprise.** Its [terms](https://www.cloudflare.com/service-specific-terms-application-services/) (2026-12-14) send video to Stream and other paid services, and let it limit those who serve video through the CDN without them |

## Notes

- **Our LL-HLS goes through Cloudflare today**, by the tunnel to `zaal.subcult.tv`. That is the use its terms rule out below Enterprise. It is another reason to give LL-HLS a name of its own on another network before an audience arrives.
- **Requests cost money too.** A viewer makes 12 requests a second ([measured](../../deploy/hlsedge/README.md#measured)): a playlist and a part, for picture and sound, three times a second. At 3 Mbps, an hour is 1.35 GB and 43,200 requests:

  | An hour of one viewer | Bytes | Requests or script | Together |
  |---|---|---|---|
  | Bunny Volume, our script | $0.0068 | $0.009 | $0.016 |
  | Bunny Volume, its own token | $0.0068 | none | $0.0068 |
  | CloudFront past 1 TB | $0.115 | $0.043 | $0.158 |
  | Fastly past 100 GB | $0.162 | $0.043 | $0.205 |

  So once Bunny carries real traffic, sign its own tokens in controld instead of running the script. It is an HMAC with the zone's key, in the path (`/bcdn_token=…&expires=…&token_path=…/alice.hang/index.m3u8`). It needs `token_ignore_params=true`, or `_HLS_msn` breaks the signature. #80 can add this form beside ours.
- **A longer part cuts requests**: 500 ms instead of 333 ms saves a third of them for about half a second more delay.
- **CloudFront's token.** Give it a key of its own and an HMAC over the same text as ours, in the same place in the path. A leak at one CDN then opens only that CDN. Its signed URLs and cookies do not fit: a query is not carried to the files a playlist names, and Safari drops third-party cookies.
- **Two layers.** A CDN sends one request from each of its locations. Its origin is our own edge ([deploy/hlsedge](../../deploy/hlsedge/README.md)), which makes those one again before they reach the packager.
