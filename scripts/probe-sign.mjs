#!/usr/bin/env node
// Dev probe: figure out what quarkWirelessSecurityGuardPrivate.sign actually is.
// It returned 40 hex chars for "test-string" — that's an SHA-1, and "quark" is
// very likely the HMAC key. Verify with several inputs.
import { createHmac, createHash } from "node:crypto"

const probes = [
  ["test-string", "3714bbb2de4f8c78f5a7920ef68d87b2af67df0454c5"],
]

for (const [input, expected] of probes) {
  const hmacSha1 = createHmac("sha1", "quark").update(input).digest("hex")
  const plainSha1 = createHash("sha1").update(input).digest("hex")
  const hmacSha1QuarkPrefix = createHmac("sha1", "quark").update(input).digest("hex")
  console.log(JSON.stringify({
    input,
    expected,
    hmacSha1,
    plainSha1,
    matchHmac: hmacSha1 === expected,
    matchPlain: plainSha1 === expected,
  }, null, 2))
}
