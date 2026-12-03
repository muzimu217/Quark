#!/usr/bin/env node
// Dev helper: call Quark's AI image generation directly with the plugin's
// native signer. Verified: the endpoint returns image URLs synchronously.
//
//   node scripts/test-image-gen.mjs "一只橘猫在窗台上晒太阳，写实摄影" [num]
//
// Signing (from the page's bundle 623):
//   text = `POST:/1/ai/image/query/function:${ut}:ai_image:${req_id}:${body}`
//   ai_ts = Date.now().toString(); ai_sign = nativeSign(text, ai_ts)
import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import process from "node:process"
import { signerFor, closeAllSigners } from "../lib/signer.mjs"
import { findNativeProfile } from "../lib/session.mjs"

const binding = JSON.parse(JSON.parse(readFileSync("C:/Users/Administrator/.config/magpie/plugin-auth.json", "utf8")).quark.key)
const prompt = process.argv[2] || "一只橘猫在窗台上晒太阳，写实摄影"
const num = Number(process.argv[3] || 1)

const signer = signerFor({
  accountId: binding.accountId,
  profileDir: binding.profileDir || findNativeProfile(binding.uid),
})
const wsg = await signer.ensureFresh()

const path = "/1/ai/image/query/function"
const reqId = randomUUID()
const body = JSON.stringify({
  query: prompt,
  scene: "txt_to_image",
  params: { template_id: "", features: ["default"], size: "1:1", clarity: "high", num },
})
const aiTs = String(Date.now())
const aiSign = await signer.sign(`POST:${path}:${wsg.ut}:ai_image:${reqId}:${body}`, aiTs)

const q = new URLSearchParams({
  uc_param_str: "dnntnwvepffrbijbprsvchgputdemennosstodcaaapcgidsdieinipixsnxkp",
  biz_id: "ai_image",
  req_id: reqId,
  kps_wg: wsg.kps_wg,
  sign_wg: wsg.sign_wg,
  vcode: String(wsg.vcode),
  ut: wsg.ut,
  ai_ts: aiTs,
  ai_sign: aiSign,
  pr: "ucpro",
  fr: "win",
  bi: "999",
})
const cookie = (binding.cookies || [])
  .filter((c) => {
    const d = c.domain || ""
    return "workspace-pc.quark.cn" === d || "workspace-pc.quark.cn".endsWith(d)
      || (d.startsWith(".") && "workspace-pc.quark.cn".endsWith(d.slice(1)))
  })
  .map((c) => `${c.name}=${c.value}`)
  .join("; ")

const res = await fetch(`https://workspace-pc.quark.cn${path}?${q}`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Origin: "https://pages.quark.cn",
    Referer: "https://pages.quark.cn/",
    "x-u-kps-wg": wsg.kps_wg,
    "x-u-sign-wg": wsg.sign_wg,
    "x-u-vcode": String(wsg.vcode),
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 QuarkPC/7.5.5.1078",
    ...(cookie ? { Cookie: cookie } : {}),
  },
  body,
})
const json = await res.json().catch(() => null)
console.log("status:", res.status, "code:", json?.code, json?.msg)
const images = []
for (const m of json?.data?.messages ?? []) {
  for (const img of m?.meta_data?.images ?? []) {
    images.push(img.cdn_url || img.big_pic_cache || img.url)
  }
}
console.log("images:", images.length)
for (const u of images) console.log(u)

await closeAllSigners()
process.exit(0)
