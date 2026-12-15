# Seller BFF upstream timeouts and upload limits

The seller BFF now applies bounded request-body parsing and explicit timeouts to Live Helper Chat (LHC) upstream calls.

## Environment settings

| Variable | Default | Purpose |
| --- | ---: | --- |
| `LHC_REQUEST_TIMEOUT_MS` | `15000` | Timeout for normal LHC requests, including conversations and messages. |
| `LHC_UPLOAD_TIMEOUT_MS` | `65000` | Separate longer timeout for media uploads. It cannot be lower than the normal LHC timeout. |
| `LHC_UPLOAD_MAX_BYTES` | `56623104` (54 MiB) | Maximum multipart upload request body buffered by the BFF. Hard cap: 256 MiB. |
| `BFF_JSON_MAX_BYTES` | `1048576` (1 MiB) | Maximum JSON request body. Hard cap: 16 MiB. |

Invalid or out-of-range values fall back to safe bounded defaults. LHC timeout failures return HTTP 504; upload bodies above the configured cap return HTTP 413. Multipart uploads must use `multipart/form-data` and POST.

## PHP upload configuration

Keep the BFF and PHP limits aligned. For the default 54 MiB request cap, set PHP `upload_max_filesize=50M` and `post_max_size=54M`; the public chat endpoint separately limits individual image/video files and thumbnail sizes.

## Memory behavior

The BFF rejects an oversized declared `Content-Length` before reading the body. For chunked requests without a declared size, it counts bytes while streaming and stops retaining chunks after the limit is crossed, then returns HTTP 413. It no longer collects arbitrary upload bodies into an unbounded array.

## Verification

Node regression tests cover bounded streaming bodies, JSON parsing, oversized requests, timeout mapping, and the BFF wiring. CI does not validate production environment values or the actual PHP upload configuration; those still need to be checked on the deployed host.