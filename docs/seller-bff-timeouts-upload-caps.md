# Seller BFF upstream timeouts and upload limits

The seller BFF now applies bounded request-body parsing and explicit timeouts to Live Helper Chat (LHC) upstream calls.

## Environment settings

| Variable | Default | Purpose |
| --- | ---: | --- |
| `LHC_REQUEST_TIMEOUT_MS` | `15000` | Timeout for normal LHC requests, including conversations and messages. |
| `LHC_UPLOAD_TIMEOUT_MS` | `65000` | Separate longer timeout for media uploads. It cannot be lower than the normal LHC timeout. |
| `LHC_UPLOAD_MAX_BYTES` | `56623104` (54 MiB) | Maximum multipart upload request body buffered by the BFF. Hard cap: 256 MiB. |
| `BFF_UPLOAD_BUFFER_BUDGET_BYTES` | min(6 × upload cap, 512 MiB), default 324 MiB | Per-process limit on BFF-owned multipart buffer capacity, including transient old+new growth allocations. Bounded between twice the configured upload cap and 1 GiB. |
| `BFF_JSON_MAX_BYTES` | `1048576` (1 MiB) | Maximum general JSON request body (except the bounded quick-reply library import). Hard cap: 16 MiB. |
| `BFF_QUICK_REPLIES_IMPORT_MAX_BYTES` | `7340032` (7 MiB) | Quick-replies import only. Hard cap: 7 MiB, sufficient for a complete version 1 export at 500 items, 2,000 UTF-16 content units and 128-unit IDs including JSON escapes. Can be set lower to limit imports. |
| `SELLER_UPSTREAM_RESPONSE_MAX_BYTES` | `33554432` (32 MiB) | Maximum actual upstream response body for Dujiao and LHC, including chunked/decompressed bytes. Hard cap: 128 MiB. |

Invalid values fall back to safe defaults; out-of-range numeric settings are bounded. LHC timeout failures return HTTP 504; upload bodies above the configured cap return HTTP 413. Multipart uploads must use `multipart/form-data` and POST.

## PHP upload configuration

Keep the BFF and PHP limits aligned. For the default 54 MiB request cap, set PHP `upload_max_filesize=50M` and `post_max_size=54M`; the public chat endpoint separately limits individual image/video files and thumbnail sizes.

## Memory behavior

The BFF rejects an oversized declared `Content-Length` before reading the body. For chunked requests without a declared size, it counts bytes while streaming, stops immediately when the limit is crossed, and returns HTTP 413 with `Connection: close` without waiting for the producer to finish. Small chunks are copied into one geometrically grown bounded buffer rather than retaining per-chunk references. Multipart uploads additionally share the configured process capacity budget. During growth, the new buffer capacity is acquired before allocating and the old capacity is released after copying; the final capacity stays accounted until the upstream request/response succeeds or fails. If capacity is exhausted, the BFF returns HTTP 503 with Connection: close **before dispatching to LHC**; no upload was attempted for that request. Existing per-file size remains 413, upstream timeout remains 504. The budget covers BFF-owned multipart buffers only, not Node socket buffers, upstream copies or process RSS; choose actual limits based on authorized workload and memory, and retain stable idempotency IDs when retrying. Upstream response bodies are also checked before parsing: an oversized declared body is rejected immediately, while streamed bytes are counted and buffered within the separate configurable response cap. Exceeding that cap cancels the upstream body and returns HTTP 502; it is never reported as an empty successful response.

## Verification

Actual BFF regression holds two isolated synthetic upstream uploads open and verifies the third is rejected before dispatch, while release and upstream errors permit later requests. Node regression tests cover bounded streaming bodies, JSON parsing, oversized requests, timeout mapping, and the BFF wiring. Local loopback tests exercise the actual BFF for oversized LHC context/message responses and Dujiao dashboard responses. CI does not validate production environment values or the actual PHP upload configuration; those still need to be checked on the deployed host.